import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Coverage } from '../../shared/types.ts';
import { claimedStatusId } from '../../shared/solana.ts';
import { exactPostLinks, exactProfileHandles, INDEXED_SOURCES } from './store-links.ts';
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
} from './store-queries.ts';
import { STORE_INDEX_REVISIONS, STORE_SCHEMA } from './store-schema.ts';
import {
  tokenSocialLinks,
  type ArtworkHashes,
  type ArtworkRow,
  type CacheEntry,
  type LinkedToken,
  type LinkSnapshots,
  type LinkSource,
  type PairRow,
  type StoreBackend,
  type TokenRow,
} from './store-types.ts';

export { tokenSocialLinks } from './store-types.ts';
export type { ArtworkHashes, ArtworkRow, PairRow, TokenRow } from './store-types.ts';

export class Store implements StoreBackend {
  readonly db: DatabaseSync;
  private readonly revisionQuery: StatementSync;
  private artworkCache: { rows: ArtworkHashes[]; version: number } | null = null;
  private artworkCoverage: {
    counts: Pick<Coverage, 'tokensWithArtwork' | 'artworks' | 'artworkSources'>;
    version: number;
  } | null = null;
  private nextCachePurge = 0;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    try {
      this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
      this.writeTransaction(() => this.migrate());
      this.revisionQuery = this.db.prepare('SELECT artwork_revision, lookup_revision FROM index_state WHERE id = 1');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private writeTransaction(write: () => void) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      write();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private migrate() {
    const hadSources = this.db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'token_social_sources'")
      .get();
    const hadProfileLinks = this.db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'token_profile_links'")
      .get();
    this.db.exec(STORE_SCHEMA);
    const cols = new Set((this.db.prepare('PRAGMA table_info(tokens)').all() as { name: string }[]).map((c) => c.name));
    const addColumns = { social_links: 'TEXT', description: 'TEXT', launch_created_at: 'INTEGER', launch_logo: 'TEXT' };
    for (const [name, datatype] of Object.entries(addColumns)) {
      if (!cols.has(name)) this.db.exec(`ALTER TABLE tokens ADD COLUMN ${name} ${datatype}`);
    }
    if (!hadSources) this.migrateSocialLinks();
    if (!hadProfileLinks) this.migrateProfileLinks();
    this.db.exec(STORE_INDEX_REVISIONS);
  }

  private migrateProfileLinks() {
    const sources = this.db.prepare('SELECT mint, links AS social_links FROM token_social_sources').iterate();
    const add = this.db.prepare('INSERT OR IGNORE INTO token_profile_links(mint, handle) VALUES (?, ?)');
    for (const source of sources as Iterable<Pick<TokenRow, 'mint' | 'social_links'>>) {
      for (const handle of exactProfileHandles(tokenSocialLinks(source))) add.run(source.mint, handle);
    }
  }

  private migrateSocialLinks() {
    const rows = this.db
      .prepare('SELECT mint, social_links, discovered_via FROM tokens WHERE social_links IS NOT NULL')
      .all() as Pick<TokenRow, 'mint' | 'social_links' | 'discovered_via'>[];
    // The old post table accumulated links after they were removed from the current snapshot.
    this.db.exec('DELETE FROM token_post_links');
    const sourceRow = this.db.prepare(
      'INSERT INTO token_social_sources(mint, source, links, observed_at) VALUES(?, ?, ?, 0)',
    );
    const postRow = this.db.prepare('INSERT INTO token_post_links(mint, post_id, url) VALUES(?, ?, ?)');
    for (const row of rows) {
      const source = row.discovered_via === 'launch-watcher' ? 'launch-watcher' : 'indexed';
      const links = [...new Set(tokenSocialLinks(row))];
      sourceRow.run(row.mint, source, JSON.stringify(links));
      for (const [id, link] of exactPostLinks(links)) postRow.run(row.mint, id, link);
    }
  }

  private writePostLinks(mint: string, links: string[]) {
    const posts = exactPostLinks(links);
    const previous = this.db.prepare('SELECT post_id FROM token_post_links WHERE mint = ?').all(mint) as {
      post_id: string;
    }[];
    const remove = this.db.prepare('DELETE FROM token_post_links WHERE mint = ? AND post_id = ?');
    for (const { post_id } of previous) if (!posts.has(post_id)) remove.run(mint, post_id);
    const ins = this.db.prepare(
      'INSERT INTO token_post_links(mint, post_id, url) VALUES(?,?,?) ON CONFLICT(mint, post_id) DO UPDATE SET url = excluded.url WHERE token_post_links.url <> excluded.url',
    );
    for (const [id, link] of posts) ins.run(mint, id, link);
  }

  /** Tokens whose own metadata or DEX Screener profile links this X post. */
  tokensLinkingPost(postId: string): { mint: string; url: string }[] {
    const rows = this.db.prepare(POST_TOKENS).all(postId) as { mint: string; url: string }[];
    return rows.filter(({ url }) => claimedStatusId(url) === postId);
  }

  /** Tokens whose current source snapshots claim this exact X profile. */
  tokensLinkingProfile(handle: string, limit: number): string[] {
    const rows = this.db.prepare(PROFILE_TOKENS).all(handle.toLowerCase(), limit) as { mint: string }[];
    return rows.map(({ mint }) => mint);
  }

  private writeProfileLinks(mint: string, links: string[]) {
    const handles = JSON.stringify(exactProfileHandles(links));
    this.db
      .prepare('DELETE FROM token_profile_links WHERE mint = ? AND handle NOT IN (SELECT value FROM json_each(?))')
      .run(mint, handles);
    this.db
      .prepare('INSERT OR IGNORE INTO token_profile_links(mint, handle) SELECT ?, value FROM json_each(?)')
      .run(mint, handles);
  }

  /** Record a token another source vouched for (e.g. the launch watcher) without overwriting richer index data. */
  noteLinkedToken(mint: string, t: LinkedToken, links: string[]) {
    const now = new Date().toISOString();
    this.writeTransaction(() => {
      this.db.prepare(LINKED_TOKEN_UPSERT).run(...linkedTokenValues(mint, t, now));
      const existing = this.db
        .prepare("SELECT links AS social_links FROM token_social_sources WHERE mint = ? AND source = 'launch-watcher'")
        .get(mint) as Pick<TokenRow, 'social_links'> | undefined;
      this.writeLinkSnapshots(mint, { 'launch-watcher': [...tokenSocialLinks(existing), ...links] }, Date.now());
    });
  }

  setDescription(mint: string, d: string | null) {
    if (d) this.db.prepare('UPDATE tokens SET description = ? WHERE mint = ?').run(d.slice(0, 500), mint);
  }

  setSocialLinks(mint: string, links: string[]) {
    this.refreshSocialLinks(mint, { indexed: links });
  }

  refreshSocialLinks(mint: string, snapshots: LinkSnapshots, observedAt = Date.now()) {
    if (!Object.keys(snapshots).length) return;
    this.writeTransaction(() => this.writeLinkSnapshots(mint, snapshots, observedAt));
  }

  private writeLinkSnapshots(mint: string, snapshots: LinkSnapshots, observedAt: number) {
    const put = this.db.prepare(`
      INSERT INTO token_social_sources(mint, source, links, observed_at)
      SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM tokens WHERE mint = ?)
      ON CONFLICT(mint, source) DO UPDATE SET links = excluded.links, observed_at = excluded.observed_at
      WHERE excluded.observed_at >= observed_at AND (observed_at <> excluded.observed_at OR links <> excluded.links)
    `);
    const hasSnapshot = this.db.prepare('SELECT 1 FROM token_social_sources WHERE mint = ? AND source = ?');
    for (const [source, links] of Object.entries(snapshots)) {
      const authoritative = INDEXED_SOURCES[source as keyof typeof INDEXED_SOURCES];
      if (authoritative && (snapshots[authoritative] || hasSnapshot.get(mint, authoritative))) continue;
      put.run(mint, source, JSON.stringify([...new Set(links)]), observedAt, mint);
    }
    const read = this.db.prepare(`
      SELECT source, links AS social_links FROM token_social_sources WHERE mint = ?
      ORDER BY CASE source WHEN 'metadata' THEN 0 WHEN 'dexscreener' THEN 1 WHEN 'launch-watcher' THEN 3 ELSE 2 END, source
    `);
    const sources = read.all(mint) as { source: LinkSource; social_links: string }[];
    const current = new Set(sources.map(({ source }) => source));
    const obsolete = new Set<LinkSource>();
    for (const [fallback, source] of Object.entries(INDEXED_SOURCES)) {
      if (current.has(source)) obsolete.add(fallback as keyof typeof INDEXED_SOURCES);
    }
    if (current.has('dexscreener') && current.has('metadata') && snapshots.indexed === undefined)
      obsolete.add('indexed');
    const remove = this.db.prepare('DELETE FROM token_social_sources WHERE mint = ? AND source = ?');
    for (const source of obsolete) if (current.has(source)) remove.run(mint, source);
    const links = [...new Set(sources.flatMap((row) => (obsolete.has(row.source) ? [] : tokenSocialLinks(row))))];
    const display = JSON.stringify(links.slice(0, 20));
    this.db
      .prepare('UPDATE tokens SET social_links = ? WHERE mint = ? AND social_links IS NOT ?')
      .run(display, mint, display);
    this.writePostLinks(mint, links);
    this.writeProfileLinks(mint, links);
  }

  close() {
    this.db.close();
  }

  /** Clear the local snapshots, including any filled inside a caller-managed transaction. */
  invalidate() {
    this.artworkCache = null;
    this.artworkCoverage = null;
  }

  private revisions() {
    return this.revisionQuery.get() as {
      artwork_revision: number;
      lookup_revision: number;
    };
  }

  indexRevision(): string {
    const { artwork_revision, lookup_revision } = this.revisions();
    return `${artwork_revision}:${lookup_revision}`;
  }

  // ---- cache -------------------------------------------------------------
  cacheGet<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value, expires_at FROM cache WHERE key = ?').get(key) as
      { value: string; expires_at: number } | undefined;
    if (!row || row.expires_at < Date.now()) return undefined;
    return JSON.parse(row.value) as T;
  }
  cacheSet(key: string, value: unknown, ttlMs: number) {
    const now = Date.now();
    if (now >= this.nextCachePurge) {
      this.cachePurge();
      this.nextCachePurge = now + 15 * 60_000;
    }
    this.db
      .prepare(
        'INSERT INTO cache(key, value, expires_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at',
      )
      .run(key, JSON.stringify(value), now + ttlMs);
  }

