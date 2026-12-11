import { credentialPattern, equal, hash, identifierPattern, normalizeDomain, seal, unseal } from "./security.mjs";

const challengePath = "/.well-known/meet-api-enrollment";
const sessionPath = /^\/v1\/sfu\/apps\/([a-zA-Z0-9_-]{1,128})\/sessions\/([a-zA-Z0-9_-]{1,128})(?:\/(tracks\/(?:new|close|update)|renegotiate))?$/;
const storageModes = new Set(["none", "browser", "cluster", "cloudflare"]);
const secretValue = value => typeof value === "string" && value.length > 0 && value.length <= 1024 && !/[\s\u0000-\u001f]/.test(value);
const json = (result, status = 200) => Response.json(result, { status, headers: { "Cache-Control": "no-store" } });
const error = (status, message) => json({ error: message }, status);

async function limitedBody(message, limit) {
  if (!message.body) return new Uint8Array();
  const reader = message.body.getReader();
  const pieces = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        throw new RangeError("Request body too large");
      }
      pieces.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const piece of pieces) {
    result.set(piece, offset);
    offset += piece.length;
  }
  return result;
}

async function jsonBody(request, limit = 8192) {
  const value = JSON.parse(new TextDecoder().decode(await limitedBody(request, limit)));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SyntaxError("Expected an object");
  return value;
}

function bearer(request) {
  return request.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1] ?? "";
}

async function getSite(env, field, value) {
  const sql = field === "id" ? "SELECT * FROM sites WHERE id = ?" : "SELECT * FROM sites WHERE domain = ?";
  return env.DB.prepare(sql).bind(value).first();
}

function validateSettings(input) {
  const recording = input.recording ?? { mode: "none" };
  if (!storageModes.has(recording.mode)) return null;
  const retentionDays = recording.retentionDays ?? 30;
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) return null;
  let storage = null;
  if (recording.storage) {
    const { account, bucket, access, secret } = recording.storage;
    if (!/^[a-f0-9]{32}$/.test(account ?? "") || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket ?? "") ||
        !secretValue(access) || !secretValue(secret)) return null;
    storage = { account, bucket, access, secret };
  }
  if (recording.mode !== "none" && !storage) return null;
  let recorder = null;
  if (recording.mode === "cloudflare") {
    let origin;
    try { origin = new URL(recording.recorder?.origin ?? ""); } catch { return null; }
    if (origin.protocol !== "https:" || !normalizeDomain(origin.hostname) ||
        origin.href !== origin.origin + "/" || !credentialPattern.test(recording.recorder?.token ?? "")) return null;
    recorder = { origin: origin.origin, token: recording.recorder.token };
  }
  return { mode: recording.mode, retentionDays, storage, recorder };
}

