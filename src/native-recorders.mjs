import { error, json, jsonBody } from "./http.mjs";
import { hash, normalizeDomain, randomCredential } from "./security.mjs";
import { nowSeconds } from "./resource-checks.mjs";

const base = "/v1/admin/native-recorders";
const nodeId = /^[a-f0-9]{32}$/;
const perSite = 32;

export async function manageNativeRecorders(request, env, path, person) {
  if (person.role !== "admin") return error(403, "Chỉ quản trị viên có thể quản lý máy ghi cục bộ.");
  if (path === base && request.method === "GET") {
    const query = new URL(request.url).searchParams;
    const search = (query.get("q") ?? "").trim().toLowerCase().slice(0, 253);
    const after = query.get("after") ?? "";
    const { results } = await env.DB.prepare(`SELECT n.id, n.name, n.enabled, n.expires_at AS expiresAt,
      n.platform, n.version, n.last_seen AS lastSeen, n.busy, s.domain
      FROM native_recorders n JOIN sites s ON s.id = n.site_id
      WHERE n.id > ? AND (instr(lower(n.name), ?) > 0 OR instr(s.domain, ?) > 0)
      ORDER BY n.id LIMIT 101`).bind(after, search, search).all();
    return json({ nodes: results.slice(0, 100), next: results.length > 100 ? results[99].id : null });
  }
  if (path === base && request.method === "POST") {
    const { domain, name } = await jsonBody(request, 2048);
    if (!normalizeDomain(domain) || typeof name !== "string" || !name.trim() || new TextEncoder().encode(name.trim()).length > 100) {
      return error(400, "Chọn website và nhập tên máy ghi tối đa 100 byte.");
    }
    const site = await env.DB.prepare("SELECT id, domain, credential_hash FROM sites WHERE domain = ?").bind(normalizeDomain(domain)).first();
    if (!site?.credential_hash) return error(409, "Kết nối VPS của website trước khi tạo mã ghép máy.");
    const id = crypto.randomUUID().replaceAll("-", "");
    const code = randomCredential();
    const now = nowSeconds();
    const expiresAt = now + 600;
    const result = await env.DB.prepare(`INSERT INTO native_recorders (id, site_id, name, enrollment_hash, expires_at, created_at)
      SELECT ?, id, ?, ?, ?, ? FROM sites WHERE id = ? AND credential_hash IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM site_deletions WHERE site_id = sites.id)
        AND (SELECT COUNT(*) FROM native_recorders WHERE site_id = sites.id) < ?`)
      .bind(id, name.trim(), await hash(code), expiresAt, now, site.id, perSite).run();
    if (!result.meta.changes) return error(409, "Website vừa thay đổi hoặc đã đủ 32 máy ghi. Xóa hồ sơ cũ khi không còn dùng.");
    return json({ id, name: name.trim(), domain: site.domain, code, expiresAt }, 201);
  }
  const id = path.slice(base.length + 1);
  if (!nodeId.test(id)) return error(404, "Không tìm thấy máy ghi.");
  if (request.method === "DELETE") {
    const deleted = await env.DB.prepare("DELETE FROM native_recorders WHERE id = ?").bind(id).run();
    return deleted.meta.changes ? json({ deleted: true }) : error(404, "Không tìm thấy máy ghi.");
  }
  if (request.method === "PUT") {
    const { enabled } = await jsonBody(request, 512);
    if (typeof enabled !== "boolean") return error(400, "Chọn trạng thái máy ghi.");
    const changed = await env.DB.prepare("UPDATE native_recorders SET enabled = ? WHERE id = ?").bind(Number(enabled), id).run();
    return changed.meta.changes ? json({ enabled }) : error(404, "Không tìm thấy máy ghi.");
  }
  return error(405, "Thao tác không hợp lệ.");
}

export async function nativeRecorderConfig(env, siteId) {
  const { results } = await env.DB.prepare(`SELECT id, name, enabled, platform, enrollment_hash AS enrollmentHash, expires_at AS expiresAt
    FROM native_recorders WHERE site_id = ? ORDER BY created_at, id`).bind(siteId).all();
  return results.map(row => ({
    id: row.id, name: row.name, enabled: !!row.enabled,
    ...(!row.platform && row.enabled && row.expiresAt > nowSeconds() ? { enrollmentHash: row.enrollmentHash, expiresAt: row.expiresAt } : {}),
  }));
}

export async function reportNativeRecorderStatus(request, env, site) {
  const { nodes } = await jsonBody(request, 8192);
  if (!Array.isArray(nodes) || nodes.length > perSite || new Set(nodes.map(node => node?.id)).size !== nodes.length ||
      !nodes.every(node => node && nodeId.test(node.id ?? "") && ["win32", "linux"].includes(node.platform) &&
        typeof node.version === "string" && /^[0-9a-zA-Z._-]{1,32}$/.test(node.version) && typeof node.busy === "boolean" &&
        Number.isSafeInteger(node.lastSeen) && node.lastSeen > 0 && node.lastSeen <= nowSeconds() + 30)) {
    return error(400, "Báo cáo máy ghi chưa hợp lệ.");
  }
  if (nodes.length) await env.DB.batch(nodes.map(node => env.DB.prepare(`UPDATE native_recorders
    SET platform = ?, version = ?, last_seen = ?, busy = ? WHERE id = ? AND site_id = ?
      AND (last_seen IS NULL OR last_seen <= ?)`)
    .bind(node.platform, node.version, node.lastSeen, Number(node.busy), node.id, site.id, node.lastSeen)));
  return json({ ok: true });
}
