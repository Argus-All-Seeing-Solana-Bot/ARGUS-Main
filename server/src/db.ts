import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Coverage } from '../../shared/types.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tokens (
  mint TEXT PRIMARY KEY,
  program TEXT,
  name TEXT,
  symbol TEXT,
  decimals INTEGER,
  metadata_uri TEXT,
  metadata_source TEXT,
  index_status TEXT NOT NULL DEFAULT 'ok',
  index_error TEXT,
  discovered_via TEXT,
  first_indexed_at TEXT NOT NULL,
  refreshed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tokens_symbol ON tokens(symbol COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS artworks (
  id INTEGER PRIMARY KEY,
  mint TEXT NOT NULL REFERENCES tokens(mint) ON DELETE CASCADE,
  source TEXT NOT NULL,
  url TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  width INTEGER,
  height INTEGER,
  exact_sha TEXT,
  phash_full TEXT,
  dhash_full TEXT,
  phash_center TEXT,
  dhash_center TEXT,
  low_detail INTEGER NOT NULL DEFAULT 0,
  thumb TEXT,
  fetched_at TEXT NOT NULL,
  UNIQUE(mint, source)
);
CREATE INDEX IF NOT EXISTS artworks_exact ON artworks(exact_sha);

CREATE TABLE IF NOT EXISTS pairs (
  pair_address TEXT PRIMARY KEY,
  mint TEXT NOT NULL,
  quote_mint TEXT,
  quote_symbol TEXT,
  dex_id TEXT,
  url TEXT,
  price_usd REAL,
  liquidity_usd REAL,
  fdv REAL,
  pair_created_at TEXT,
  refreshed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS pairs_mint ON pairs(mint);

CREATE TABLE IF NOT EXISTS token_post_links (
  mint TEXT NOT NULL,
  post_id TEXT NOT NULL,
  url TEXT NOT NULL,
  PRIMARY KEY (mint, post_id)
);
CREATE INDEX IF NOT EXISTS token_post_links_post ON token_post_links(post_id);

CREATE TABLE IF NOT EXISTS cache (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS index_runs (
  id INTEGER PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  source TEXT NOT NULL,
  requested INTEGER NOT NULL,
  indexed INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0
);
`;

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

export class Store {
  readonly db: DatabaseSync;
  private artworkCache: { rows: ArtworkRow[]; version: number } | null = null;
  private version = 0;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
    // Additive migrations for databases created by earlier versions.
    const cols = (this.db.prepare('PRAGMA table_info(tokens)').all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes('social_links')) this.db.exec('ALTER TABLE tokens ADD COLUMN social_links TEXT');
    if (!cols.includes('description')) this.db.exec('ALTER TABLE tokens ADD COLUMN description TEXT');
    // Backfill the post-link table from links stored by older versions.
    const n = (this.db.prepare('SELECT COUNT(*) n FROM token_post_links').get() as { n: number }).n;
    if (!n) {
      const rows = this.db.prepare("SELECT mint, social_links FROM tokens WHERE social_links LIKE '%/status/%'").all() as { mint: string; social_links: string }[];
      for (const r of rows) this.writePostLinks(r.mint, JSON.parse(r.social_links) as string[]);
    }
  }

  private writePostLinks(mint: string, links: string[]) {
    const ins = this.db.prepare('INSERT OR IGNORE INTO token_post_links(mint, post_id, url) VALUES(?,?,?)');
    for (const l of links) {
      const id = postIdOfLink(l);
      if (id) ins.run(mint, id, l);
    }
  }

  /** Tokens whose own metadata or DEX Screener profile links this X post. */
  tokensLinkingPost(postId: string): { mint: string; url: string }[] {
    return this.db
      .prepare("SELECT l.mint, l.url FROM token_post_links l JOIN tokens t ON t.mint = l.mint WHERE l.post_id = ? AND t.index_status = 'ok' LIMIT 50")
      .all(postId) as { mint: string; url: string }[];
  }

  /** Record a token another source vouched for (e.g. the launch watcher) without overwriting richer index data. */
  noteLinkedToken(mint: string, t: { name: string | null; symbol: string | null; description: string | null; via: string }, links: string[]) {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO tokens(mint, program, name, symbol, decimals, metadata_uri, metadata_source, index_status, index_error, discovered_via, first_indexed_at, refreshed_at, description)
         VALUES(?, NULL, ?, ?, NULL, NULL, NULL, 'ok', NULL, ?, ?, ?, ?)
         ON CONFLICT(mint) DO UPDATE SET name=COALESCE(tokens.name, excluded.name), symbol=COALESCE(tokens.symbol, excluded.symbol),
           description=COALESCE(tokens.description, excluded.description)`,
      )
      .run(mint, t.name, t.symbol?.replace(/^\$+/, '') ?? null, t.via, now, now, t.description);
    const row = this.getToken(mint);
    const existing: string[] = row?.social_links ? (JSON.parse(row.social_links) as string[]) : [];
    this.setSocialLinks(mint, [...existing, ...links]);
    this.version++;
  }

  setDescription(mint: string, d: string | null) {
    if (d) this.db.prepare('UPDATE tokens SET description = ? WHERE mint = ?').run(d.slice(0, 500), mint);
  }

  setSocialLinks(mint: string, links: string[]) {
    const uniq = [...new Set(links.filter((l) => typeof l === 'string'))].slice(0, 20);
    this.db.prepare('UPDATE tokens SET social_links = ? WHERE mint = ?').run(JSON.stringify(uniq), mint);
    this.writePostLinks(mint, uniq);
  }

  close() {
    this.db.close();
  }

  /** Call after changing tokens/artworks with raw SQL so in-memory caches reload. */
  invalidate() {
    this.version++;
  }

  // ---- cache -------------------------------------------------------------
  cacheGet<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value, expires_at FROM cache WHERE key = ?').get(key) as
      | { value: string; expires_at: number }
      | undefined;
    if (!row || row.expires_at < Date.now()) return undefined;
    return JSON.parse(row.value) as T;
  }
  cacheSet(key: string, value: unknown, ttlMs: number) {
    this.db
      .prepare('INSERT INTO cache(key, value, expires_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at')
      .run(key, JSON.stringify(value), Date.now() + ttlMs);
  }
  cachePurge() {
    this.db.prepare('DELETE FROM cache WHERE expires_at < ?').run(Date.now());
  }

  // ---- tokens ------------------------------------------------------------
  upsertToken(t: Omit<TokenRow, 'first_indexed_at' | 'refreshed_at'>, now = new Date().toISOString()) {
    this.db
      .prepare(
        `INSERT INTO tokens(mint, program, name, symbol, decimals, metadata_uri, metadata_source, index_status, index_error, discovered_via, first_indexed_at, refreshed_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(mint) DO UPDATE SET program=excluded.program, name=COALESCE(excluded.name, tokens.name),
           symbol=COALESCE(excluded.symbol, tokens.symbol), decimals=excluded.decimals, metadata_uri=excluded.metadata_uri,
           metadata_source=excluded.metadata_source, index_status=excluded.index_status, index_error=excluded.index_error,
           discovered_via=COALESCE(tokens.discovered_via, excluded.discovered_via), refreshed_at=excluded.refreshed_at`,
      )
      .run(t.mint, t.program, t.name, t.symbol, t.decimals, t.metadata_uri, t.metadata_source, t.index_status, t.index_error, t.discovered_via, now, now);
    this.version++;
  }
  getToken(mint: string): TokenRow | undefined {
    return this.db.prepare('SELECT * FROM tokens WHERE mint = ?').get(mint) as TokenRow | undefined;
  }
  tokensBySymbol(symbol: string): TokenRow[] {
    return this.db
      .prepare("SELECT * FROM tokens WHERE symbol = ? COLLATE NOCASE AND index_status = 'ok' LIMIT 50")
      .all(symbol) as unknown as TokenRow[];
  }

  // ---- artworks ----------------------------------------------------------
  upsertArtwork(a: Omit<ArtworkRow, 'id'>) {
    this.db
      .prepare(
        `INSERT INTO artworks(mint, source, url, status, error, width, height, exact_sha, phash_full, dhash_full, phash_center, dhash_center, low_detail, thumb, fetched_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(mint, source) DO UPDATE SET url=excluded.url, status=excluded.status, error=excluded.error, width=excluded.width,
           height=excluded.height, exact_sha=excluded.exact_sha, phash_full=excluded.phash_full, dhash_full=excluded.dhash_full,
           phash_center=excluded.phash_center, dhash_center=excluded.dhash_center, low_detail=excluded.low_detail,
           thumb=excluded.thumb, fetched_at=excluded.fetched_at`,
      )
      .run(a.mint, a.source, a.url, a.status, a.error, a.width, a.height, a.exact_sha, a.phash_full, a.dhash_full, a.phash_center, a.dhash_center, a.low_detail, a.thumb, a.fetched_at);
    this.version++;
  }
  /** All hashed artworks, cached in memory until the index changes. */
  hashedArtworks(): ArtworkRow[] {
    if (this.artworkCache?.version === this.version) return this.artworkCache.rows;
    const rows = this.db
      .prepare("SELECT a.* FROM artworks a JOIN tokens t ON t.mint = a.mint WHERE a.status IN ('hashed','low_detail') AND t.index_status = 'ok'")
      .all() as unknown as ArtworkRow[];
    this.artworkCache = { rows, version: this.version };
    return rows;
  }
  artworksFor(mint: string): ArtworkRow[] {
    return this.db.prepare('SELECT * FROM artworks WHERE mint = ?').all(mint) as unknown as ArtworkRow[];
  }

  // ---- pairs -------------------------------------------------------------
  upsertPair(p: PairRow) {
    this.db
      .prepare(
        `INSERT INTO pairs(pair_address, mint, quote_mint, quote_symbol, dex_id, url, price_usd, liquidity_usd, fdv, pair_created_at, refreshed_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(pair_address) DO UPDATE SET mint=excluded.mint, quote_mint=excluded.quote_mint, quote_symbol=excluded.quote_symbol,
           dex_id=excluded.dex_id, url=excluded.url, price_usd=excluded.price_usd, liquidity_usd=excluded.liquidity_usd,
           fdv=excluded.fdv, pair_created_at=excluded.pair_created_at, refreshed_at=excluded.refreshed_at`,
      )
      .run(p.pair_address, p.mint, p.quote_mint, p.quote_symbol, p.dex_id, p.url, p.price_usd, p.liquidity_usd, p.fdv, p.pair_created_at, p.refreshed_at);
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

  coverage(): Coverage {
    const one = <T>(sql: string) => this.db.prepare(sql).get() as T;
    const tokens = one<{ n: number }>("SELECT COUNT(*) n FROM tokens WHERE index_status='ok'").n;
    const withArt = one<{ n: number }>(
      "SELECT COUNT(DISTINCT a.mint) n FROM artworks a JOIN tokens t ON t.mint=a.mint WHERE t.index_status='ok' AND a.status IN ('hashed','low_detail')",
    ).n;
    const arts = this.db
      .prepare(
        "SELECT a.source, COUNT(*) n FROM artworks a JOIN tokens t ON t.mint=a.mint WHERE t.index_status='ok' AND a.status IN ('hashed','low_detail') GROUP BY a.source",
      )
      .all() as { source: string; n: number }[];
    const span = one<{ lo: string | null; hi: string | null }>(
      "SELECT MIN(refreshed_at) lo, MAX(refreshed_at) hi FROM tokens WHERE index_status='ok'",
    );
    const run = one<{ t: string | null }>('SELECT MAX(finished_at) t FROM index_runs');
    return {
      tokens,
      tokensWithArtwork: withArt,
      artworks: arts.reduce((s, r) => s + r.n, 0),
      artworkSources: Object.fromEntries(arts.map((r) => [r.source, r.n])),
      oldestRefresh: span.lo,
      newestRefresh: span.hi,
      lastIndexRun: run.t,
    };
  }
}

/** X status ID linked by a URL (x.com / twitter.com, any handle), or null. */
export function postIdOfLink(url: string): string | null {
  const m = url.match(/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:[A-Za-z0-9_]{1,15}|i)\/(?:web\/)?status\/(\d{5,25})/);
  return m ? m[1]! : null;
}
