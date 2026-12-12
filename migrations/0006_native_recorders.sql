CREATE TABLE native_recorders (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  enrollment_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  platform TEXT,
  version TEXT,
  last_seen INTEGER,
  busy INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX native_recorders_site ON native_recorders(site_id, created_at, id);
