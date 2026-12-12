import { error, json, jsonBody, limitedBody } from "./http.mjs";
import { installationSecret, seal, unseal } from "./security.mjs";
import { localDate } from "./dates.mjs";
import { assignedRecorders, resolveRecording } from "./recorders.mjs";

const partSize = 8 * 1024 * 1024;
const maxParts = 10000;
const now = () => Math.floor(Date.now() / 1000);
const id = () => crypto.randomUUID().replaceAll("-", "");
const keyFor = (site, kind, name) => `sites/${site.id}/${kind}/${name}`;
const validName = /^[0-9]{14}-[0-9a-f]{32}\.(?:json|tar\.gz\.age)$/;
const backupName = suffix => new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14) + "-" + id() + suffix;

export function backupStores(env) {
  return [ { id: "primary", bucket: env.BACKUPS, name: env.BACKUP_BUCKET_NAME },
    { id: "secondary", bucket: env.BACKUPS_SECONDARY, name: env.BACKUP_SECONDARY_BUCKET_NAME },
  ].filter(store => store.bucket);
}

export function isBackupBucket(env, name) {
  return name === env.BACKUP_BUCKET_NAME || name === env.BACKUP_SECONDARY_BUCKET_NAME;
}

export async function backupSchedule(env, site) {
  return (await env.DB.prepare(`SELECT time_local AS time, weekday, config_enabled AS config, vps_enabled AS vps, last_slot AS lastSlot
    FROM backup_schedules WHERE site_id = ?`).bind(site.id).first()) ?? null;
}

export async function manageBackupSchedule(request, env, site) {
  if (request.method === "GET") return json({ schedule: await backupSchedule(env, site),
    stores: backupStores(env).map(({ id, name }) => ({ id, name: name ?? null })) });
  if (request.method !== "PUT") return error(405, "Thao tác không hợp lệ.");
  const { time, weekday, config, vps } = await jsonBody(request, 1024);
  if (typeof time !== "string" || !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(time) ||
      (weekday !== null && (!Number.isInteger(weekday) || weekday < 0 || weekday > 6)) ||
      typeof config !== "boolean" || typeof vps !== "boolean") return error(400, "Lịch sao lưu chưa hợp lệ.");
  await env.DB.prepare(`INSERT INTO backup_schedules (site_id, time_local, weekday, config_enabled, vps_enabled)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(site_id) DO UPDATE SET time_local = excluded.time_local, weekday = excluded.weekday,
    config_enabled = excluded.config_enabled, vps_enabled = excluded.vps_enabled`).bind(site.id, time, weekday, Number(config), Number(vps)).run();
  return json({ schedule: await backupSchedule(env, site) });
}

export async function scheduledSiteBackups(env, date = new Date()) {
  if (!env.BACKUPS) return;
  const local = new Date(date.getTime() + 7 * 3600000);
  const time = local.toISOString().slice(11, 16);
  const day = local.toISOString().slice(0, 10);
  const weekday = local.getUTCDay();
  const { results } = await env.DB.prepare(`SELECT s.*, b.config_enabled, b.vps_enabled FROM backup_schedules b
    JOIN sites s ON s.id = b.site_id WHERE b.time_local <= ? AND (b.weekday IS NULL OR b.weekday = ?)
    AND (b.last_slot IS NULL OR b.last_slot <> ?) AND (b.config_enabled OR b.vps_enabled)
    AND NOT EXISTS (SELECT 1 FROM site_deletions WHERE site_id = s.id) ORDER BY b.last_slot, s.id LIMIT 8`)
    .bind(time, weekday, day).all();
  for (const site of results) {
    try {
      if (site.config_enabled) {
        const result = await saveConfigBackup(env, site);
        if (!result || (env.BACKUPS_SECONDARY && !result.mirrored)) continue;
      }
      await env.DB.batch([
        env.DB.prepare("UPDATE backup_schedules SET last_slot = ? WHERE site_id = ?").bind(day, site.id),
        ...(site.vps_enabled ? [env.DB.prepare(`UPDATE sites SET backup_requested_at = MAX(COALESCE(backup_requested_at, 0), ?)
          WHERE id = ? AND credential_hash IS NOT NULL`).bind(now(), site.id)] : []),
      ]);
    } catch { console.error("Could not run scheduled Meet backup"); }
  }
}

