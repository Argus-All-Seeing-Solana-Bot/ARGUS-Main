import { claimedStatusId } from '../../../shared/solana.ts';
import type { Coverage } from '../../../shared/types.ts';
import {
  ARTWORK_HASHES,
  ARTWORK_REFRESH_FAILURE,
  ARTWORK_SOURCES,
  ARTWORK_THUMB,
  ARTWORK_UPSERT,
  artworkValues,
  DISTINCT_ARTWORKS,
  LINKED_TOKEN_UPSERT,
  linkedTokenValues,
  PAIR_UPSERT,
  pairValues,
  POST_TOKENS,
  PROFILE_TOKENS,
  TOKEN_COVERAGE,
  TOKEN_UPSERT,
  tokenValues,
} from '../../../server/src/store-queries.ts';
import type {
  ArtworkHashes,
  ArtworkRow,
  CacheEntry,
  LinkedToken,
  LinkSnapshots,
  PairRow,
  StoreBackend,
  TokenRow,
} from '../../../server/src/store-types.ts';
import { snapshotOperations, watcherLinkOperations, type SqlOperation, type SqlValue } from './d1-store-links.ts';

export interface D1StoreResult<T = unknown> {
  success: boolean;
  results: T[];
}

export interface D1StoreStatement {
  bind(...values: SqlValue[]): D1StoreStatement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<D1StoreResult<T>>;
  run(): Promise<D1StoreResult>;
}

export interface D1StoreDatabase {
  prepare(sql: string): D1StoreStatement;
  batch<T>(statements: D1StoreStatement[]): Promise<D1StoreResult<T>[]>;
}

interface CacheRow {
  key: string;
  value: string;
}

interface Revision {
  artwork_revision: number;
  lookup_revision: number;
}

type ArtworkCoverage = Pick<Coverage, 'tokensWithArtwork' | 'artworks' | 'artworkSources'>;

interface ArtworkCache {
  hashes?: { revision: number; rows: ArtworkHashes[] };
  coverage?: { revision: number; values: ArtworkCoverage };
}

const CACHE_READ = 'SELECT key, value FROM cache WHERE expires_at >= ?';
const CACHE_UPDATE = `ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at`;
const REVISIONS = 'SELECT artwork_revision, lookup_revision FROM index_state WHERE id = 1';
const MAX_SELECT_VALUES = 90;
const MAX_CACHE_ROWS = 30;
const MAX_CACHE_ROW_BYTES = 1_900_000;
const encoder = new TextEncoder();
const artworksByDatabase = new WeakMap<D1StoreDatabase, ArtworkCache>();

function split<T>(items: readonly T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
  return batches;
}

function placeholders(size: number) {
  return Array(size).fill('?').join(',');
}

function check<T>(result: D1StoreResult<T>) {
  if (!result.success) throw new Error('D1 did not complete the query');
  return result;
}

function decodeCache<T>(value: string): T | undefined {
  try {
    return JSON.parse(value) as T;
  } catch {
    return undefined;
  }
}

export class D1Store implements StoreBackend {
  private readonly db: D1StoreDatabase;
  private readonly artworkCache: ArtworkCache;

  constructor(db: D1StoreDatabase) {
    this.db = db;
    this.artworkCache = artworksByDatabase.get(db) ?? {};
    artworksByDatabase.set(db, this.artworkCache);
  }

  private statement(sql: string, values: SqlValue[]) {
    const statement = this.db.prepare(sql);
    return values.length ? statement.bind(...values) : statement;
  }

  private async first<T>(sql: string, ...values: SqlValue[]) {
    return (await this.statement(sql, values).first<T>()) ?? undefined;
  }

  private async all<T>(sql: string, ...values: SqlValue[]) {
    return check(await this.statement(sql, values).all<T>()).results;
  }

  private async run(sql: string, ...values: SqlValue[]) {
    check(await this.statement(sql, values).run());
  }

  private async batch<T = unknown>(operations: SqlOperation[]) {
    if (!operations.length) return [];
    const results = await this.db.batch<T>(operations.map(([sql, ...values]) => this.statement(sql, values)));
    if (results.length !== operations.length) throw new Error('D1 returned an incomplete batch');
    return results.map((result) => check(result).results);
  }

  private async revisions() {
    const row = await this.first<Revision>(REVISIONS);
    if (!row) throw new Error('Argus D1 migrations are required');
    return row;
  }

