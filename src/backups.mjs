import { error, json, jsonBody, limitedBody } from "./http.mjs";
import { installationSecret, seal, unseal } from "./security.mjs";
import { localDate } from "./dates.mjs";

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
  const saved = { ...site, sealed_config: await seal(config, site.id, key) };
  return { version: 1, domain: site.domain, snapshot: await seal(saved, "backup:" + site.domain, key) };
}

async function saveConfigBackup(env, site) {
  const name = backupName(".json");
  await env.BACKUPS.put(keyFor(site, "config", name), JSON.stringify(await siteSnapshot(site, env)), {
    httpMetadata: { contentType: "application/json" }, customMetadata: { domain: site.domain },
  });
  await env.DB.prepare("UPDATE sites SET config_backup_day = ? WHERE id = ?").bind(localDate(), site.id).run();
  return name;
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
    if (kind === "config") return json({ name: await saveConfigBackup(env, site) }, 201);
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
    WHERE config_backup_day IS NULL OR config_backup_day < ? ORDER BY config_backup_day, id LIMIT 16`).bind(localDate()).all();
  for (const site of due.results) {
    try {
      await saveConfigBackup(env, site);
    } catch {
      console.error("Could not save Meet configuration backup");
    }
  }
}