function readStore(request, env) {
  const selected = new URL(request.url).searchParams.get("store") ?? "primary";
  return backupStores(env).find(store => store.id === selected)?.bucket;
}

function uploadDestinations(env, row) {
  // Existing uploads keep the raw ID, even after the second bucket is activated.
  const [primary, secondary] = row.upload_id.startsWith("[") ? JSON.parse(row.upload_id) : [row.upload_id];
  if (secondary && !env.BACKUPS_SECONDARY) return null;
  return [ [env.BACKUPS, primary], ...(secondary ? [[env.BACKUPS_SECONDARY, secondary]] : []) ];
}

async function abortUpload(env, row) {
  const destinations = uploadDestinations(env, row);
  if (!destinations) throw new Error("Backup mirror binding is unavailable");
  for (const [bucket, uploadId] of destinations) {
    if (!await bucket.head(row.object_key)) await bucket.resumeMultipartUpload(row.object_key, uploadId).abort();
  }
}

export async function siteSnapshot(site, env) {
  const key = await installationSecret(env, "SITE_CONFIG_KEY");
  const config = await unseal(site.sealed_config, site.id, key);
  delete config.setup;
  config.recording = await resolveRecording(env, site, config.recording, await assignedRecorders(env, site), false);
  const saved = { ...site, sealed_config: await seal(config, site.id, key) };
  return { version: 1, domain: site.domain, snapshot: await seal(saved, "backup:" + site.domain, key) };
}

export async function restoreStoredConfig(request, env, site, name) {
  if (!env.BACKUPS) return error(503, "Worker chưa được kết nối kho R2 sao lưu.");
  if (!validName.test(name) || !name.endsWith(".json")) return error(404, "Không tìm thấy bản sao cấu hình.");
  const { confirmDomain } = await jsonBody(request, 512);
  if (confirmDomain !== site.domain) return error(400, "Xác nhận đúng tên miền cần phục hồi.");
  if (site.enabled && site.credential_hash) return error(409, "Kết thúc Live và tạm dừng website trước khi phục hồi.");
  const bucket = readStore(request, env);
  if (!bucket) return error(404, "Kho sao lưu chưa được kết nối.");
  const object = await bucket.get(keyFor(site, "config", name));
  if (!object || object.size > 131072) return error(404, "Không tìm thấy bản sao cấu hình.");
  const key = await installationSecret(env, "SITE_CONFIG_KEY");
  let restored;
  let config;
  try {
    const backup = await object.json();
    restored = await unseal(backup.snapshot, "backup:" + backup.domain, key);
    if (backup.version !== 1 || restored.id !== site.id || restored.domain !== backup.domain) {
      return error(400, "Bản sao không thuộc website này.");
    }
    config = await unseal(restored.sealed_config, restored.id, key);
  } catch {
    return error(400, "Không xác minh được bản sao cấu hình.");
  }
  if (config.recording?.storage && isBackupBucket(env, config.recording.storage.bucket)) {
    return error(409, "Kho R2 sao lưu được dành riêng.");
  }
  if (config.recording?.mode === "cloudflare" && site.domain !== restored.domain && !(await assignedRecorders(env, site)).length) {
    return error(409, "Cấp máy ghi từ Cài đặt trước khi phục hồi cấu hình sang tên miền khác.");
  }
  delete config.setup;
  try {
    const update = await env.DB.prepare(`UPDATE sites SET app_id = ?, sfu_app_ids = ?, r2_namespace = ?,
      sealed_config = ?, revision = revision + 1 WHERE id = ? AND revision = ?
      AND (enabled = 0 OR credential_hash IS NULL)`)
      .bind(restored.app_id, restored.sfu_app_ids ?? JSON.stringify(config.sfus?.map(provider => provider.appId) ?? []),
        restored.r2_namespace, await seal(config, site.id, key), site.id, site.revision).run();
    if (!update.meta.changes) return error(409, "Website vừa thay đổi. Hãy thử lại.");
  } catch (cause) {
    if (String(cause).includes("UNIQUE constraint")) return error(409, "SFU hoặc R2 của bản sao đang thuộc website khác.");
    throw cause;
  }
  return json({ restored: true });
}

