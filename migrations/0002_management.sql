ALTER TABLE sites ADD COLUMN registered_on TEXT;
ALTER TABLE sites ADD COLUMN expires_on TEXT;
ALTER TABLE sites ADD COLUMN config_backup_day TEXT;
ALTER TABLE sites ADD COLUMN backup_requested_at INTEGER;
ALTER TABLE sites ADD COLUMN vps_backup_at INTEGER;

CREATE TABLE admin_users (
  username TEXT PRIMARY KEY,
  password TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','operator')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  must_change INTEGER NOT NULL DEFAULT 0,
  auth_revision INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_login INTEGER
);

CREATE TABLE admin_sessions (
  hash TEXT PRIMARY KEY,
  username TEXT NOT NULL REFERENCES admin_users(username) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX admin_sessions_user ON admin_sessions(username);
CREATE INDEX admin_sessions_expires ON admin_sessions(expires_at);

CREATE TABLE login_windows (
  subject TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE backup_uploads (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL,
  upload_id TEXT NOT NULL,
  completed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX backup_uploads_site ON backup_uploads(site_id);
