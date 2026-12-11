CREATE TABLE sites (
  id TEXT PRIMARY KEY,
  domain TEXT NOT NULL UNIQUE,
  app_id TEXT NOT NULL UNIQUE,
  r2_namespace TEXT UNIQUE,
  sealed_config TEXT NOT NULL,
  credential_hash TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1
);
