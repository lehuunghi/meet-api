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

export async function siteSnapshot(site, env) {
  const key = await installationSecret(env, "SITE_CONFIG_KEY");
  const config = await unseal(site.sealed_config, site.id, key);
  delete config.setup;
  config.recording = await resolveRecording(env, site, config.recording, await assignedRecorders(env, site));
  const saved = { ...site, sealed_config: await seal(config, site.id, key) };
  return { version: 1, domain: site.domain, snapshot: await seal(saved, "backup:" + site.domain, key) };
}

export async function restoreStoredConfig(request, env, site, name) {
  if (!env.BACKUPS) return error(503, "Worker chưa được kết nối kho R2 sao lưu.");
  if (!validName.test(name) || !name.endsWith(".json")) return error(404, "Không tìm thấy bản sao cấu hình.");
  const { confirmDomain } = await jsonBody(request, 512);
  if (confirmDomain !== site.domain) return error(400, "Xác nhận đúng tên miền cần phục hồi.");
  if (site.enabled && site.credential_hash) return error(409, "Kết thúc Live và tạm dừng website trước khi phục hồi.");
  const object = await env.BACKUPS.get(keyFor(site, "config", name));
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
  if (config.recording?.storage && config.recording.storage.bucket === env.BACKUP_BUCKET_NAME) {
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
  await env.BACKUPS.put(key, JSON.stringify(await siteSnapshot(site, env)), {
    httpMetadata: { contentType: "application/json" }, customMetadata: { domain: site.domain },
  });
  const result = await env.DB.prepare(`UPDATE sites SET config_backup_day = ? WHERE id = ?
    AND NOT EXISTS (SELECT 1 FROM site_deletions WHERE site_id = ?)`).bind(localDate(), site.id, site.id).run();
  if (!result.meta.changes) {
    await env.BACKUPS.delete(key);
    return null;
  }
  return name;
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
    if (!await env.BACKUPS.head(upload.object_key)) {
      await env.BACKUPS.resumeMultipartUpload(upload.object_key, upload.upload_id).abort();
    }
    await env.DB.prepare("DELETE FROM backup_uploads WHERE id = ?").bind(upload.id).run();
  }
  const { objects, truncated } = await env.BACKUPS.list({ prefix: `sites/${site.id}/`, limit: 1000 });
  if (objects.length) await env.BACKUPS.delete(objects.map(object => object.key));
  if (truncated) return error(409, "Đã xóa một phần bản sao. Bấm Xóa website lần nữa để tiếp tục.");
  await env.DB.prepare("DELETE FROM sites WHERE id = ? AND enabled = 0 AND credential_hash IS NULL").bind(site.id).run();
  return json({ deleted: true });
}

