import type { ArtworkRow, LinkedToken, PairRow, TokenRow } from './store-types.ts';

export const TOKEN_UPSERT = `INSERT INTO tokens(mint, program, name, symbol, decimals, metadata_uri, metadata_source, index_status, index_error, discovered_via, first_indexed_at, refreshed_at)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
 ON CONFLICT(mint) DO UPDATE SET program=excluded.program, name=COALESCE(excluded.name, tokens.name),
   symbol=COALESCE(excluded.symbol, tokens.symbol), decimals=excluded.decimals, metadata_uri=excluded.metadata_uri,
   metadata_source=excluded.metadata_source, index_status=excluded.index_status, index_error=excluded.index_error,
   discovered_via=COALESCE(tokens.discovered_via, excluded.discovered_via), refreshed_at=excluded.refreshed_at`;

export const LINKED_TOKEN_UPSERT = `INSERT INTO tokens(mint, program, name, symbol, decimals, metadata_uri, metadata_source, index_status, index_error, discovered_via, first_indexed_at, refreshed_at, description, launch_created_at, launch_logo)
 VALUES(?, NULL, ?, ?, NULL, NULL, NULL, 'ok', NULL, ?, ?, ?, ?, ?, ?)
 ON CONFLICT(mint) DO UPDATE SET name=COALESCE(tokens.name, excluded.name), symbol=COALESCE(tokens.symbol, excluded.symbol),
   description=COALESCE(tokens.description, excluded.description),
   launch_created_at=COALESCE(excluded.launch_created_at, tokens.launch_created_at), launch_logo=COALESCE(tokens.launch_logo, excluded.launch_logo)`;

export const PAIR_UPSERT = `INSERT INTO pairs(pair_address, mint, quote_mint, quote_symbol, dex_id, url, price_usd, liquidity_usd, fdv, pair_created_at, refreshed_at)
 VALUES(?,?,?,?,?,?,?,?,?,?,?)
 ON CONFLICT(pair_address) DO UPDATE SET mint=excluded.mint, quote_mint=excluded.quote_mint, quote_symbol=excluded.quote_symbol,
   dex_id=excluded.dex_id, url=excluded.url, price_usd=excluded.price_usd, liquidity_usd=excluded.liquidity_usd, fdv=excluded.fdv,
   pair_created_at=excluded.pair_created_at, refreshed_at=excluded.refreshed_at`;

const ARTWORK_COLUMNS = [
  'mint',
  'source',
  'url',
  'status',
  'error',
  'width',
  'height',
  'exact_sha',
  'phash_full',
  'dhash_full',
  'phash_center',
  'dhash_center',
  'low_detail',
  'thumb',
  'fetched_at',
] as const;

function artworkUpsert(preserveHashed: boolean) {
  const insert = ARTWORK_COLUMNS.map(() => '?').join(',');
  const update = ARTWORK_COLUMNS.slice(2).map((column) => {
    const value =
      preserveHashed && column !== 'error'
        ? `CASE WHEN artworks.status IN ('hashed','low_detail') THEN artworks.${column} ELSE excluded.${column} END`
        : `excluded.${column}`;
    return `${column}=${value}`;
  });
  return `INSERT INTO artworks(${ARTWORK_COLUMNS.join(',')}) VALUES(${insert})
    ON CONFLICT(mint, source) DO UPDATE SET ${update.join(',')}`;
}

export const ARTWORK_UPSERT = artworkUpsert(false);
export const ARTWORK_REFRESH_FAILURE = artworkUpsert(true);

export const POST_TOKENS = `SELECT l.mint, l.url FROM token_post_links l JOIN tokens t ON t.mint = l.mint
 WHERE l.post_id = ? AND t.index_status = 'ok' ORDER BY l.mint LIMIT 50`;

export const PROFILE_TOKENS = `SELECT l.mint FROM token_profile_links l JOIN tokens t ON t.mint = l.mint
 WHERE l.handle = ? AND t.index_status = 'ok' ORDER BY t.refreshed_at DESC, l.mint LIMIT ?`;

export const ARTWORK_HASHES = `SELECT a.mint, a.source, a.exact_sha, a.phash_full, a.dhash_full, a.phash_center, a.dhash_center, a.low_detail
 FROM artworks a JOIN tokens t ON t.mint = a.mint
 WHERE a.status IN ('hashed','low_detail') AND t.index_status = 'ok'`;

export const ARTWORK_THUMB = `SELECT thumb FROM artworks WHERE mint = ? AND thumb IS NOT NULL
 ORDER BY source = 'onchain-metadata' DESC, source LIMIT 1`;

export const TOKEN_COVERAGE = `SELECT COUNT(*) n, MIN(refreshed_at) lo, MAX(refreshed_at) hi
 FROM tokens WHERE index_status = 'ok'`;

export const DISTINCT_ARTWORKS = `SELECT COUNT(DISTINCT a.mint) n FROM artworks a JOIN tokens t ON t.mint = a.mint
 WHERE t.index_status = 'ok' AND a.status IN ('hashed','low_detail')`;

export const ARTWORK_SOURCES = `SELECT a.source, COUNT(*) n FROM artworks a JOIN tokens t ON t.mint = a.mint
 WHERE t.index_status = 'ok' AND a.status IN ('hashed','low_detail') GROUP BY a.source`;

export function tokenValues(token: Omit<TokenRow, 'first_indexed_at' | 'refreshed_at'>, now: string) {
  return [
    token.mint,
    token.program,
    token.name,
    token.symbol,
    token.decimals,
    token.metadata_uri,
    token.metadata_source,
    token.index_status,
    token.index_error,
    token.discovered_via,
    now,
    now,
  ];
}

export function linkedTokenValues(mint: string, token: LinkedToken, now: string) {
  return [
    mint,
    token.name,
    token.symbol?.replace(/^\$+/, '') ?? null,
    token.via,
    now,
    now,
    token.description,
    token.createdAt ?? null,
    token.logo ?? null,
  ];
}

export function pairValues(pair: PairRow) {
  return [
    pair.pair_address,
    pair.mint,
    pair.quote_mint,
    pair.quote_symbol,
    pair.dex_id,
    pair.url,
    pair.price_usd,
    pair.liquidity_usd,
    pair.fdv,
    pair.pair_created_at,
    pair.refreshed_at,
  ];
}

export function artworkValues(artwork: Omit<ArtworkRow, 'id'>) {
  return ARTWORK_COLUMNS.map((column) => artwork[column]);
}
