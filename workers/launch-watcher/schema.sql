-- Argus launch watcher: one row per new Solana token seen on the Mobula stream.
CREATE TABLE IF NOT EXISTS launches (
  mint TEXT PRIMARY KEY,
  name TEXT,
  symbol TEXT,
  logo TEXT,
  description TEXT,
  source TEXT,          -- launchpad, e.g. pumpfun, meteora-dbc
  deployer TEXT,
  created_at INTEGER,   -- ms since epoch
  metadata_uri TEXT,
  twitter TEXT,
  website TEXT,
  telegram TEXT,
  post_id TEXT,         -- X status ID the token links to, if any
  recorded_at INTEGER NOT NULL
);
-- Partial index: only rows that link a post cost an extra index write.
CREATE INDEX IF NOT EXISTS launches_post ON launches(post_id) WHERE post_id IS NOT NULL;
