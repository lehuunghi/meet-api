CREATE TABLE sfu_registry (
  app_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parked_secret TEXT,
  weight INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  monthly_gb INTEGER NOT NULL DEFAULT 1000,
  room_limit INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE resource_checks (
  kind TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  checked_at INTEGER NOT NULL,
  state TEXT NOT NULL,
  failures INTEGER NOT NULL,
  active INTEGER,
  capacity INTEGER,
  PRIMARY KEY (kind, resource_id)
);

CREATE TABLE sfu_site_metrics (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL,
  month TEXT NOT NULL,
  used_bytes INTEGER NOT NULL,
  active_rooms INTEGER NOT NULL,
  reported_at INTEGER NOT NULL,
  PRIMARY KEY (site_id, app_id)
);

ALTER TABLE recorder_nodes ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;

CREATE TABLE backup_schedules (
  site_id TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  time_local TEXT NOT NULL,
  weekday INTEGER,
  config_enabled INTEGER NOT NULL,
  vps_enabled INTEGER NOT NULL,
  last_slot TEXT
);
