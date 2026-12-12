import { error, json, jsonBody } from "./http.mjs";
import { credentialPattern, installationSecret, normalizeDomain, seal, unseal } from "./security.mjs";
import { defaultRecording } from "./site-config.mjs";
import { clearCheck, nowSeconds, probeConnection, storeCheck } from "./resource-checks.mjs";

const nodeId = /^[a-f0-9]{32}$/;
const encoder = new TextEncoder();

function originFor(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.href === url.origin + "/" && !url.port &&
      normalizeDomain(url.hostname) ? url.origin : "";
  } catch {
    return "";
  }
}

export async function manageRecorders(request, env, path, person, outbound) {
  if (path === "/v1/admin/recorders" && request.method === "GET") {
    const result = await env.DB.prepare(`SELECT id, name, origin, enabled, c.state, c.checked_at AS checkedAt, c.capacity, c.active,
      (SELECT COUNT(*) FROM site_recorders WHERE recorder_id = recorder_nodes.id) AS assigned_count
      FROM recorder_nodes LEFT JOIN resource_checks c ON c.kind = 'recorder' AND c.resource_id = id ORDER BY name, id`).all();
    return json({ nodes: result.results });
  }
  if (person.role !== "admin") return error(403, "Chỉ quản trị viên có thể quản lý máy ghi.");
  const id = path.split("/")[4];
  if (nodeId.test(id ?? "") && path === `/v1/admin/recorders/${id}/sites`) return distributeRecorder(request, env, id);
  if (nodeId.test(id ?? "") && path === `/v1/admin/recorders/${id}/check` && request.method === "POST") {
    const node = await env.DB.prepare("SELECT * FROM recorder_nodes WHERE id = ?").bind(id).first();
    if (!node) return error(404, "Không tìm thấy máy ghi.");
    const { limit } = await jsonBody(request, 512);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 0 || limit > 100)) return error(400, "Giới hạn từ 0 đến 100 lớp.");
    const result = await checkRecorder(env, node, outbound, limit);
    return limit !== undefined && result.state !== "online" ? error(502, "Máy ghi không nhận giới hạn mới.") : json(result);
  }
  if (nodeId.test(id ?? "") && path === `/v1/admin/recorders/${id}` && request.method === "PUT") {
    const { enabled } = await jsonBody(request, 512);
    if (typeof enabled !== "boolean") return error(400, "Chọn trạng thái máy ghi.");
    const result = await env.DB.prepare("UPDATE recorder_nodes SET enabled = ? WHERE id = ?").bind(Number(enabled), id).run();
    return result.meta.changes ? json({ enabled }) : error(404, "Không tìm thấy máy ghi.");
  }
  if (request.method === "DELETE" && nodeId.test(id ?? "") && path === `/v1/admin/recorders/${id}`) {
    const assigned = await env.DB.prepare("SELECT 1 FROM site_recorders WHERE recorder_id = ? LIMIT 1").bind(id).first();
    if (assigned) return error(409, "Gỡ phân công máy ghi trước khi xóa.");
    try {
      const removed = await env.DB.prepare("DELETE FROM recorder_nodes WHERE id = ?").bind(id).run();
      if (removed.meta.changes) await clearCheck(env, "recorder", id).run();
      return removed.meta.changes ? json({}) : error(404, "Không tìm thấy máy ghi.");
    } catch (cause) {
      if (String(cause).includes("FOREIGN KEY")) return error(409, "Máy ghi vừa được phân công.");
      throw cause;
    }
  }
  if (path !== "/v1/admin/recorders" || request.method !== "POST") return error(405, "Thao tác không hợp lệ.");
  const input = await jsonBody(request, 2048);
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const origin = originFor(input.origin);
  if (!name || name.length > 100 || !origin || typeof input.secret !== "string" || !credentialPattern.test(input.secret)) {
    return error(400, "Nhập tên, địa chỉ HTTPS và khóa máy ghi gồm 64 ký tự hex.");
  }
  const nextId = crypto.randomUUID().replaceAll("-", "");
  const credential = await seal({ secret: input.secret }, "recorder:" + nextId, await installationSecret(env, "SITE_CONFIG_KEY"));
  try {
    await env.DB.prepare("INSERT INTO recorder_nodes(id,name,origin,credential) VALUES (?,?,?,?)")
      .bind(nextId, name, origin, credential).run();
  } catch (cause) {
    if (String(cause).includes("UNIQUE constraint")) return error(409, "Địa chỉ máy ghi đã có trong danh sách.");
    throw cause;
  }
  return json({ id: nextId, name, origin }, 201);
}

