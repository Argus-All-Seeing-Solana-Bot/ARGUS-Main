// Solana RPC and DEX Screener clients. Both go through the bounded Http layer,
// a per-provider rate limiter and the SQLite response cache.
import { Buffer } from 'node:buffer';
import type { Http, HttpRequest } from './live-http.ts';
import { ProviderError } from './live-http.ts';
import { RateLimiter, RateLimitWait, retryAfterMs } from './ratelimit.ts';
import { readProviderCache, writeProviderCache, type ProviderCache } from './provider-cache.ts';
import type { AddressClass } from '../../shared/types.ts';
import { isSolanaAddressFormat, SPL_TOKEN_PROGRAM, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM } from '../../shared/solana.ts';

async function jsonCall<T>(http: Http, limiter: RateLimiter, req: HttpRequest): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      await limiter.acquire(10_000, req.signal);
    } catch (e) {
      if (e instanceof RateLimitWait) throw new ProviderError(req.provider, 'rate_limited', e.message);
      throw e;
    }
    const res = await http.request(req);
    if (res.status === 429) {
      const wait = retryAfterMs(res.headers['retry-after']);
      limiter.pause(wait);
      if (attempt < 1 && wait <= 5_000) continue;
      throw new ProviderError(
        req.provider,
        'rate_limited',
        `Rate limited (retry in ${Math.round(wait / 1000)} s)`,
        429,
      );
    }
    if (res.status >= 500 && attempt < 1) {
      await new Promise((r) => setTimeout(r, 400));
      continue;
    }
    if (res.status < 200 || res.status >= 300)
      throw new ProviderError(req.provider, 'http', `HTTP ${res.status}`, res.status);
    try {
      return JSON.parse(res.body.toString('utf8')) as T;
    } catch {
      throw new ProviderError(req.provider, 'bad_content', 'Response was not JSON');
    }
  }
}

// ---------------------------------------------------------------------------
// Solana RPC
// ---------------------------------------------------------------------------

export interface ParsedAccount {
  owner: string;
  executable: boolean;
  lamports: number;
  data: { parsed?: { type?: string; info?: Record<string, unknown> }; program?: string } | [string, string];
}

/** Programs whose accounts are liquidity pools or bonding curves, not tokens. */
export const POOL_PROGRAMS: Record<string, string> = {
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': 'Raydium AMM v4',
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: 'Raydium CLMM',
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: 'Raydium CPMM',
  LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj: 'Raydium LaunchLab',
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: 'Orca Whirlpool',
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: 'Meteora DLMM',
  Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB: 'Meteora pools',
  cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: 'Meteora DAMM v2',
  dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN: 'Meteora dynamic bonding curve',
  '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P': 'pump.fun bonding curve',
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: 'PumpSwap',
};

export interface Classified {
  classification: AddressClass;
  program?: 'spl-token' | 'token-2022';
  /** For token accounts: the mint they hold. */
  mint?: string;
  ownerLabel?: string;
  decimals?: number;
  supply?: number;
  /** null = renounced (no authority), string = authority address. */
  mintAuthority?: string | null;
  freezeAuthority?: string | null;
  /** Empty when the mint has no extensions, absent when they could not be parsed. */
  token2022Extensions?: string[];
  token2022Metadata?: { name: string; symbol: string; uri: string };
}

function parseMintExtensions(value: unknown): { extension: string; state?: Record<string, unknown> }[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const extensions: { extension: string; state?: Record<string, unknown> }[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined;
    const { extension, state } = entry as Record<string, unknown>;
    if (typeof extension !== 'string' || !extension || extension.trim() !== extension) return undefined;
    if (state !== undefined && (!state || typeof state !== 'object' || Array.isArray(state))) return undefined;
    extensions.push({ extension, state: state as Record<string, unknown> | undefined });
  }
  return extensions;
}

