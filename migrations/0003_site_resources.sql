ALTER TABLE sites ADD COLUMN sfu_app_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE sites ADD COLUMN installed_version TEXT;
ALTER TABLE sites ADD COLUMN last_seen_at INTEGER;
ALTER TABLE sites ADD COLUMN requested_version TEXT;
ALTER TABLE sites ADD COLUMN update_error TEXT;

CREATE TABLE site_sfu_apps (
  app_id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE
);
CREATE INDEX site_sfu_apps_site ON site_sfu_apps(site_id);

UPDATE sites SET sfu_app_ids = json_array(app_id);
INSERT INTO site_sfu_apps(app_id, site_id) SELECT app_id, id FROM sites;

CREATE TRIGGER site_sfu_insert AFTER INSERT ON sites BEGIN
  INSERT INTO site_sfu_apps(app_id, site_id)
    SELECT value, NEW.id FROM json_each(CASE WHEN NEW.sfu_app_ids = '[]' AND NEW.app_id NOT LIKE 'pending-%'
      THEN json_array(NEW.app_id) ELSE NEW.sfu_app_ids END);
END;
CREATE TRIGGER site_sfu_update AFTER UPDATE OF sfu_app_ids, app_id ON sites
WHEN NEW.sfu_app_ids <> OLD.sfu_app_ids OR NEW.app_id <> OLD.app_id BEGIN
  DELETE FROM site_sfu_apps WHERE site_id = NEW.id;
  INSERT INTO site_sfu_apps(app_id, site_id)
    SELECT value, NEW.id FROM json_each(CASE WHEN NEW.sfu_app_ids = '[]' AND NEW.app_id NOT LIKE 'pending-%'
      THEN json_array(NEW.app_id) ELSE NEW.sfu_app_ids END);
END;

CREATE TABLE website_release (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version TEXT NOT NULL,
  install_url TEXT NOT NULL
);