export async function adminBackups(request, env, site, tail) {
  if (!env.BACKUPS) return error(503, "Worker chưa được kết nối kho R2 sao lưu.");
  if (tail.length === 0 && request.method === "GET") {
    const cursor = new URL(request.url).searchParams.get("cursor");
    const listed = await env.BACKUPS.list({ prefix: `sites/${site.id}/`, limit: 100, ...(cursor ? { cursor } : {}) });
    const items = listed.objects.map(object => {
      const [, , kind, name] = object.key.split("/");
      return { kind, name, size: object.size, uploaded: object.uploaded.toISOString() };
    });
    return json({ items, cursor: listed.truncated ? listed.cursor : null });
  }
  if (tail.length === 0 && request.method === "POST") {
    const { kind } = await jsonBody(request, 512);
    if (kind === "config") {
      const name = await saveConfigBackup(env, site);
      return name ? json({ name }, 201) : error(409, "Website đang được xóa.");
    }
    if (kind === "vps" && site.credential_hash) {
      await env.DB.prepare("UPDATE sites SET backup_requested_at = ? WHERE id = ?").bind(now(), site.id).run();
      return json({ queued: true }, 202);
    }
    return error(400, "Chọn bản sao cấu hình hoặc kết nối VPS trước.");
  }
  const [kind, name] = tail;
  if (tail.length !== 2 || request.method !== "GET" || !["config", "vps"].includes(kind) || !validName.test(name)) {
    return error(404, "Không tìm thấy bản sao lưu.");
  }
  const object = await env.BACKUPS.get(keyFor(site, kind, name));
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
    const upload = await env.BACKUPS.createMultipartUpload(objectKey, {
      httpMetadata: { contentType: "application/octet-stream" }, customMetadata: { domain: site.domain },
    });
    try {
      const result = await env.DB.prepare(`INSERT INTO backup_uploads (id, site_id, object_key, upload_id, created_at)
        SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM backup_uploads WHERE site_id = ? AND completed_at IS NULL) < 3`)
        .bind(uploadKey, site.id, objectKey, upload.uploadId, now(), site.id).run();
      if (!result.meta.changes) {
        await upload.abort();
        return error(429, "Có quá nhiều bản sao đang tải lên.");
      }
    } catch (cause) {
      await upload.abort();
      throw cause;
    }
    return json({ id: uploadKey, partSize, maxParts }, 201);
  }
  const [uploadKey, item, part] = tail;
  if (!/^[a-f0-9]{32}$/.test(uploadKey ?? "")) return error(404, "Không tìm thấy lượt tải.");
  const upload = await env.DB.prepare("SELECT * FROM backup_uploads WHERE id = ? AND site_id = ?").bind(uploadKey, site.id).first();
  if (!upload) return error(404, "Không tìm thấy lượt tải.");
  const multipart = env.BACKUPS.resumeMultipartUpload(upload.object_key, upload.upload_id);
  if (request.method === "PUT" && item === "parts" && tail.length === 3 && /^[1-9][0-9]{0,4}$/.test(part) && Number(part) <= maxParts) {
    const bytes = await limitedBody(request, partSize);
    if (!bytes.length) return error(400, "Phần tải trống.");
    return json(await multipart.uploadPart(Number(part), bytes));
  }
  if (request.method === "POST" && item === "complete" && tail.length === 2) {
    const { parts } = await jsonBody(request, 1024 * 1024);
    if (!Array.isArray(parts) || !parts.length || parts.length > maxParts || !parts.every((entry, index) =>
      entry?.partNumber === index + 1 && typeof entry.etag === "string" && entry.etag.length > 0 && entry.etag.length <= 128)) {
      return error(400, "Danh sách phần tải chưa hợp lệ.");
    }
    // Completing an upload can succeed before the response reaches the VPS.
    const completed = await env.BACKUPS.head(upload.object_key) ??
      await multipart.complete(parts.map(({ partNumber, etag }) => ({ partNumber, etag })));
    const timestamp = Math.floor(completed.uploaded.getTime() / 1000);
    await env.DB.batch([
      env.DB.prepare("UPDATE sites SET vps_backup_at = MAX(COALESCE(vps_backup_at, 0), ?) WHERE id = ?").bind(timestamp, site.id),
      env.DB.prepare("UPDATE backup_uploads SET completed_at = ? WHERE id = ? AND site_id = ?").bind(timestamp, uploadKey, site.id),
    ]);
    return json({ key: completed.key, size: completed.size });
  }
  if (request.method === "DELETE" && tail.length === 1) {
    if (!await env.BACKUPS.head(upload.object_key)) await multipart.abort();
    await env.DB.prepare("DELETE FROM backup_uploads WHERE id = ? AND site_id = ?").bind(uploadKey, site.id).run();
    return json({});
  }
  return error(404, "Không tìm thấy chức năng sao lưu.");
}

export async function scheduledBackups(env) {
  if (!env.BACKUPS) return;
  const stale = await env.DB.prepare("SELECT * FROM backup_uploads WHERE created_at < ? LIMIT 4").bind(now() - 24 * 3600).all();
  for (const upload of stale.results) {
    try {
      if (!upload.completed_at) await env.BACKUPS.resumeMultipartUpload(upload.object_key, upload.upload_id).abort();
    } catch { /* R2 lifecycle may already have removed the multipart upload. */ }
    await env.DB.prepare("DELETE FROM backup_uploads WHERE id = ?").bind(upload.id).run();
  }
  const due = await env.DB.prepare(`SELECT * FROM sites
    WHERE (config_backup_day IS NULL OR config_backup_day < ?)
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