export function classifyAccount(acc: ParsedAccount | null): Classified {
  if (!acc) return { classification: 'not_found' };
  if (acc.executable) return { classification: 'program' };
  const parsed = Array.isArray(acc.data) ? undefined : acc.data.parsed;
  if (acc.owner === SPL_TOKEN_PROGRAM || acc.owner === TOKEN_2022_PROGRAM) {
    const program = acc.owner === SPL_TOKEN_PROGRAM ? 'spl-token' : 'token-2022';
    if (parsed?.type === 'mint') {
      const info = parsed.info ?? {};
      const extensions = program === 'token-2022' ? parseMintExtensions(info.extensions) : undefined;
      const md = extensions?.find((x) => x.extension === 'tokenMetadata')?.state;
      return {
        classification: 'mint',
        program,
        decimals: typeof info.decimals === 'number' ? info.decimals : undefined,
        supply:
          typeof info.supply === 'string' && typeof info.decimals === 'number'
            ? Number(info.supply) / 10 ** info.decimals
            : undefined,
        mintAuthority:
          info.mintAuthority === null || typeof info.mintAuthority === 'string' ? info.mintAuthority : undefined,
        freezeAuthority:
          info.freezeAuthority === null || typeof info.freezeAuthority === 'string' ? info.freezeAuthority : undefined,
        token2022Extensions: extensions?.map(({ extension }) => extension),
        token2022Metadata: md
          ? {
              name: typeof md.name === 'string' ? md.name : '',
              symbol: typeof md.symbol === 'string' ? md.symbol : '',
              uri: typeof md.uri === 'string' ? md.uri : '',
            }
          : undefined,
      };
    }
    if (parsed?.type === 'account')
      return { classification: 'token_account', program, mint: String(parsed.info?.mint ?? '') };
    return { classification: 'other_account', ownerLabel: program };
  }
  if (acc.owner === SYSTEM_PROGRAM) return { classification: 'wallet' };
  const pool = POOL_PROGRAMS[acc.owner];
  if (pool) return { classification: 'pool', ownerLabel: pool };
  return { classification: 'other_account', ownerLabel: acc.owner };
}

export class SolanaRpc {
  private readonly http: Http;
  private readonly url: string;
  private readonly host: string;
  private readonly store: ProviderCache;
  readonly limiter: RateLimiter;
  constructor(http: Http, url: string, rate: number | RateLimiter, store: ProviderCache) {
    this.http = http;
    this.url = url;
    this.host = new URL(url).hostname;
    this.store = store;
    this.limiter = typeof rate === 'number' ? solanaRateLimiter(rate) : rate;
  }

  private async call<T>(method: string, params: unknown[] | Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
    const res = await jsonCall<{ result?: T; error?: { code: number; message: string } }>(this.http, this.limiter, {
      url: this.url,
      provider: 'solana_rpc',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      maxBytes: 4_000_000,
      timeoutMs: 10_000,
      allowHosts: [this.host],
      signal,
    });
    if (res?.error) {
      const kind = res.error.code === 429 || /rate/i.test(res.error.message) ? 'rate_limited' : 'http';
      throw new ProviderError('solana_rpc', kind, `RPC error ${res.error.code}: ${res.error.message}`);
    }
    if (!res || res.result === undefined)
      throw new ProviderError('solana_rpc', 'bad_content', 'Solana RPC response was missing its result');
    return res.result;
  }

  private async accounts<T>(
    batch: string[],
    encoding: 'jsonParsed' | 'base64',
    signal?: AbortSignal,
  ): Promise<(T | null)[]> {
    const result = await this.call<{ value: (T | null)[] }>(
      'getMultipleAccounts',
      [batch, { encoding, commitment: 'confirmed' }],
      signal,
    );
    if (!Array.isArray(result?.value) || result.value.length !== batch.length) {
      throw new ProviderError('solana_rpc', 'bad_content', 'Solana RPC returned an incomplete account batch');
    }
    return result.value;
  }

  /** Classify addresses with getMultipleAccounts (jsonParsed), with a shorter cache for missing accounts. */
  async classify(addresses: string[], signal?: AbortSignal): Promise<Map<string, Classified>> {
    const out = new Map<string, Classified>();
    const todo: string[] = [];
    const key = (address: string) => `rpc:classify:v3:${address}`;
    const unique = [...new Set(addresses)];
    const cached = await readProviderCache<Classified>(this.store, unique.map(key));
    signal?.throwIfAborted();
    for (const a of unique) {
      const c = cached.get(key(a));
      if (c) out.set(a, c);
      else todo.push(a);
    }
    for (let i = 0; i < todo.length; i += 100) {
      const batch = todo.slice(i, i + 100);
      const accounts = await this.accounts<ParsedAccount>(batch, 'jsonParsed', signal);
      await writeProviderCache(
        this.store,
        batch.map((a, j) => {
          const c = classifyAccount(accounts[j] ?? null);
          out.set(a, c);
          return { key: key(a), value: c, ttlMs: c.classification === 'not_found' ? 15_000 : 600_000 };
        }),
      );
    }
    return out;
  }

  async getMultipleBase64(
    addresses: string[],
    signal?: AbortSignal,
    owner?: string,
  ): Promise<Map<string, Buffer | null>> {
    const out = new Map<string, Buffer | null>();
    for (let i = 0; i < addresses.length; i += 100) {
      const batch = addresses.slice(i, i + 100);
      const accounts = await this.accounts<ParsedAccount>(batch, 'base64', signal);
      batch.forEach((a, j) => {
        const account = accounts[j];
        const data = account?.data;
        const owned = owner === undefined || (account?.owner === owner && account.executable === false);
        out.set(a, owned && Array.isArray(data) && typeof data[0] === 'string' ? Buffer.from(data[0], 'base64') : null);
      });
    }
    return out;
  }