async function saveConfigBackup(env, site) {
  const name = backupName(".json");
  const key = keyFor(site, "config", name);
  if (await deletingSite(env, site)) return null;
  const stores = backupStores(env);
  const contents = JSON.stringify(await siteSnapshot(site, env));
  const options = { httpMetadata: { contentType: "application/json" }, customMetadata: { domain: site.domain } };
  await env.BACKUPS.put(key, contents, options);
  // A failed mirror leaves the primary copy intact and the schedule due for retry.
  let mirrored = false;
  if (env.BACKUPS_SECONDARY) {
    try {
      await env.BACKUPS_SECONDARY.put(key, contents, options);
      mirrored = true;
    } catch { console.error("Could not mirror Meet configuration backup"); }
  }
  const result = await env.DB.prepare(`UPDATE sites SET config_backup_day = ? WHERE id = ?
    AND NOT EXISTS (SELECT 1 FROM site_deletions WHERE site_id = ?)`).bind(
      !env.BACKUPS_SECONDARY || mirrored ? localDate() : null, site.id, site.id).run();
  if (!result.meta.changes) {
    await Promise.all(stores.map(({ bucket }) => bucket.delete(key)));
    return null;
  }
  return { name, mirrored };
}

export function deletingSite(env, site) {
  return env.DB.prepare("SELECT 1 FROM site_deletions WHERE site_id = ?").bind(site.id).first();
}

export async function deleteSite(request, env, site) {
  const { confirmDomain } = await jsonBody(request, 512);
  if (confirmDomain !== site.domain) return error(400, "Nhập đúng tên miền để xác nhận xóa.");
  if (site.enabled || site.credential_hash) return error(409, "Tạm dừng website và thu hồi kết nối VPS trước khi xóa.");
  const config = await unseal(site.sealed_config, site.id, await installationSecret(env, "SITE_CONFIG_KEY"));
  if (config.recording?.storage) return error(409, "Xử lý dữ liệu kho video riêng và bỏ thiết lập kho đó trước khi xóa.");
  if (!env.BACKUPS) return error(503, "Chưa kết nối được kho R2 sao lưu.");
  const locked = await env.DB.prepare(`INSERT OR IGNORE INTO site_deletions(site_id)
    SELECT id FROM sites WHERE id = ? AND revision = ? AND enabled = 0 AND credential_hash IS NULL`)
    .bind(site.id, site.revision).run();
  if (!locked.meta.changes && !(await deletingSite(env, site))) return error(409, "Website vừa thay đổi. Hãy thử lại.");
  const { results } = await env.DB.prepare("SELECT * FROM backup_uploads WHERE site_id = ? AND completed_at IS NULL")
    .bind(site.id).all();
  for (const upload of results) {
    await abortUpload(env, upload);
    await env.DB.prepare("DELETE FROM backup_uploads WHERE id = ?").bind(upload.id).run();
  }
  let remaining = false;
  for (const { bucket } of backupStores(env)) {
    const { objects, truncated } = await bucket.list({ prefix: `sites/${site.id}/`, limit: 1000 });
    if (objects.length) await bucket.delete(objects.map(object => object.key));
    remaining ||= truncated;
  }
  if (remaining) return error(409, "Đã xóa một phần bản sao. Bấm Xóa website lần nữa để tiếp tục.");
  await env.DB.prepare("DELETE FROM sites WHERE id = ? AND enabled = 0 AND credential_hash IS NULL").bind(site.id).run();
  return json({ deleted: true });
}