  async indexRevision() {
    const { artwork_revision, lookup_revision } = await this.revisions();
    return `${artwork_revision}:${lookup_revision}`;
  }

  async cacheGet<T>(key: string) {
    const row = await this.first<CacheRow>(`${CACHE_READ} AND key = ?`, Date.now(), key).catch(() => undefined);
    return row ? decodeCache<T>(row.value) : undefined;
  }

  async cacheGetMany<T>(keys: readonly string[]): Promise<Map<string, T>> {
    const operations = split([...new Set(keys)], MAX_SELECT_VALUES).map<SqlOperation>((batch) => [
      `${CACHE_READ} AND key IN (${placeholders(batch.length)})`,
      Date.now(),
      ...batch,
    ]);
    const rows = await this.batch<CacheRow>(operations).catch(() => []);
    const out = new Map<string, T>();
    for (const { key, value } of rows.flat()) {
      const entry = decodeCache<T>(value);
      if (entry !== undefined) out.set(key, entry);
    }
    return out;
  }

  async cacheSet(key: string, value: unknown, ttlMs: number) {
    await this.cacheSetMany([{ key, value, ttlMs }]);
  }

  async cacheSetMany(entries: readonly CacheEntry[]) {
    const now = Date.now();
    const rows = entries.flatMap(({ key, value, ttlMs }): SqlValue[][] => {
      try {
        const encoded = JSON.stringify(value);
        if (encoded === undefined || !Number.isFinite(ttlMs) || encoded.length + key.length > MAX_CACHE_ROW_BYTES)
          return [];
        return encoder.encode(encoded).byteLength + encoder.encode(key).byteLength > MAX_CACHE_ROW_BYTES
          ? []
          : [[key, encoded, now + ttlMs]];
      } catch {
        return [];
      }
    });
    const operations = split(rows, MAX_CACHE_ROWS).map<SqlOperation>((batch) => [
      `INSERT INTO cache(key, value, expires_at) VALUES ${batch.map(() => '(?,?,?)').join(',')} ${CACHE_UPDATE}`,
      ...batch.flat(),
    ]);
    await this.batch(operations).catch(() => {});
  }

  async purgeExpiredCache() {
    await this.run(
      'DELETE FROM cache WHERE rowid IN (SELECT rowid FROM cache WHERE expires_at < ? ORDER BY expires_at LIMIT 10000)',
      Date.now(),
    );
  }

  getToken(mint: string) {
    return this.first<TokenRow>('SELECT * FROM tokens WHERE mint = ?', mint);
  }

  async getTokens(mints: readonly string[]) {
    const operations = split([...new Set(mints)], MAX_SELECT_VALUES).map<SqlOperation>((batch) => [
      `SELECT * FROM tokens WHERE mint IN (${placeholders(batch.length)})`,
      ...batch,
    ]);
    const rows = (await this.batch<TokenRow>(operations)).flat();
    return new Map(rows.map((token) => [token.mint, token]));
  }

  tokensBySymbol(symbol: string) {
    return this.all<TokenRow>(
      "SELECT * FROM tokens WHERE symbol = ? COLLATE NOCASE AND index_status = 'ok' LIMIT 50",
      symbol,
    );
  }

  async tokensLinkingPost(postId: string) {
    const links = await this.all<{ mint: string; url: string }>(POST_TOKENS, postId);
    return links.filter(({ url }) => claimedStatusId(url) === postId);
  }

  async tokensLinkingProfile(handle: string, limit: number) {
    const rows = await this.all<{ mint: string }>(PROFILE_TOKENS, handle.toLowerCase(), limit);
    return rows.map(({ mint }) => mint);
  }

  upsertToken(token: Omit<TokenRow, 'first_indexed_at' | 'refreshed_at'>, now = new Date().toISOString()) {
    return this.run(TOKEN_UPSERT, ...tokenValues(token, now));
  }

  async noteLinkedToken(mint: string, token: LinkedToken, links: string[]) {
    const now = Date.now();
    await this.batch([
      [LINKED_TOKEN_UPSERT, ...linkedTokenValues(mint, token, new Date(now).toISOString())],
      ...watcherLinkOperations(mint, links, now),
    ]);
  }

  async refreshSocialLinks(mint: string, snapshots: LinkSnapshots, observedAt = Date.now()) {
    await this.batch(snapshotOperations(mint, snapshots, observedAt));
  }