  /**
   * Helius DAS getAssetBatch (other DAS-capable RPCs work too). Throws a
   * ProviderError of kind 'http' with "DAS" in the message when unsupported.
   */
  async getAssets(ids: string[], signal?: AbortSignal): Promise<Map<string, DasAsset>> {
    const out = new Map<string, DasAsset>();
    const todo: string[] = [];
    const key = (id: string) => `das:v2:${id}`;
    const unique = [...new Set(ids)];
    const cached = await readProviderCache<DasAsset | null>(this.store, unique.map(key));
    signal?.throwIfAborted();
    for (const id of unique) {
      const c = cached.get(key(id));
      if (c) out.set(id, c);
      else if (c === undefined) todo.push(id);
    }
    for (let i = 0; i < todo.length; i += 100) {
      const batch = todo.slice(i, i + 100);
      let r: (RawAsset | null)[];
      try {
        r = await this.call<(RawAsset | null)[]>('getAssetBatch', { ids: batch }, signal);
      } catch (e) {
        if (e instanceof ProviderError && /-32601|method not found|not supported/i.test(e.message))
          throw new ProviderError(
            'solana_rpc',
            'http',
            'This RPC does not support the DAS API (getAssetBatch). Use a DAS-capable RPC such as Helius for token images and details.',
          );
        throw e;
      }
      if (!Array.isArray(r))
        throw new ProviderError('solana_rpc', 'bad_content', 'Solana RPC did not return a DAS asset list');
      const byId = new Map(r.flatMap((asset) => (typeof asset?.id === 'string' ? [[asset.id, asset] as const] : [])));
      await writeProviderCache(
        this.store,
        batch.map((id) => {
          const a = byId.get(id);
          const v = a ? toDas(a) : null;
          if (v) out.set(id, v);
          return { key: key(id), value: v, ttlMs: v ? 3_600_000 : 20_000 };
        }),
      );
    }
    return out;
  }

  async getAccountBase64(address: string, signal?: AbortSignal): Promise<Buffer | null> {
    const r = await this.call<{ value: { data: [string, string] } | null }>(
      'getAccountInfo',
      [address, { encoding: 'base64', commitment: 'confirmed' }],
      signal,
    );
    return r.value ? Buffer.from(r.value.data[0], 'base64') : null;
  }
}

interface RawAsset {
  id: string;
  content?: {
    json_uri?: string;
    files?: { uri?: string; cdn_uri?: string; mime?: string }[];
    metadata?: { name?: string; symbol?: string; description?: string };
    links?: { image?: string; external_url?: string };
  };
  authorities?: { address: string; scopes: string[] }[];
  mutable?: boolean;
  token_info?: {
    supply?: number;
    decimals?: number;
    token_program?: string;
    price_info?: { price_per_token?: number };
  };
}

/** The parts of a DAS asset Argus uses. */
export interface DasAsset {
  name: string | null;
  symbol: string | null;
  description: string | null;
  /** Original image URL from the metadata. */
  image: string | null;
  /** Helius CDN copy of the image (fast, avoids IPFS gateway limits). */
  cdnImage: string | null;
  jsonUri: string | null;
  externalUrl: string | null;
  supply: number | null;
  priceUsd: number | null;
  mutable: boolean | null;
}

function toDas(a: RawAsset): DasAsset {
  const files = Array.isArray(a.content?.files) ? a.content.files : [];
  const file = files.find((f) => typeof f?.mime === 'string' && f.mime.startsWith('image/')) ?? files[0];
  const md = a.content?.metadata ?? {};
  const ti = a.token_info ?? {};
  const clean = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : null);
  return {
    name: clean(md.name),
    symbol: clean(md.symbol),
    description: clean(md.description),
    image: clean(a.content?.links?.image) ?? clean(file?.uri),
    cdnImage: clean(file?.cdn_uri),
    jsonUri: clean(a.content?.json_uri),
    externalUrl: clean(a.content?.links?.external_url),
    supply: typeof ti.supply === 'number' && typeof ti.decimals === 'number' ? ti.supply / 10 ** ti.decimals : null,
    priceUsd: ti.price_info?.price_per_token ?? null,
    mutable: typeof a.mutable === 'boolean' ? a.mutable : null,
  };
}

// ---------------------------------------------------------------------------
// DEX Screener
// ---------------------------------------------------------------------------

