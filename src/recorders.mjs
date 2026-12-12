import { error, json, jsonBody } from "./http.mjs";
import { credentialPattern, installationSecret, normalizeDomain, seal, unseal } from "./security.mjs";
import { defaultRecording } from "./site-config.mjs";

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

export async function manageRecorders(request, env, path, person) {
  if (path === "/v1/admin/recorders" && request.method === "GET") {
    const result = await env.DB.prepare(`SELECT id, name, origin,
      (SELECT COUNT(*) FROM site_recorders WHERE recorder_id = recorder_nodes.id) AS assigned_count
      FROM recorder_nodes ORDER BY name, id`).all();
    return json({ nodes: result.results });
  }
  if (person.role !== "admin") return error(403, "Chỉ quản trị viên có thể quản lý máy ghi.");
  const id = path.split("/")[4];
  if (nodeId.test(id ?? "") && path === `/v1/admin/recorders/${id}/sites`) return distributeRecorder(request, env, id);
  if (request.method === "DELETE" && nodeId.test(id ?? "") && path === `/v1/admin/recorders/${id}`) {
    const assigned = await env.DB.prepare("SELECT 1 FROM site_recorders WHERE recorder_id = ? LIMIT 1").bind(id).first();
    if (assigned) return error(409, "Gỡ phân công máy ghi trước khi xóa.");
    try {
      const removed = await env.DB.prepare("DELETE FROM recorder_nodes WHERE id = ?").bind(id).run();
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
  const { results } = await env.DB.prepare(`SELECT id, name, origin, credential FROM site_recorders
    JOIN recorder_nodes ON recorder_nodes.id = site_recorders.recorder_id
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

export async function resolveRecording(env, site, recording = defaultRecording, nodes) {
  if (recording.mode !== "cloudflare" || !nodes.length) return recording;
  const key = await installationSecret(env, "SITE_CONFIG_KEY");
  const recorders = await Promise.all(nodes.map(async node => {
    const { secret } = await unseal(node.credential, "recorder:" + node.id, key);
    const hmac = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const token = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", hmac,
      encoder.encode("site\n" + site.id + "\nhttps://" + site.domain))), value => value.toString(16).padStart(2, "0")).join("");
    return { origin: node.origin, token };
  }));
  return { ...recording, recorder: recorders[0], recorders };
}