async function admin(request, env, path) {
  const token = bearer(request);
  if (!credentialPattern.test(env.ADMIN_TOKEN ?? "") || !equal(token, env.ADMIN_TOKEN)) return error(403, "Access denied");
  const domain = normalizeDomain(path.split("/")[4] ?? "");
  if (!domain) return error(400, "Invalid domain");
  const site = await getSite(env, "domain", domain);
  const reset = path === "/v1/admin/sites/" + domain + "/reset";
  if (reset && request.method === "POST") {
    if (!site) return error(404, "Website not found");
    await env.DB.prepare("UPDATE sites SET credential_hash = NULL, revision = revision + 1 WHERE id = ?").bind(site.id).run();
    return json({ id: site.id, domain });
  }
  if (path === "/v1/admin/sites/" + domain + "/backup" && request.method === "GET") {
    if (!site) return error(404, "Website not found");
    return json({ version: 1, domain, snapshot: await seal(site, "backup:" + domain, env.SITE_CONFIG_KEY) });
  }
  if (path === "/v1/admin/sites/" + domain + "/restore" && request.method === "POST") {
    if (site) return error(409, "Website already exists");
    const backup = await jsonBody(request, 32768);
    if (backup.version !== 1 || backup.domain !== domain || typeof backup.snapshot !== "string") {
      return error(400, "Invalid site backup");
    }
    let restored;
    try {
      restored = await unseal(backup.snapshot, "backup:" + domain, env.SITE_CONFIG_KEY);
    } catch {
      return error(400, "Cannot authenticate site backup");
    }
    try {
      await env.DB.prepare(`INSERT INTO sites
        (id, domain, app_id, r2_namespace, sealed_config, credential_hash, enabled, revision)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(restored.id, domain, restored.app_id, restored.r2_namespace,
        restored.sealed_config, restored.credential_hash, restored.enabled, restored.revision).run();
    } catch (cause) {
      if (String(cause).includes("UNIQUE constraint")) return error(409, "Website resources already assigned");
      throw cause;
    }
    return json({ id: restored.id, domain }, 201);
  }
  if (path !== "/v1/admin/sites/" + domain) return error(404, "Not found");
  if (request.method === "GET") {
    if (!site) return error(404, "Website not found");
    const config = await unseal(site.sealed_config, site.id, env.SITE_CONFIG_KEY);
    return json({ id: site.id, domain, enabled: !!site.enabled, connected: !!site.credential_hash, revision: site.revision,
      appId: site.app_id, recording: { mode: config.recording.mode, retentionDays: config.recording.retentionDays } });
  }
  if (request.method !== "PUT") return error(405, "Method not allowed");
  const input = await jsonBody(request);
  const recording = site && input.recording === undefined
    ? (await unseal(site.sealed_config, site.id, env.SITE_CONFIG_KEY)).recording
    : validateSettings(input);
  if (!identifierPattern.test(input.appId ?? "") || !secretValue(input.appSecret) || !recording ||
      (input.enabled !== undefined && typeof input.enabled !== "boolean")) return error(400, "Invalid site configuration");
  if (site && site.app_id !== input.appId && !(input.replaceApp === true && !site.enabled && input.enabled === false)) {
    return error(409, "Disable Live before explicitly replacing the SFU application");
  }
  const id = site?.id ?? crypto.randomUUID().replaceAll("-", "");
  const sealed = await seal({ appSecret: input.appSecret, recording }, id, env.SITE_CONFIG_KEY);
  const bucket = recording.storage ? recording.storage.account + "/" + recording.storage.bucket : null;
  const enabled = input.enabled === undefined ? (site?.enabled ?? 1) : Number(input.enabled);
  try {
    if (site) {
      const changed = await env.DB.prepare("UPDATE sites SET app_id = ?, sealed_config = ?, r2_namespace = ?, enabled = ?, revision = revision + 1 WHERE id = ? AND revision = ?")
        .bind(input.appId, sealed, bucket, enabled, id, site.revision).run();
      if (!changed.meta.changes) return error(409, "Website configuration changed; retry with current settings");
    } else {
      await env.DB.prepare("INSERT INTO sites (id, domain, app_id, r2_namespace, sealed_config, enabled) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(id, domain, input.appId, bucket, sealed, enabled).run();
    }
  } catch (cause) {
    if (String(cause).includes("UNIQUE constraint")) return error(409, "Domain, SFU application or R2 bucket already assigned");
    throw cause;
  }
  return json({ id, domain, appId: input.appId }, site ? 200 : 201);
}

async function enroll(request, env, outbound) {
  const { domain: inputDomain, credential } = await jsonBody(request);
  const domain = normalizeDomain(inputDomain);
  if (!domain || !credentialPattern.test(credential ?? "")) return error(400, "Invalid enrollment request");
  const site = await getSite(env, "domain", domain);
  if (!site || !site.enabled) return error(404, "Website unavailable for enrollment");
  const digest = await hash(credential);
  if (site.credential_hash) {
    if (!equal(site.credential_hash, digest)) return error(409, "Website already enrolled");
    return json({ id: site.id, domain });
  }
  try {
    const response = await outbound("https://" + domain + challengePath, {
      redirect: "error", signal: AbortSignal.timeout(8000), headers: { "Cache-Control": "no-cache" },
    });
    if (!response.ok || !equal(new TextDecoder().decode(await limitedBody(response, 96)).trim(), digest)) {
      return error(409, "Domain verification failed");
    }
  } catch {
    return error(409, "Domain verification failed");
  }
  const result = await env.DB.prepare("UPDATE sites SET credential_hash = ? WHERE id = ? AND credential_hash IS NULL AND enabled = 1")
    .bind(digest, site.id).run();
  if (!result.meta.changes) {
    const current = await getSite(env, "id", site.id);
    if (!current?.enabled || !equal(current.credential_hash, digest)) return error(409, "Website already enrolled");
  }
  return json({ id: site.id, domain });
}

function sfuAllowed(method, session, operation) {
  if (session === "new") return method === "POST" && !operation;
  if (!operation) return method === "GET";
  if (operation === "tracks/new") return method === "POST";
  return method === "PUT";
}

async function sfu(request, match, site, env, outbound) {
  const [, app, session, operation] = match;
  if (!site.enabled) return error(403, "Live disabled");
  if (app !== site.app_id) return error(403, "SFU application belongs to a different website");
  if (!sfuAllowed(request.method, session, operation)) return error(405, "Method not allowed");
  const config = await unseal(site.sealed_config, site.id, env.SITE_CONFIG_KEY);
  const headers = { Authorization: "Bearer " + config.appSecret, "Content-Type": "application/json" };
  const body = request.method === "GET" ? undefined : await limitedBody(request, 2 << 20);
  const path = "apps/" + app + "/sessions/" + session + (operation ? "/" + operation : "");
  const response = await outbound("https://rtc.live.cloudflare.com/v1/" + path, {
    method: request.method, headers, body: body?.length ? body : undefined, redirect: "error", signal: AbortSignal.timeout(16000),
  });
  const resultHeaders = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  if (response.headers.has("Retry-After")) resultHeaders["Retry-After"] = response.headers.get("Retry-After");
  return new Response(response.ok ? response.body : JSON.stringify({ error: "SFU request rejected" }), {
    status: response.status, headers: resultHeaders,
  });
}

export async function handle(request, env, outbound = fetch) {
  try {
    const path = new URL(request.url).pathname;
    if (path === "/healthz" && request.method === "GET") {
      await env.DB.prepare("SELECT id FROM sites LIMIT 1").first();
      return json({ status: "ok" });
    }
    if (path.startsWith("/v1/admin/sites/")) return await admin(request, env, path);
    if (path === "/v1/enroll" && request.method === "POST") return await enroll(request, env, outbound);
    const match = sessionPath.exec(path);
    const isConfig = path === "/v1/config" && request.method === "GET";
    if (!(match || isConfig)) return error(404, "Not found");
    const token = bearer(request);
    const id = request.headers.get("X-Meet-Site") ?? "";
    if (!token || !/^[a-f0-9]{32}$/.test(id)) return error(401, "Website authentication required");
    const site = await getSite(env, "id", id);
    if (!site || !equal(site.credential_hash, await hash(token))) return error(401, "Website authentication failed");
    if (match) return await sfu(request, match, site, env, outbound);
    const config = await unseal(site.sealed_config, site.id, env.SITE_CONFIG_KEY);
    return json({ id: site.id, domain: site.domain, enabled: !!site.enabled, revision: site.revision, appId: site.app_id,
      recording: config.recording });
  } catch (cause) {
    if (cause instanceof SyntaxError) return error(400, "Invalid JSON");
    if (cause instanceof RangeError) return error(413, "Request body too large");
    console.error("Meet API request failed", cause?.name ?? "Error");
    return error(502, "Service unavailable");
  }
}

export default { fetch(request, env) { return handle(request, env); } };
