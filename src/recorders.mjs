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
    const result = await env.DB.prepare("SELECT id, name, origin FROM recorder_nodes ORDER BY name, id").all();
    return json({ nodes: result.results });
  }
  if (person.role !== "admin") return error(403, "Chỉ quản trị viên có thể quản lý máy ghi.");
  const id = path.split("/")[4];
  if (request.method === "DELETE" && nodeId.test(id ?? "")) {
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
