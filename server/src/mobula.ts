import type { HolderProfile, TokenMetrics } from '../../shared/types.ts';
import { isSolanaAddressFormat, QUOTE_MINTS } from '../../shared/solana.ts';
import { pool } from '../../shared/pool.ts';
import { ProviderError, type Http, type HttpRequest } from './live-http.ts';
import { mobulaMetrics, nonnegativeNumber } from './metrics.ts';
import { readProviderCache, writeProviderCache, type ProviderCache } from './provider-cache.ts';
import { RateLimiter, retryAfterMs } from './ratelimit.ts';
import type { CacheEntry } from './store-types.ts';

const BASE = 'https://api.mobula.io/api/2/';
const HOST = new URL(BASE).hostname;
const SOLANA_CHAIN = 'solana:solana';
const METRICS_TTL = 60_000;
const detailsKey = (mint: string) => `mobula:metrics:details:v2:${mint}`;
const summaryKey = (mint: string) => `mobula:metrics:summary:${mint}`;
export const mobulaRateLimiter = (rps: number) => new RateLimiter('Mobula', rps, Math.min(8, Math.ceil(rps)));

interface TokenDetails {
  metrics: TokenMetrics;
  hasRisk: boolean;
  holderSummary?: Pick<HolderProfile, 'totalHolders' | 'top10SharePct' | 'top50SharePct'>;
}

export interface MobulaToken {
  mint: string;
  name: string | null;
  symbol: string | null;
  logo: string | null;
  links: string[];
  liquidity: number;
  metrics: TokenMetrics;
}

const PROVIDERS = {
  'token/details': 'token_metrics',
  'fast-search': 'mobula_search',
  'token/ohlcv-history': 'token_history',
  'token/price-at': 'token_history',
  'token/holder-positions': 'token_holders',
  'token/trader-positions': 'token_traders',
  'token/trades': 'token_trades',
} as const;
type MobulaRoute = keyof typeof PROVIDERS;

interface HistoryQuery {
  period: string;
  from: number;
  to: number;
  amount: number;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function wholeSupplyShare(value: unknown) {
  const parsed = nonnegativeNumber(value);
  return parsed !== null && parsed <= 100 ? parsed : null;
}

function hasTokenRisk(value: unknown): boolean {
  const security = record(value);
  return (
    security?.isBlacklisted === true ||
    security?.balanceMutable === true ||
    security?.transferPausable === true ||
    security?.isFreezable === true ||
    security?.isMintable === true ||
    security?.noMintAuthority === false
  );
}

function solanaToken(value: unknown): (Record<string, unknown> & { address: string }) | null {
  const data = record(value);
  if (data?.chainId !== SOLANA_CHAIN || typeof data.address !== 'string' || !isSolanaAddressFormat(data.address))
    return null;
  return data as Record<string, unknown> & { address: string };
}

function parseSearchToken(value: unknown, fetchedAt: string): MobulaToken | null {
  const data = solanaToken(value);
  if (!data || QUOTE_MINTS.has(data.address)) return null;
  const socials = record(data.socials);
  const stringField = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) || null : null);
  return {
    mint: data.address,
    name: stringField(data.name, 150),
    symbol: stringField(data.symbol, 50),
    logo: stringField(data.logo, 500),
    links: [socials?.twitter, socials?.website, socials?.telegram].flatMap((link) => {
      const url = stringField(link, 500);
      return url ? [url] : [];
    }),
    liquidity: nonnegativeNumber(data.liquidityUSD) ?? 0,
    metrics: mobulaMetrics(data, fetchedAt),
  };
}

export class Mobula {
  private readonly rate: RateLimiter;
  private readonly http: Http;
  private readonly store: ProviderCache;
  private readonly apiKey: string;

  constructor(http: Http, store: ProviderCache, apiKey: string, rate: number | RateLimiter) {
    this.http = http;
    this.store = store;
    this.apiKey = apiKey;
    this.rate = typeof rate === 'number' ? mobulaRateLimiter(rate) : rate;
  }

