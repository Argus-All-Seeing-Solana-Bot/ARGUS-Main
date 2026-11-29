// Solana RPC and DEX Screener clients. Both go through the bounded Http layer,
// a per-provider rate limiter and the SQLite response cache.
import type { Http, HttpRequest } from './http.ts';
import { ProviderError } from './http.ts';
import { RateLimiter, RateLimitWait, retryAfterMs } from './ratelimit.ts';
import type { Store } from './db.ts';
import type { AddressClass } from '../../shared/types.ts';
import { SPL_TOKEN_PROGRAM, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM } from '../../shared/solana.ts';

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
      throw new ProviderError(req.provider, 'rate_limited', `Rate limited (retry in ${Math.round(wait / 1000)} s)`, 429);
    }
    if (res.status >= 500 && attempt < 1) {
      await new Promise((r) => setTimeout(r, 400));
      continue;
    }
    if (res.status < 200 || res.status >= 300) throw new ProviderError(req.provider, 'http', `HTTP ${res.status}`, res.status);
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
  token2022Metadata?: { name: string; symbol: string; uri: string };
}

export function classifyAccount(acc: ParsedAccount | null): Classified {
  if (!acc) return { classification: 'not_found' };
  if (acc.executable) return { classification: 'program' };
  const parsed = Array.isArray(acc.data) ? undefined : acc.data.parsed;
  if (acc.owner === SPL_TOKEN_PROGRAM || acc.owner === TOKEN_2022_PROGRAM) {
    const program = acc.owner === SPL_TOKEN_PROGRAM ? 'spl-token' : 'token-2022';
    if (parsed?.type === 'mint') {
      const info = parsed.info ?? {};
      const exts = (info.extensions as { extension: string; state: Record<string, string> }[] | undefined) ?? [];
      const md = exts.find((x) => x.extension === 'tokenMetadata')?.state;
      return {
        classification: 'mint',
        program,
        decimals: typeof info.decimals === 'number' ? info.decimals : undefined,
        supply: typeof info.supply === 'string' && typeof info.decimals === 'number' ? Number(info.supply) / 10 ** info.decimals : undefined,
        mintAuthority: (info.mintAuthority as string | null | undefined) ?? null,
        freezeAuthority: (info.freezeAuthority as string | null | undefined) ?? null,
        token2022Metadata: md ? { name: md.name ?? '', symbol: md.symbol ?? '', uri: md.uri ?? '' } : undefined,
      };
    }
    if (parsed?.type === 'account') return { classification: 'token_account', program, mint: String(parsed.info?.mint ?? '') };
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
  private readonly store: Store;
  readonly limiter: RateLimiter;
  constructor(http: Http, url: string, rps: number, store: Store) {
    this.http = http;
    this.url = url;
    this.host = new URL(url).hostname;
    this.store = store;
    this.limiter = new RateLimiter('solana_rpc', rps, Math.max(2, Math.ceil(rps)));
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
    if (res.error) {
      const kind = res.error.code === 429 || /rate/i.test(res.error.message) ? 'rate_limited' : 'http';
      throw new ProviderError('solana_rpc', kind, `RPC error ${res.error.code}: ${res.error.message}`);
    }
    return res.result as T;
  }

  /** Classify addresses with getMultipleAccounts (jsonParsed). Cached: mints for a day, others briefly. */
  async classify(addresses: string[], signal?: AbortSignal): Promise<Map<string, Classified>> {
    const out = new Map<string, Classified>();
    const todo: string[] = [];
    for (const a of new Set(addresses)) {
      const c = this.store.cacheGet<Classified>(`rpc:classify:${a}`);
      if (c) out.set(a, c);
      else todo.push(a);
    }
    for (let i = 0; i < todo.length; i += 100) {
      const batch = todo.slice(i, i + 100);
      const r = await this.call<{ value: (ParsedAccount | null)[] }>(
        'getMultipleAccounts',
        [batch, { encoding: 'jsonParsed', commitment: 'confirmed' }],
        signal,
      );
      batch.forEach((a, j) => {
        const c = classifyAccount(r.value[j] ?? null);
        out.set(a, c);
        const ttl = c.classification === 'mint' || c.classification === 'pool' || c.classification === 'program' ? 86_400_000 : 600_000;
        this.store.cacheSet(`rpc:classify:${a}`, c, ttl);
      });
    }
    return out;
  }

  async getMultipleBase64(addresses: string[], signal?: AbortSignal): Promise<Map<string, Buffer | null>> {
    const out = new Map<string, Buffer | null>();
    for (let i = 0; i < addresses.length; i += 100) {
      const batch = addresses.slice(i, i + 100);
      const r = await this.call<{ value: ({ data: [string, string] } | null)[] }>(
        'getMultipleAccounts',
        [batch, { encoding: 'base64', commitment: 'confirmed' }],
        signal,
      );
      batch.forEach((a, j) => {
        const v = r.value[j];
        out.set(a, v ? Buffer.from(v.data[0], 'base64') : null);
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
    for (const id of new Set(ids)) {
      const c = this.store.cacheGet<DasAsset | null>(`das:${id}`);
      if (c) out.set(id, c);
      else if (c === undefined) todo.push(id);
    }
    for (let i = 0; i < todo.length; i += 100) {
      const batch = todo.slice(i, i + 100);
      let r: (RawAsset | null)[];
      try {
        r = await this.call<(RawAsset | null)[]>('getAssetBatch', { ids: batch } as unknown as unknown[], signal);
      } catch (e) {
        if (e instanceof ProviderError && /-32601|method not found|not supported/i.test(e.message))
          throw new ProviderError('solana_rpc', 'http', 'This RPC does not support the DAS API (getAssetBatch). Use a DAS-capable RPC such as Helius for token images and details.');
        throw e;
      }
      batch.forEach((id, j) => {
        const a = r[j];
        const v = a ? toDas(a) : null;
        if (v) out.set(id, v);
        this.store.cacheSet(`das:${id}`, v, v ? 3_600_000 : 600_000);
      });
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
  token_info?: { supply?: number; decimals?: number; token_program?: string; price_info?: { price_per_token?: number } };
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
  const file = a.content?.files?.find((f) => (f.mime ?? '').startsWith('image/')) ?? a.content?.files?.[0];
  const md = a.content?.metadata ?? {};
  const ti = a.token_info ?? {};
  const clean = (x?: string) => (x && x.trim() ? x.trim() : null);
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
  priceUsd?: string;
  liquidity?: { usd?: number };
  fdv?: number;
  marketCap?: number;
  pairCreatedAt?: number;
  info?: {
    imageUrl?: string;
    header?: string;
    openGraph?: string;
    websites?: { url: string; label?: string }[];
    socials?: { type: string; url: string }[];
  };
}

export class DexScreener {
  private readonly http: Http;
  private readonly base: string;
  private readonly host: string;
  private readonly store: Store;
  readonly limiter: RateLimiter;
  constructor(http: Http, base: string, rpm: number, store: Store) {
    this.http = http;
    this.base = base.replace(/\/$/, '');
    this.host = new URL(base).hostname;
    this.store = store;
    this.limiter = new RateLimiter('dexscreener', rpm / 60, 5);
  }

  private async get<T>(path: string, ttlMs: number, signal?: AbortSignal): Promise<T> {
    const key = `ds:${path}`;
    const hit = this.store.cacheGet<T>(key);
    if (hit !== undefined) return hit;
    const v = await jsonCall<T>(this.http, this.limiter, {
      url: `${this.base}${path}`,
      provider: 'dexscreener',
      maxBytes: 3_000_000,
      timeoutMs: 10_000,
      allowHosts: [this.host],
      signal,
    });
    this.store.cacheSet(key, v, ttlMs);
    return v;
  }

  /** Pairs for up to 30 token addresses (base or quote side). */
  async tokenPairs(mints: string[], signal?: AbortSignal, ttlMs = 120_000): Promise<DsPair[]> {
    const out: DsPair[] = [];
    for (let i = 0; i < mints.length; i += 30) {
      const batch = mints.slice(i, i + 30);
      const r = await this.get<DsPair[]>(`/tokens/v1/solana/${batch.join(',')}`, ttlMs, signal);
      out.push(...(Array.isArray(r) ? r : []));
    }
    return out.filter((p) => p.chainId === 'solana');
  }

  async pair(pairAddress: string, signal?: AbortSignal): Promise<DsPair | null> {
    const r = await this.get<{ pairs?: DsPair[] | null; pair?: DsPair | null }>(
      `/latest/dex/pairs/solana/${pairAddress}`,
      600_000,
      signal,
    );
    return r.pairs?.[0] ?? r.pair ?? null;
  }

  async search(q: string, signal?: AbortSignal): Promise<DsPair[]> {
    const r = await this.get<{ pairs?: DsPair[] }>(`/latest/dex/search?q=${encodeURIComponent(q)}`, 300_000, signal);
    return (r.pairs ?? []).filter((p) => p.chainId === 'solana');
  }

  async latestProfiles(): Promise<{ chainId: string; tokenAddress: string; icon?: string; links?: { type?: string; label?: string; url: string }[] }[]> {
    return this.get('/token-profiles/latest/v1', 60_000);
  }
}