  async setDescription(mint: string, description: string | null) {
    if (description)
      await this.run('UPDATE tokens SET description = ? WHERE mint = ?', description.slice(0, 500), mint);
  }

  upsertPair(pair: PairRow) {
    return this.run(PAIR_UPSERT, ...pairValues(pair));
  }

  getPair(address: string) {
    return this.first<PairRow>('SELECT * FROM pairs WHERE pair_address = ?', address);
  }

  bestPair(mint: string) {
    return this.first<PairRow>(
      'SELECT * FROM pairs WHERE mint = ? ORDER BY COALESCE(liquidity_usd, 0) DESC LIMIT 1',
      mint,
    );
  }

  upsertArtwork(artwork: Omit<ArtworkRow, 'id'>) {
    return this.run(ARTWORK_UPSERT, ...artworkValues(artwork));
  }

  recordArtworkFailure(artwork: Omit<ArtworkRow, 'id'>, preserveHashed: boolean) {
    return this.run(preserveHashed ? ARTWORK_REFRESH_FAILURE : ARTWORK_UPSERT, ...artworkValues(artwork));
  }

  async hashedArtworks() {
    const { artwork_revision: revision } = await this.revisions();
    if (this.artworkCache.hashes?.revision === revision) return this.artworkCache.hashes.rows;
    const rows = await this.all<ArtworkHashes>(ARTWORK_HASHES);
    if ((this.artworkCache.hashes?.revision ?? -1) <= revision) this.artworkCache.hashes = { revision, rows };
    return rows;
  }

  artworksFor(mint: string) {
    return this.all<ArtworkRow>('SELECT * FROM artworks WHERE mint = ?', mint);
  }

  async artworkThumb(mint: string) {
    return (await this.first<{ thumb: string }>(ARTWORK_THUMB, mint))?.thumb ?? null;
  }

  async startRun(source: string, requested: number) {
    const row = await this.first<{ id: number }>(
      'INSERT INTO index_runs(started_at, source, requested) VALUES(?,?,?) RETURNING id',
      new Date().toISOString(),
      source,
      requested,
    );
    if (!row) throw new Error('D1 did not return an index run ID');
    return row.id;
  }

  finishRun(id: number, counts: { indexed: number; skipped: number; failed: number }) {
    return this.run(
      'UPDATE index_runs SET finished_at=?, indexed=?, skipped=?, failed=? WHERE id=?',
      new Date().toISOString(),
      counts.indexed,
      counts.skipped,
      counts.failed,
      id,
    );
  }

  private async artworkCoverage(revision: number): Promise<ArtworkCoverage> {
    if (this.artworkCache.coverage?.revision === revision) return this.artworkCache.coverage.values;
    const [distinct, counts] = await this.batch([[DISTINCT_ARTWORKS], [ARTWORK_SOURCES]]);
    const withArtwork = distinct?.[0] as { n: number } | undefined;
    const artwork = (counts ?? []) as { source: string; n: number }[];
    const values = {
      tokensWithArtwork: withArtwork?.n ?? 0,
      artworks: artwork.reduce((sum, { n }) => sum + n, 0),
      artworkSources: Object.fromEntries(artwork.map(({ source, n }) => [source, n])),
    };
    if ((this.artworkCache.coverage?.revision ?? -1) <= revision) this.artworkCache.coverage = { revision, values };
    return values;
  }

  async coverage(): Promise<Coverage> {
    const [tokens, runs, revisions] = await this.batch([
      [TOKEN_COVERAGE],
      ['SELECT MAX(finished_at) AS time FROM index_runs'],
      [REVISIONS],
    ]);
    const token = tokens?.[0] as { n: number; lo: string | null; hi: string | null } | undefined;
    const run = runs?.[0] as { time: string | null } | undefined;
    const revision = revisions?.[0] as Revision | undefined;
    if (!revision) throw new Error('Argus D1 migrations are required');
    const artwork = await this.artworkCoverage(revision.artwork_revision);
    return {
      tokens: token?.n ?? 0,
      ...artwork,
      artworkSources: { ...artwork.artworkSources },
      oldestRefresh: token?.lo ?? null,
      newestRefresh: token?.hi ?? null,
      lastIndexRun: run?.time ?? null,
    };
  }
}