  private async request(
    route: MobulaRoute,
    params: Record<string, string> | Record<string, string | number | boolean>[],
    signal: AbortSignal,
    options: Pick<HttpRequest, 'recordFixture'> = {},
  ): Promise<unknown> {
    const provider = PROVIDERS[route];
    await this.rate.acquire(2_500, signal);
    const url = new URL(route, BASE);
    const batch = Array.isArray(params);
    if (!batch) url.search = new URLSearchParams(params).toString();
    const res = await this.http.request({
      url: url.href,
      provider,
      headers: {
        authorization: this.apiKey,
        accept: 'application/json',
        ...(batch ? { 'content-type': 'application/json' } : {}),
      },
      ...(batch ? { method: 'POST', body: JSON.stringify(params) } : {}),
      maxBytes: route === 'fast-search' ? 750_000 : 250_000,
      timeoutMs: 2_500,
      allowHosts: [HOST],
      noFollow: true,
      signal,
      ...options,
    });
    if (res.status === 404 && route !== 'fast-search') return null;
    if (res.status === 429) this.rate.pause(retryAfterMs(res.headers['retry-after']));
    if (res.status !== 200 && !(batch && res.status === 201))
      throw new ProviderError(provider, 'http', `Mobula answered HTTP ${res.status}`, res.status);
    try {
      const envelope = record(JSON.parse(res.body.toString('utf8')));
      if (route === 'token/holder-positions' || route === 'token/trader-positions') return envelope;
      return envelope?.[route === 'token/price-at' ? 'payload' : 'data'];
    } catch {
      throw new ProviderError(provider, 'bad_content', 'Mobula response was not JSON');
    }
  }

  async pricesAt(mint: string, targets: number[], signal: AbortSignal) {
    if (!targets.length) return [];
    const timestamps = targets.map((time) => Math.floor(time / 1000));
    const raw = await this.request(
      'token/price-at',
      timestamps.map((timestamp) => ({ address: mint, blockchain: 'solana', timestamp })),
      signal,
    );
    if (raw === null) return [];
    if (!Array.isArray(raw) || raw.length !== targets.length)
      throw new ProviderError('token_history', 'bad_content', 'Mobula price snapshots did not match the request');
    return raw.flatMap((value, index) => {
      const snapshot = record(value);
      if (
        !snapshot ||
        snapshot.error ||
        (snapshot.timestamp !== timestamps[index] && snapshot.timestamp !== timestamps[index]! * 1000) ||
        (snapshot.address != null && snapshot.address !== mint) ||
        (snapshot.chainId != null && snapshot.chainId !== SOLANA_CHAIN)
      )
        return [];
      const targetAt = targets[index]!;
      const time = snapshot.swapTimestamp;
      const priceUsd = nonnegativeNumber(snapshot.priceUSD);
      if (typeof time !== 'number' || !Number.isSafeInteger(time) || time <= 0 || time > targetAt || !priceUsd)
        return [];
      const marketCapUsd = mobulaMetrics(snapshot, new Date(time).toISOString()).marketCapUsd?.value ?? null;
      return [{ targetAt, time, priceUsd, marketCapUsd }];
    });
  }

  async history(mint: string, query: HistoryQuery, signal: AbortSignal): Promise<unknown[]> {
    const raw = await this.request(
      'token/ohlcv-history',
      [{ address: mint, chainId: SOLANA_CHAIN, ...query, usd: true, fill: false }],
      signal,
    );
    if (raw === null) return [];
    const series = Array.isArray(raw) && raw.length === 1 ? solanaToken(raw[0]) : null;
    if (series?.address !== mint || !Array.isArray(series.ohlcv)) {
      throw new ProviderError('token_history', 'bad_content', 'Mobula history did not match the Solana mint');
    }
    return series.error ? [] : series.ohlcv;
  }

  async holderPositions(mint: string, limit: number, signal: AbortSignal): Promise<unknown> {
    return this.request(
      'token/holder-positions',
      { chainId: SOLANA_CHAIN, address: mint, limit: String(limit) },
      signal,
    );
  }

  async filteredTokenPositions(
    mint: string,
    wallets: readonly string[],
    kind: 'trader' | 'holder',
    signal: AbortSignal,
  ): Promise<unknown> {
    if (!wallets.length) return { data: [], totalCount: 0 };
    return this.request(
      `token/${kind}-positions`,
      {
        chainId: SOLANA_CHAIN,
        address: mint,
        walletAddresses: wallets.join(','),
        limit: String(wallets.length),
        useSwapRecipient: 'false',
        includeFees: 'true',
      },
      signal,
      { recordFixture: false },
    );
  }

  async firstTokenBuyTrades(
    mint: string,
    wallets: readonly string[],
    limit: number,
    signal: AbortSignal,
  ): Promise<unknown> {
    return this.request(
      'token/trades',
      {
        chainId: SOLANA_CHAIN,
        address: mint,
        mode: 'asset',
        type: 'buy',
        sortOrder: 'asc',
        transactionSenderAddresses: wallets.join(','),
        limit: String(limit),
      },
      signal,
      { recordFixture: false },
    );
  }

