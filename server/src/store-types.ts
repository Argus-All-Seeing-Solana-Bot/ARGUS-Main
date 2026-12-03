import type { Coverage } from '../../shared/types.ts';

export type LinkSource =
  | 'indexed'
  | 'dexscreener'
  | 'dexscreener-search'
  | 'metadata'
  | 'metadata-search'
  | 'das'
  | 'mobula'
  | 'launch-watcher';
export type LinkSnapshots = Partial<Record<LinkSource, readonly string[]>>;
export interface TokenRow {
  mint: string;
  program: string | null;
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  metadata_uri: string | null;
  metadata_source: string | null;
  index_status: string;
  index_error: string | null;
  discovered_via: string | null;
  first_indexed_at: string;
  refreshed_at: string;
  social_links?: string | null;
  description?: string | null;
  launch_created_at?: number | null;
  launch_logo?: string | null;
}

export function tokenSocialLinks(row?: Pick<TokenRow, 'social_links'>): string[] {
  if (!row?.social_links) return [];
  try {
    const links: unknown = JSON.parse(row.social_links);
    return Array.isArray(links) ? links.filter((link): link is string => typeof link === 'string') : [];
  } catch {
    return [];
  }
}

export interface ArtworkRow {
  id: number;
  mint: string;
  source: string;
  url: string;
  status: string;
  error: string | null;
  width: number | null;
  height: number | null;
  exact_sha: string | null;
  phash_full: string | null;
  dhash_full: string | null;
  phash_center: string | null;
  dhash_center: string | null;
  low_detail: number;
  thumb: string | null;
  fetched_at: string;
}

export type ArtworkHashes = Pick<
  ArtworkRow,
  'mint' | 'source' | 'exact_sha' | 'phash_full' | 'dhash_full' | 'phash_center' | 'dhash_center' | 'low_detail'
>;

export interface PairRow {
  pair_address: string;
  mint: string;
  quote_mint: string | null;
  quote_symbol: string | null;
  dex_id: string | null;
  url: string | null;
  price_usd: number | null;
  liquidity_usd: number | null;
  fdv: number | null;
  pair_created_at: string | null;
  refreshed_at: string;
}

export interface LinkedToken {
  name: string | null;
  symbol: string | null;
  description: string | null;
  via: string;
  createdAt?: number | null;
  logo?: string | null;
}

export interface CacheEntry {
  key: string;
  value: unknown;
  ttlMs: number;
}

export type Awaitable<T> = T | Promise<T>;

export interface StoreBackend {
  indexRevision(): Awaitable<string>;
  coverage(): Awaitable<Coverage>;
  cacheGet<T>(key: string): Awaitable<T | undefined>;
  cacheSet(key: string, value: unknown, ttlMs: number): Awaitable<void>;
  cacheGetMany?<T>(keys: readonly string[]): Awaitable<Map<string, T>>;
  cacheSetMany?(entries: readonly CacheEntry[]): Awaitable<void>;
  getToken(mint: string): Awaitable<TokenRow | undefined>;
  getTokens?(mints: readonly string[]): Awaitable<Map<string, TokenRow>>;
  tokensBySymbol(symbol: string): Awaitable<TokenRow[]>;
  tokensLinkingPost(postId: string): Awaitable<{ mint: string; url: string }[]>;
  tokensLinkingProfile(handle: string, limit: number): Awaitable<string[]>;
  upsertToken(token: Omit<TokenRow, 'first_indexed_at' | 'refreshed_at'>, now?: string): Awaitable<void>;
  noteLinkedToken(mint: string, token: LinkedToken, links: string[]): Awaitable<void>;
  refreshSocialLinks(mint: string, snapshots: LinkSnapshots, observedAt?: number): Awaitable<void>;
  setDescription(mint: string, description: string | null): Awaitable<void>;
  upsertPair(pair: PairRow): Awaitable<void>;
  getPair(address: string): Awaitable<PairRow | undefined>;
  bestPair(mint: string): Awaitable<PairRow | undefined>;
  upsertArtwork(artwork: Omit<ArtworkRow, 'id'>): Awaitable<void>;
  recordArtworkFailure(artwork: Omit<ArtworkRow, 'id'>, preserveHashed: boolean): Awaitable<void>;
  hashedArtworks(): Awaitable<ArtworkHashes[]>;
  artworksFor(mint: string): Awaitable<ArtworkRow[]>;
  artworkThumb(mint: string): Awaitable<string | null>;
  startRun(source: string, requested: number): Awaitable<number>;
  finishRun(id: number, counts: { indexed: number; skipped: number; failed: number }): Awaitable<void>;
}