export interface DsToken {
  address: string;
  name: string;
  symbol: string;
}
export interface DsPair {
  chainId: string;
  dexId: string;
  url: string;
  pairAddress: string;
  baseToken: DsToken;
  quoteToken: DsToken;
  priceUsd?: string | null;
  liquidity?: { usd?: number; quote?: number };
  fdv?: number | null;
  marketCap?: number | null;
  pairCreatedAt?: number | null;
  volume?: { h24?: number };
  info?: {
    imageUrl?: string;
    header?: string;
    openGraph?: string;
    websites?: { url: string; label?: string }[];
    socials?: { type: string; url: string }[];
  };
}

export const solanaRateLimiter = (rps: number) => new RateLimiter('solana_rpc', rps, Math.max(2, Math.ceil(rps)));
export const dexScreenerRateLimiter = (rpm: number) => new RateLimiter('dexscreener', rpm / 60, 5);

function isSolanaPair(pair: DsPair | null | undefined): pair is DsPair {
  return (
    pair?.chainId === 'solana' &&
    typeof pair.pairAddress === 'string' &&
    isSolanaAddressFormat(pair.pairAddress) &&
    typeof pair.baseToken?.address === 'string' &&
    isSolanaAddressFormat(pair.baseToken.address) &&
    typeof pair.quoteToken?.address === 'string' &&
    isSolanaAddressFormat(pair.quoteToken.address)
  );
}

export class DexScreener {
  private readonly http: Http;
  private readonly base: string;
  private readonly host: string;
  private readonly store: ProviderCache;
  readonly limiter: RateLimiter;
  constructor(http: Http, base: string, rate: number | RateLimiter, store: ProviderCache) {
    this.http = http;
    this.base = base.replace(/\/$/, '');
    this.host = new URL(base).hostname;
    this.store = store;
    this.limiter = typeof rate === 'number' ? dexScreenerRateLimiter(rate) : rate;
  }

  private async get<T>(
    path: string,
    ttlMs: number,
    signal?: AbortSignal,
    cacheScope?: string,
    valid?: (value: T) => boolean,
  ): Promise<T> {
    const key = cacheScope ? `ds:${cacheScope}:${path}` : `ds:${path}`;
    const hit = await this.store.cacheGet<T>(key);
    signal?.throwIfAborted();
    if (hit !== undefined && (!valid || valid(hit))) return hit;
    const v = await jsonCall<T>(this.http, this.limiter, {
      url: `${this.base}${path}`,
      provider: 'dexscreener',
      maxBytes: 3_000_000,
      timeoutMs: 10_000,
      allowHosts: [this.host],
      signal,
    });
    if (valid && !valid(v)) throw new ProviderError('dexscreener', 'bad_content', 'Unexpected DEX Screener response');
    await this.store.cacheSet(key, v, ttlMs);
    return v;
  }

  /** Pairs for up to 30 token addresses (base or quote side). */
  async tokenPairs(mints: string[], signal?: AbortSignal, ttlMs = 120_000, cacheScope?: string): Promise<DsPair[]> {
    const out: DsPair[] = [];
    for (let i = 0; i < mints.length; i += 30) {
      const batch = mints.slice(i, i + 30);
      const r = await this.get<DsPair[]>(
        `/tokens/v1/solana/${batch.join(',')}`,
        ttlMs,
        signal,
        cacheScope,
        Array.isArray,
      );
      out.push(...r);
    }
    return out.filter(isSolanaPair);
  }

  async pair(pairAddress: string, signal?: AbortSignal, ttlMs = 600_000, cacheScope?: string): Promise<DsPair | null> {
    const r = await this.get<{ pairs?: DsPair[] | null; pair?: DsPair | null }>(
      `/latest/dex/pairs/solana/${pairAddress}`,
      ttlMs,
      signal,
      cacheScope,
    );
    return (
      (r?.pairs ?? (r?.pair ? [r.pair] : [])).find(
        (p) => isSolanaPair(p) && p.pairAddress.toLowerCase() === pairAddress.toLowerCase(),
      ) ?? null
    );
  }

  async search(q: string, signal?: AbortSignal): Promise<DsPair[]> {
    const r = await this.get<{ pairs?: DsPair[] }>(`/latest/dex/search?q=${encodeURIComponent(q)}`, 300_000, signal);
    return (r?.pairs ?? []).filter(isSolanaPair);
  }

  async latestProfiles(
    signal?: AbortSignal,
  ): Promise<
    { chainId: string; tokenAddress: string; icon?: string; links?: { type?: string; label?: string; url: string }[] }[]
  > {
    return this.get('/token-profiles/latest/v1', 60_000, signal, undefined, Array.isArray);
  }
}