  cacheGetMany<T>(keys: readonly string[]): Map<string, T> {
    const values = new Map<string, T>();
    for (const key of keys) {
      const value = this.cacheGet<T>(key);
      if (value !== undefined) values.set(key, value);
    }
    return values;
  }

  cacheSetMany(entries: readonly CacheEntry[]): void {
    if (!entries.length) return;
    this.writeTransaction(() => {
      for (const { key, value, ttlMs } of entries) this.cacheSet(key, value, ttlMs);
    });
  }
  cachePurge() {
    this.db.prepare('DELETE FROM cache WHERE expires_at < ?').run(Date.now());
  }

  // ---- tokens ------------------------------------------------------------
  upsertToken(t: Omit<TokenRow, 'first_indexed_at' | 'refreshed_at'>, now = new Date().toISOString()) {
    this.db.prepare(TOKEN_UPSERT).run(...tokenValues(t, now));
  }
  getToken(mint: string): TokenRow | undefined {
    return this.db.prepare('SELECT * FROM tokens WHERE mint = ?').get(mint) as TokenRow | undefined;
  }

  getTokens(mints: readonly string[]): Map<string, TokenRow> {
    const records = new Map<string, TokenRow>();
    for (const mint of mints) {
      if (records.has(mint)) continue;
      const token = this.getToken(mint);
      if (token) records.set(mint, token);
    }
    return records;
  }
  tokensBySymbol(symbol: string): TokenRow[] {
    return this.db
      .prepare("SELECT * FROM tokens WHERE symbol = ? COLLATE NOCASE AND index_status = 'ok' LIMIT 50")
      .all(symbol) as unknown as TokenRow[];
  }