  async holderSummary(mint: string, signal: AbortSignal) {
    const cached = await this.store.cacheGet<TokenDetails | null>(detailsKey(mint));
    signal.throwIfAborted();
    if (cached === null) return null;
    return cached?.holderSummary ?? (await this.get(mint, signal))?.holderSummary ?? null;
  }

  async search(term: string, signal: AbortSignal): Promise<MobulaToken[]> {
    const key = `mobula:search:v2:${term.toLowerCase()}`;
    const cached = await this.store.cacheGet<MobulaToken[]>(key);
    signal.throwIfAborted();
    if (cached !== undefined) return cached;
    const data = await this.request(
      'fast-search',
      { input: term, filters: JSON.stringify({ blockchains: 'solana' }), limit: '12' },
      signal,
    );
    if (!Array.isArray(data))
      throw new ProviderError('mobula_search', 'bad_content', 'Mobula search did not return a token list');
    const fetchedAt = new Date().toISOString();
    const tokens = data
      .slice(0, 12)
      .map((row) => parseSearchToken(row, fetchedAt))
      .filter((token) => token !== null);
    const entries: CacheEntry[] = [{ key, value: tokens, ttlMs: tokens.length ? METRICS_TTL : 20_000 }];
    for (const { mint, metrics } of tokens) {
      if (metrics.createdAt && metrics.holders && metrics.marketCapUsd && metrics.volume24hUsd)
        entries.push({ key: summaryKey(mint), value: metrics, ttlMs: METRICS_TTL });
    }
    await writeProviderCache(this.store, entries);
    return tokens;
  }

  private async get(mint: string, signal: AbortSignal): Promise<TokenDetails | null> {
    const key = detailsKey(mint);
    const raw = await this.request('token/details', { chainId: SOLANA_CHAIN, address: mint }, signal);
    if (raw === null) {
      await this.store.cacheSet(key, null, 20_000);
      return null;
    }
    const data = solanaToken(raw);
    if (data?.address !== mint)
      throw new ProviderError('token_metrics', 'bad_content', 'Mobula metrics response did not match the Solana mint');
    const metrics = mobulaMetrics(data, new Date().toISOString());
    const details: TokenDetails = {
      metrics,
      hasRisk: hasTokenRisk(data.security),
      holderSummary: {
        totalHolders: metrics.holders?.value ?? null,
        top10SharePct: wholeSupplyShare(data.top10HoldingsPercentage),
        top50SharePct: wholeSupplyShare(data.top50HoldingsPercentage),
      },
    };
    await this.store.cacheSet(key, details, METRICS_TTL);
    return details;
  }

  async loadMetrics(
    mints: string[],
    outer?: AbortSignal,
    requireDetails = false,
  ): Promise<{ byMint: Map<string, TokenMetrics>; failed: number; riskMints: Set<string> }> {
    outer?.throwIfAborted();
    const budget = AbortSignal.timeout(3_500);
    const signal = outer ? AbortSignal.any([outer, budget]) : budget;
    const byMint = new Map<string, TokenMetrics>();
    const riskMints = new Set<string>();
    const collect = (mint: string, details: TokenDetails) => {
      byMint.set(mint, details.metrics);
      if (details.hasRisk) riskMints.add(mint);
    };
    const unique = [...new Set(mints)];
    const cachedDetails = await readProviderCache<TokenDetails | null>(this.store, unique.map(detailsKey));
    const withoutDetails = unique.filter((mint) => !cachedDetails.has(detailsKey(mint)));
    const summaries = requireDetails
      ? new Map<string, TokenMetrics>()
      : await readProviderCache<TokenMetrics>(this.store, withoutDetails.map(summaryKey));
    const misses = unique.filter((mint) => {
      const details = cachedDetails.get(detailsKey(mint));
      if (details) collect(mint, details);
      if (details !== undefined) return false;
      const summary = summaries.get(summaryKey(mint));
      if (summary) byMint.set(mint, summary);
      return !summary;
    });
    let failed = 0;
    let rejected = false;
    await pool(misses, 6, async (mint) => {
      if (signal.aborted || rejected) {
        failed++;
        return;
      }
      try {
        const details = await this.get(mint, signal);
        if (details) collect(mint, details);
      } catch (error) {
        failed++;
        if (error instanceof ProviderError && (error.status === 401 || error.status === 403 || error.status === 429))
          rejected = true;
      }
    });
    outer?.throwIfAborted();
    return { byMint, failed, riskMints };
  }
}