export async function adminBackups(request, env, site, tail) {
  if (!env.BACKUPS) return error(503, "Worker chưa được kết nối kho R2 sao lưu.");
  const bucket = readStore(request, env);
  if (!bucket) return error(404, "Kho sao lưu chưa được kết nối.");
  if (tail.length === 0 && request.method === "GET") {
    const cursor = new URL(request.url).searchParams.get("cursor");
    const listed = await bucket.list({ prefix: `sites/${site.id}/`, limit: 100, ...(cursor ? { cursor } : {}) });
    const items = listed.objects.map(object => {
      const [, , kind, name] = object.key.split("/");
      return { kind, name, size: object.size, uploaded: object.uploaded.toISOString() };
    });
    return json({ items, cursor: listed.truncated ? listed.cursor : null,
      stores: backupStores(env).map(({ id, name }) => ({ id, name: name ?? null })) });
  }
  if (tail.length === 0 && request.method === "POST") {
    const { kind } = await jsonBody(request, 512);
    if (kind === "config") {
      const result = await saveConfigBackup(env, site);
      return result ? json({ ...result, mirrorEnabled: !!env.BACKUPS_SECONDARY }, 201) : error(409, "Website đang được xóa.");
    }
    if (kind === "vps" && site.credential_hash) {
      await env.DB.prepare("UPDATE sites SET backup_requested_at = ? WHERE id = ?").bind(now(), site.id).run();
      return json({ queued: true }, 202);
    }
    return error(400, "Chọn bản sao cấu hình hoặc kết nối VPS trước.");
  }
  const [kind, name] = tail;
  if (tail.length !== 2 || !["GET", "DELETE"].includes(request.method) || !["config", "vps"].includes(kind) || !validName.test(name) ||
      (kind === "config") !== name.endsWith(".json")) {
    return error(404, "Không tìm thấy bản sao lưu.");
  }
  if (request.method === "DELETE") {
    const { confirmName } = await jsonBody(request, 512);
    if (confirmName !== name) return error(400, "Xác nhận đúng bản cần xóa.");
    const key = keyFor(site, kind, name);
    if (kind === "vps" && await env.DB.prepare("SELECT 1 FROM backup_uploads WHERE object_key = ? AND completed_at IS NULL").bind(key).first()) {
      return error(409, "Bản sao đang được tải lên. Hãy thử lại sau.");
    }
    await bucket.delete(key);
    return json({ deleted: true });
  }
  const object = await bucket.get(keyFor(site, kind, name));
  if (!object) return error(404, "Không tìm thấy bản sao lưu.");
  return new Response(object.body, { headers: {
    "Content-Type": kind === "config" ? "application/json" : "application/octet-stream",
    "Content-Disposition": `attachment; filename="${name}"`,
    "Content-Length": String(object.size),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  } });
}

