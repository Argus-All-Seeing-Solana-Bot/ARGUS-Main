CREATE TABLE IF NOT EXISTS index_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  artwork_revision INTEGER NOT NULL DEFAULT 0,
  lookup_revision INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO index_state(id) VALUES(1);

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
  refreshed_at TEXT NOT NULL,
  social_links TEXT,
  description TEXT,
  launch_created_at INTEGER,
  launch_logo TEXT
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

CREATE TABLE IF NOT EXISTS token_profile_links (
  mint TEXT NOT NULL REFERENCES tokens(mint) ON DELETE CASCADE,
  handle TEXT NOT NULL,
  PRIMARY KEY (mint, handle)
);
CREATE INDEX IF NOT EXISTS token_profile_links_handle ON token_profile_links(handle, mint);

CREATE TABLE IF NOT EXISTS token_social_sources (
  mint TEXT NOT NULL REFERENCES tokens(mint) ON DELETE CASCADE,
  source TEXT NOT NULL,
  links TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  PRIMARY KEY (mint, source)
);

CREATE TABLE IF NOT EXISTS cache (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cache_expiration ON cache(expires_at);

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

CREATE TRIGGER IF NOT EXISTS artwork_added AFTER INSERT ON artworks
WHEN NEW.status IN ('hashed', 'low_detail') BEGIN
  UPDATE index_state SET artwork_revision = artwork_revision + 1 WHERE id = 1;
END;
CREATE TRIGGER IF NOT EXISTS artwork_removed AFTER DELETE ON artworks
WHEN OLD.status IN ('hashed', 'low_detail') BEGIN
  UPDATE index_state SET artwork_revision = artwork_revision + 1 WHERE id = 1;
END;
CREATE TRIGGER IF NOT EXISTS artwork_changed AFTER UPDATE OF mint, source, status, exact_sha,
    phash_full, dhash_full, phash_center, dhash_center, low_detail, thumb ON artworks
WHEN (OLD.status IN ('hashed', 'low_detail') OR NEW.status IN ('hashed', 'low_detail'))
  AND (OLD.mint IS NOT NEW.mint OR OLD.source IS NOT NEW.source OR OLD.status IS NOT NEW.status
    OR OLD.exact_sha IS NOT NEW.exact_sha OR OLD.phash_full IS NOT NEW.phash_full
    OR OLD.dhash_full IS NOT NEW.dhash_full OR OLD.phash_center IS NOT NEW.phash_center
    OR OLD.dhash_center IS NOT NEW.dhash_center OR OLD.low_detail IS NOT NEW.low_detail
    OR OLD.thumb IS NOT NEW.thumb) BEGIN
  UPDATE index_state SET artwork_revision = artwork_revision + 1 WHERE id = 1;
END;
CREATE TRIGGER IF NOT EXISTS index_membership_changed AFTER UPDATE OF index_status ON tokens
WHEN (OLD.index_status = 'ok') <> (NEW.index_status = 'ok') BEGIN
  UPDATE index_state SET artwork_revision = artwork_revision + 1, lookup_revision = lookup_revision + 1 WHERE id = 1;
END;
CREATE TRIGGER IF NOT EXISTS index_token_added AFTER INSERT ON tokens
WHEN NEW.index_status = 'ok' BEGIN
  UPDATE index_state SET lookup_revision = lookup_revision + 1 WHERE id = 1;
END;
CREATE TRIGGER IF NOT EXISTS index_token_removed AFTER DELETE ON tokens
WHEN OLD.index_status = 'ok' BEGIN
  UPDATE index_state SET lookup_revision = lookup_revision + 1 WHERE id = 1;
END;
CREATE TRIGGER IF NOT EXISTS index_token_details_changed AFTER UPDATE OF name, symbol, program, decimals, metadata_uri,
    metadata_source, social_links, description, launch_created_at, launch_logo ON tokens
WHEN OLD.name IS NOT NEW.name OR OLD.symbol IS NOT NEW.symbol OR OLD.program IS NOT NEW.program
  OR OLD.decimals IS NOT NEW.decimals OR OLD.metadata_uri IS NOT NEW.metadata_uri
  OR OLD.metadata_source IS NOT NEW.metadata_source OR OLD.social_links IS NOT NEW.social_links
  OR OLD.description IS NOT NEW.description OR OLD.launch_created_at IS NOT NEW.launch_created_at
  OR OLD.launch_logo IS NOT NEW.launch_logo BEGIN
  UPDATE index_state SET lookup_revision = lookup_revision + 1 WHERE id = 1;
END;
CREATE TRIGGER IF NOT EXISTS index_link_added AFTER INSERT ON token_post_links BEGIN
  UPDATE index_state SET lookup_revision = lookup_revision + 1 WHERE id = 1;
END;
CREATE TRIGGER IF NOT EXISTS index_link_removed AFTER DELETE ON token_post_links BEGIN
  UPDATE index_state SET lookup_revision = lookup_revision + 1 WHERE id = 1;
END;
CREATE TRIGGER IF NOT EXISTS index_link_changed AFTER UPDATE ON token_post_links
WHEN OLD.url IS NOT NEW.url BEGIN
  UPDATE index_state SET lookup_revision = lookup_revision + 1 WHERE id = 1;
END;

ALTER TABLE token_social_sources ADD COLUMN post_links TEXT NOT NULL DEFAULT '[]';
ALTER TABLE token_social_sources ADD COLUMN profile_handles TEXT NOT NULL DEFAULT '[]';