async function checkRecorder(env, node, outbound, limit) {
  const { secret } = await unseal(node.credential, "recorder:" + node.id, await installationSecret(env, "SITE_CONFIG_KEY"));
  const result = await probeConnection(outbound, node.origin + "/capacity", secret, limit === undefined ? {} : { limit }, response =>
    Number.isInteger(response?.limit) && response.limit >= 0 && response.limit <= 100 &&
    Number.isInteger(response.active) && response.active >= 0 ? { capacity: response.limit, active: response.active } : null);
  return storeCheck(env, "recorder", node.id, result);
}

export async function checkDueRecorders(env) {
  const { results } = await env.DB.prepare(`SELECT n.* FROM recorder_nodes n LEFT JOIN resource_checks c ON c.kind = 'recorder' AND c.resource_id = n.id
    WHERE n.enabled = 1 AND (c.checked_at IS NULL OR c.checked_at <= ? OR (c.state = 'retry' AND c.checked_at <= ?))
    ORDER BY COALESCE(c.checked_at, 0), n.id LIMIT 8`).bind(nowSeconds() - 86400, nowSeconds() - 300).all();
  await Promise.allSettled(results.map(node => checkRecorder(env, node, fetch)));
}

async function distributeRecorder(request, env, id) {
  if (!await env.DB.prepare("SELECT 1 FROM recorder_nodes WHERE id = ?").bind(id).first()) {
    return error(404, "Không tìm thấy máy ghi.");
  }
  if (request.method === "GET") {
    const params = new URL(request.url).searchParams;
    const after = normalizeDomain(params.get("after"));
    const search = (params.get("q") ?? "").trim().toLowerCase().slice(0, 253);
    const { results } = await env.DB.prepare(`SELECT sites.domain, sites.revision, sites.enabled,
      EXISTS(SELECT 1 FROM site_recorders WHERE recorder_id = ? AND site_id = sites.id) AS assigned
      FROM sites WHERE domain > ? AND instr(domain, ?) > 0
      AND NOT EXISTS (SELECT 1 FROM site_deletions WHERE site_id = sites.id) ORDER BY domain LIMIT 101`)
      .bind(id, after, search).all();
    return json({ sites: results.slice(0, 100), next: results.length > 100 ? results[99].domain : null });
  }
  if (request.method !== "PUT") return error(405, "Thao tác không hợp lệ.");
  const { changes } = await jsonBody(request, 8192);
  if (!Array.isArray(changes) || !changes.length || changes.length > 10 ||
      !changes.every(entry => entry && typeof entry.domain === "string" && normalizeDomain(entry.domain) === entry.domain &&
        typeof entry.assigned === "boolean" && Number.isSafeInteger(entry.revision)) ||
      new Set(changes.map(entry => entry.domain)).size !== changes.length) {
    return error(400, "Danh sách phân phối máy ghi chưa hợp lệ.");
  }
  const key = await installationSecret(env, "SITE_CONFIG_KEY");
  const results = [];
  for (const { domain, assigned, revision } of changes) {
    const site = await env.DB.prepare(`SELECT sites.* FROM sites WHERE domain = ?
      AND NOT EXISTS (SELECT 1 FROM site_deletions WHERE site_id = sites.id)`).bind(domain).first();
    const message = await changeAssignment(env, id, key, site, assigned, revision);
    results.push({ domain, error: message });
  }
  return json({ results });
}

