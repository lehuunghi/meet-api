CREATE TABLE IF NOT EXISTS recorder_nodes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  origin TEXT NOT NULL UNIQUE,
  credential TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_recorders (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  recorder_id TEXT NOT NULL REFERENCES recorder_nodes(id) ON DELETE RESTRICT,
  priority INTEGER NOT NULL,
  PRIMARY KEY (site_id, recorder_id)
);
CREATE INDEX IF NOT EXISTS site_recorders_node ON site_recorders(recorder_id);

CREATE TABLE IF NOT EXISTS site_deletions (
  site_id TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE
);