  // ---- artworks ----------------------------------------------------------
  recordArtworkFailure(a: Omit<ArtworkRow, 'id'>, preserveHashed: boolean) {
    this.db.prepare(preserveHashed ? ARTWORK_REFRESH_FAILURE : ARTWORK_UPSERT).run(...artworkValues(a));
  }

  upsertArtwork(a: Omit<ArtworkRow, 'id'>) {
    this.db.prepare(ARTWORK_UPSERT).run(...artworkValues(a));
  }
  /** All hashed artworks, cached in memory until the index changes. */
  hashedArtworks(): ArtworkHashes[] {
    const version = this.revisions().artwork_revision;
    if (this.artworkCache?.version === version) return this.artworkCache.rows;
    const rows = this.db.prepare(ARTWORK_HASHES).all() as ArtworkHashes[];
    this.artworkCache = { rows, version };
    return rows;
  }
  artworksFor(mint: string): ArtworkRow[] {
    return this.db.prepare('SELECT * FROM artworks WHERE mint = ?').all(mint) as unknown as ArtworkRow[];
  }

  artworkThumb(mint: string): string | null {
    const row = this.db.prepare(ARTWORK_THUMB).get(mint) as { thumb: string } | undefined;
    return row?.thumb ?? null;
  }

  // ---- pairs -------------------------------------------------------------
  upsertPair(p: PairRow) {
    this.db.prepare(PAIR_UPSERT).run(...pairValues(p));
  }
  getPair(addr: string): PairRow | undefined {
    return this.db.prepare('SELECT * FROM pairs WHERE pair_address = ?').get(addr) as PairRow | undefined;
  }
  bestPair(mint: string): PairRow | undefined {
    return this.db
      .prepare('SELECT * FROM pairs WHERE mint = ? ORDER BY COALESCE(liquidity_usd, 0) DESC LIMIT 1')
      .get(mint) as PairRow | undefined;
  }