async function changeAssignment(env, id, key, site, assigned, revision) {
  if (!site) return "Không tìm thấy website.";
  const nodes = await assignedRecorders(env, site);
  if (nodes.some(node => node.id === id) === assigned) return null;
  if (site.revision !== revision) return "Website vừa thay đổi. Hãy mở lại danh sách.";
  if (!assigned && site.enabled) return "Tạm dừng Live và kết thúc lượt ghi trước khi gỡ máy ghi.";
  const config = await unseal(site.sealed_config, site.id, key);
  const ids = assigned ? [...nodes.map(node => node.id), id] : nodes.filter(node => node.id !== id).map(node => node.id);
  if (ids.length > 8) return "Website đã có tối đa 8 máy ghi.";
  if (!ids.length && config.recording?.mode === "cloudflare" && !config.recording.recorders?.length && !config.recording.recorder) {
    return "Chọn chế độ ghi khác hoặc cấp một máy ghi thay thế trước khi gỡ máy cuối.";
  }
  const sealed = await seal(config, site.id, key);
  const update = env.DB.prepare(`UPDATE sites SET sealed_config = ?, revision = revision + 1 WHERE id = ? AND revision = ?
    AND EXISTS (SELECT 1 FROM recorder_nodes WHERE id = ?)
    AND NOT EXISTS (SELECT 1 FROM site_deletions WHERE site_id = ?)`)
    .bind(sealed, site.id, revision, id, site.id);
  const [result] = await env.DB.batch([update, ...replaceRecorderAssignments(env, site.id, ids, sealed)]);
  return result.meta.changes ? null : "Website hoặc máy ghi vừa thay đổi. Hãy mở lại danh sách.";
}

export async function assignedRecorders(env, site) {
  const { results } = await env.DB.prepare(`SELECT id, name, origin, credential, enabled, c.state, c.capacity FROM site_recorders
    JOIN recorder_nodes ON recorder_nodes.id = site_recorders.recorder_id
    LEFT JOIN resource_checks c ON c.kind = 'recorder' AND c.resource_id = recorder_nodes.id
    WHERE site_id = ? ORDER BY priority`).bind(site.id).all();
  return results;
}

export async function recorderIds(input, previous, env) {
  if (input === undefined) return previous.map(node => node.id);
  if (!Array.isArray(input) || input.length > 8 || new Set(input).size !== input.length ||
      !input.every(id => typeof id === "string" && nodeId.test(id))) return null;
  for (const id of input) {
    if (!await env.DB.prepare("SELECT 1 FROM recorder_nodes WHERE id = ?").bind(id).first()) return null;
  }
  return input;
}

export function replaceRecorderAssignments(env, siteId, ids, sealed) {
  return [
    env.DB.prepare(`DELETE FROM site_recorders WHERE site_id = ?
      AND EXISTS (SELECT 1 FROM sites WHERE id = ? AND sealed_config = ?)`).bind(siteId, siteId, sealed),
    ...ids.map((id, priority) => env.DB.prepare(`INSERT INTO site_recorders (site_id, recorder_id, priority)
      SELECT id, ?, ? FROM sites WHERE id = ? AND sealed_config = ?`).bind(id, priority, siteId, sealed)),
  ];
}

export async function resolveRecording(env, site, recording = defaultRecording, nodes, respectHealth = true) {
  if (recording.mode !== "cloudflare" || !nodes.length) return recording;
  const key = await installationSecret(env, "SITE_CONFIG_KEY");
  const recorders = await Promise.all(nodes.map(async node => {
    const { secret } = await unseal(node.credential, "recorder:" + node.id, key);
    const hmac = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const token = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", hmac,
      encoder.encode("site\n" + site.id + "\nhttps://" + site.domain))), value => value.toString(16).padStart(2, "0")).join("");
    return { origin: node.origin, token, disabled: respectHealth && (!node.enabled || node.state === "offline" || node.capacity === 0) };
  }));
  const active = recorders.filter(node => !node.disabled).map(({ origin, token }) => ({ origin, token }));
  return { ...recording, recorder: active[0] ?? null, recorders: active,
    ...(active.length < recorders.length ? { retiredRecorders: recorders.filter(node => node.disabled) } : {}) };
}
