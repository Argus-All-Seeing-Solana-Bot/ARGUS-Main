CREATE TABLE kols (
  wallet TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  x_handle TEXT,
  avatar_url TEXT,
  source TEXT NOT NULL,
  updated_at TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE kol_roster_capacity (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  wallet_count INTEGER NOT NULL CONSTRAINT kol_wallet_count_limit CHECK (wallet_count BETWEEN 0 AND 2000)
);