export async function uploadBackup(request, env, site, tail) {
  if (!env.BACKUPS) return error(503, "Worker chưa được kết nối kho R2 sao lưu.");
  if (tail.length === 0 && request.method === "POST") {
    const uploadKey = id();
    const name = backupName(".tar.gz.age");
    const objectKey = keyFor(site, "vps", name);
    const options = { httpMetadata: { contentType: "application/octet-stream" }, customMetadata: { domain: site.domain } };
    const uploads = [];
    try {
      for (const { bucket } of backupStores(env)) uploads.push(await bucket.createMultipartUpload(objectKey, options));
      const ids = uploads.map(upload => upload.uploadId);
      const result = await env.DB.prepare(`INSERT INTO backup_uploads (id, site_id, object_key, upload_id, created_at)
        SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM backup_uploads WHERE site_id = ? AND completed_at IS NULL) < 3`)
        .bind(uploadKey, site.id, objectKey, ids.length === 1 ? ids[0] : JSON.stringify(ids), now(), site.id).run();
      if (!result.meta.changes) {
        await Promise.allSettled(uploads.map(upload => upload.abort()));
        return error(429, "Có quá nhiều bản sao đang tải lên.");
      }
    } catch (cause) {
      await Promise.allSettled(uploads.map(upload => upload.abort()));
      throw cause;
    }
    return json({ id: uploadKey, partSize, maxParts }, 201);
  }
  const [uploadKey, item, part] = tail;
  if (!/^[a-f0-9]{32}$/.test(uploadKey ?? "")) return error(404, "Không tìm thấy lượt tải.");
  const upload = await env.DB.prepare("SELECT * FROM backup_uploads WHERE id = ? AND site_id = ?").bind(uploadKey, site.id).first();
  if (!upload) return error(404, "Không tìm thấy lượt tải.");
  const destinations = uploadDestinations(env, upload);
  if (!destinations) return error(503, "Kho sao lưu thứ hai tạm thời chưa được kết nối.");
  if (request.method === "PUT" && item === "parts" && tail.length === 3 && /^[1-9][0-9]{0,4}$/.test(part) && Number(part) <= maxParts) {
    const bytes = await limitedBody(request, partSize);
    if (!bytes.length) return error(400, "Phần tải trống.");
    const parts = await Promise.all(destinations.map(([bucket, uploadId]) =>
      bucket.resumeMultipartUpload(upload.object_key, uploadId).uploadPart(Number(part), bytes)));
    return json({ partNumber: Number(part), etag: parts.length === 1 ? parts[0].etag : JSON.stringify(parts.map(entry => entry.etag)) });
  }
  if (request.method === "POST" && item === "complete" && tail.length === 2) {
    const { parts } = await jsonBody(request, 2 * 1024 * 1024);
    if (!Array.isArray(parts) || !parts.length || parts.length > maxParts || !parts.every((entry, index) =>
      entry?.partNumber === index + 1 && validETags(entry.etag, destinations.length))) {
      return error(400, "Danh sách phần tải chưa hợp lệ.");
    }
    // Completing an upload can succeed before the response reaches the VPS.
    const copies = await Promise.all(destinations.map(async ([bucket, uploadId], index) => {
      const existing = await bucket.head(upload.object_key);
      if (existing) return existing;
      const bucketParts = parts.map(({ partNumber, etag }) => ({
        partNumber, etag: destinations.length === 1 ? etag : JSON.parse(etag)[index],
      }));
      return bucket.resumeMultipartUpload(upload.object_key, uploadId).complete(bucketParts);
    }));
    const completed = copies[0];
    const timestamp = Math.floor(completed.uploaded.getTime() / 1000);
    await env.DB.batch([
      env.DB.prepare("UPDATE sites SET vps_backup_at = MAX(COALESCE(vps_backup_at, 0), ?) WHERE id = ?").bind(timestamp, site.id),
      env.DB.prepare("UPDATE backup_uploads SET completed_at = ? WHERE id = ? AND site_id = ?").bind(timestamp, uploadKey, site.id),
    ]);
    return json({ key: completed.key, size: completed.size });
  }
  if (request.method === "DELETE" && tail.length === 1) {
    await abortUpload(env, upload);
    await env.DB.prepare("DELETE FROM backup_uploads WHERE id = ? AND site_id = ?").bind(uploadKey, site.id).run();
    return json({});
  }
  return error(404, "Không tìm thấy chức năng sao lưu.");
}

function validETags(tag, count) {
  if (typeof tag !== "string" || !tag.length || tag.length > 160) return false;
  if (count === 1) return tag.length <= 128;
  try {
    const tags = JSON.parse(tag);
    return Array.isArray(tags) && tags.length === count && tags.every(value => typeof value === "string" && value.length > 0 && value.length <= 64);
  } catch { return false; }
}

export async function scheduledBackups(env) {
  if (!env.BACKUPS) return;
  const stale = await env.DB.prepare("SELECT * FROM backup_uploads WHERE created_at < ? LIMIT 4").bind(now() - 24 * 3600).all();
  for (const upload of stale.results) {
    try {
      if (!upload.completed_at) await abortUpload(env, upload);
    } catch { /* R2 lifecycle may already have removed the multipart upload. */ }
    await env.DB.prepare("DELETE FROM backup_uploads WHERE id = ?").bind(upload.id).run();
  }
  const due = await env.DB.prepare(`SELECT * FROM sites
    WHERE (config_backup_day IS NULL OR config_backup_day < ?)
      AND NOT EXISTS (SELECT 1 FROM backup_schedules WHERE site_id = sites.id)
      AND NOT EXISTS (SELECT 1 FROM site_deletions WHERE site_id = sites.id)
    ORDER BY config_backup_day, id LIMIT 16`).bind(localDate()).all();
  for (const site of due.results) {
    try {
      await saveConfigBackup(env, site);
    } catch {
      console.error("Could not save Meet configuration backup");
    }
  }
}