  // ---- index runs & coverage --------------------------------------------
  startRun(source: string, requested: number): number {
    const r = this.db
      .prepare('INSERT INTO index_runs(started_at, source, requested) VALUES(?,?,?)')
      .run(new Date().toISOString(), source, requested);
    return Number(r.lastInsertRowid);
  }
  finishRun(id: number, c: { indexed: number; skipped: number; failed: number }) {
    this.db
      .prepare('UPDATE index_runs SET finished_at=?, indexed=?, skipped=?, failed=? WHERE id=?')
      .run(new Date().toISOString(), c.indexed, c.skipped, c.failed, id);
  }

  private countArtworkCoverage() {
    const version = this.revisions().artwork_revision;
    if (this.artworkCoverage?.version === version) return this.artworkCoverage.counts;
    const one = <T>(sql: string) => this.db.prepare(sql).get() as T;
    const withArt = one<{ n: number }>(DISTINCT_ARTWORKS).n;
    const arts = this.db.prepare(ARTWORK_SOURCES).all() as { source: string; n: number }[];
    const counts = {
      tokensWithArtwork: withArt,
      artworks: arts.reduce((s, r) => s + r.n, 0),
      artworkSources: Object.fromEntries(arts.map((r) => [r.source, r.n])),
    };
    this.artworkCoverage = { counts, version };
    return counts;
  }

  coverage(): Coverage {
    const token = this.db.prepare(TOKEN_COVERAGE).get() as { n: number; lo: string | null; hi: string | null };
    const run = this.db.prepare('SELECT MAX(finished_at) t FROM index_runs').get() as { t: string | null };
    const artwork = this.countArtworkCoverage();
    return {
      tokens: token.n,
      ...artwork,
      artworkSources: { ...artwork.artworkSources },
      oldestRefresh: token.lo,
      newestRefresh: token.hi,
      lastIndexRun: run.t,
    };
  }
}
