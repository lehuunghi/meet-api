import { credentialPattern, equal, hash, identifierPattern, installationSecret, normalizeDomain, seal, unseal } from "./security.mjs";
import { bearer, error, json, jsonBody, limitedBody } from "./http.mjs";
import { expired, localDate, validDate } from "./dates.mjs";
import { accounts, adminIdentity, sweepAccounts } from "./accounts.mjs";
import { adminBackups, scheduledBackups, siteSnapshot, uploadBackup } from "./backups.mjs";
import { serveDashboard } from "./dashboard.mjs";

const challengePath = "/.well-known/meet-api-enrollment";
const sessionPath = /^\/v1\/sfu\/apps\/([a-zA-Z0-9_-]{1,128})\/sessions\/([a-zA-Z0-9_-]{1,128})(?:\/(tracks\/(?:new|close|update)|renegotiate))?$/;
const storageModes = new Set(["none", "browser", "cluster", "cloudflare"]);
const secretValue = value => typeof value === "string" && value.length > 0 && value.length <= 1024 && !/[\s\u0000-\u001f]/.test(value);

async function getSite(env, field, value) {
  const sql = field === "id" ? "SELECT * FROM sites WHERE id = ?" : "SELECT * FROM sites WHERE domain = ?";
  return env.DB.prepare(sql).bind(value).first();
}

function validateSettings(input, previous) {
  const recording = input.recording ?? { mode: "none" };
  if (!storageModes.has(recording.mode)) return null;
  const retentionDays = recording.retentionDays ?? 30;
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) return null;
  let storage = null;
  if (recording.storage) {
    const { account, bucket } = recording.storage;
    const keepKeys = previous?.storage?.account === account && previous?.storage?.bucket === bucket;
    const access = recording.storage.access || (keepKeys ? previous.storage.access : null);
    const secret = recording.storage.secret || (keepKeys ? previous.storage.secret : null);
    if (!/^[a-f0-9]{32}$/.test(account ?? "") || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket ?? "") ||
        !secretValue(access) || !secretValue(secret)) return null;
    storage = { account, bucket, access, secret };
  }
  if (recording.mode !== "none" && !storage) return null;
  let recorder = null;
  if (recording.mode === "cloudflare") {
    let origin;
    try { origin = new URL(recording.recorder?.origin ?? ""); } catch { return null; }
    const token = recording.recorder?.token || (previous?.recorder?.origin === origin.origin ? previous.recorder.token : null);
    if (origin.protocol !== "https:" || !normalizeDomain(origin.hostname) ||
        origin.href !== origin.origin + "/" || !credentialPattern.test(token ?? "")) return null;
    recorder = { origin: origin.origin, token };
  }
  return { mode: recording.mode, retentionDays, storage, recorder };
}

async function admin(request, env, path) {
  if (!await adminIdentity(request, env)) return error(403, "Cần đăng nhập quản trị.");
  if (path === "/v1/admin/sites" && request.method === "GET") {
    const url = new URL(request.url);
    const after = normalizeDomain(url.searchParams.get("after"));
    const search = (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 253);
    const { results } = await env.DB.prepare(`SELECT domain, app_id, enabled, registered_on, expires_on,
      credential_hash IS NOT NULL AS connected, config_backup_day, vps_backup_at FROM sites
      WHERE domain > ? AND instr(domain, ?) > 0 ORDER BY domain LIMIT 101`).bind(after, search).all();
    return json({ sites: results.slice(0, 100).map(site => ({ ...site, expired: expired(site) })),
      next: results.length > 100 ? results[99].domain : null, today: localDate() });
  }
  const domain = normalizeDomain(path.split("/")[4] ?? "");
  if (!domain) return error(400, "Invalid domain");
  const site = await getSite(env, "domain", domain);
  const backupPrefix = "/v1/admin/sites/" + domain + "/backups";
  if (path === backupPrefix || path.startsWith(backupPrefix + "/")) {
    if (!site) return error(404, "Không tìm thấy website.");
    const tail = path === backupPrefix ? [] : path.slice(backupPrefix.length + 1).split("/");
    return adminBackups(request, env, site, tail);
  }
  const reset = path === "/v1/admin/sites/" + domain + "/reset";
  if (reset && request.method === "POST") {
    if (!site) return error(404, "Website not found");
    await env.DB.prepare("UPDATE sites SET credential_hash = NULL, revision = revision + 1 WHERE id = ?").bind(site.id).run();
    return json({ id: site.id, domain });
  }
  if (path === "/v1/admin/sites/" + domain + "/backup" && request.method === "GET") {
    if (!site) return error(404, "Website not found");
    return json(await siteSnapshot(site, env));
  }
  if (path === "/v1/admin/sites/" + domain + "/restore" && request.method === "POST") {
    if (site) return error(409, "Website already exists");
    const backup = await jsonBody(request, 32768);
    if (backup.version !== 1 || backup.domain !== domain || typeof backup.snapshot !== "string") {
      return error(400, "Invalid site backup");
    }
    let restored;
    try {
      restored = await unseal(backup.snapshot, "backup:" + domain, await installationSecret(env, "SITE_CONFIG_KEY"));
    } catch {
      return error(400, "Cannot authenticate site backup");
    }
    try {
      await env.DB.prepare(`INSERT INTO sites
        (id, domain, app_id, r2_namespace, sealed_config, credential_hash, enabled, revision, registered_on, expires_on)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(restored.id, domain, restored.app_id, restored.r2_namespace,
        restored.sealed_config, restored.credential_hash, restored.enabled, restored.revision,
        restored.registered_on ?? null, restored.expires_on ?? null).run();
    } catch (cause) {
      if (String(cause).includes("UNIQUE constraint")) return error(409, "Website resources already assigned");
      throw cause;
    }
    return json({ id: restored.id, domain }, 201);
  }
  if (path !== "/v1/admin/sites/" + domain) return error(404, "Not found");
  if (request.method === "GET") {
    if (!site) return error(404, "Website not found");
    const config = await unseal(site.sealed_config, site.id, await installationSecret(env, "SITE_CONFIG_KEY"));
    const { mode, retentionDays, storage, recorder } = config.recording;
    return json({ id: site.id, domain, enabled: !!site.enabled, connected: !!site.credential_hash, revision: site.revision,
      appId: site.app_id, registeredOn: site.registered_on, expiresOn: site.expires_on, expired: expired(site),
      recording: { mode, retentionDays, storage: storage && { account: storage.account, bucket: storage.bucket },
        recorder: recorder && { origin: recorder.origin } } });
  }
  if (request.method !== "PUT") return error(405, "Method not allowed");
  const input = await jsonBody(request);
  const configKey = await installationSecret(env, "SITE_CONFIG_KEY");
  const saved = site && await unseal(site.sealed_config, site.id, configKey);
  const appId = input.appId ?? site?.app_id;
  const appSecret = input.appSecret || (appId === site?.app_id ? saved?.appSecret : null);
  const recording = saved && input.recording === undefined ? saved.recording : validateSettings(input, saved?.recording);
  const registeredOn = input.registeredOn ?? (site ? site.registered_on : localDate());
  const expiresOn = input.expiresOn === undefined ? (site?.expires_on ?? null) : (input.expiresOn === "" ? null : input.expiresOn);
  if ((registeredOn !== null && !validDate(registeredOn)) ||
      (expiresOn !== null && (!validDate(expiresOn) || (registeredOn && expiresOn < registeredOn)))) {
    return error(400, "Ngày hết hạn phải bằng hoặc sau ngày đăng ký.");
  }
  if (!identifierPattern.test(appId ?? "") || !secretValue(appSecret) || !recording ||
      (input.enabled !== undefined && typeof input.enabled !== "boolean")) return error(400, "Invalid site configuration");
  if (recording.storage && recording.storage.bucket === env.BACKUP_BUCKET_NAME) {
    return error(409, "Kho R2 sao lưu trung tâm được dành riêng, hãy chọn bucket video khác.");
  }
  if (site && site.app_id !== appId && !(input.replaceApp === true && !site.enabled && input.enabled === false)) {
    return error(409, "Disable Live before explicitly replacing the SFU application");
  }
  const id = site?.id ?? crypto.randomUUID().replaceAll("-", "");
  const sealed = await seal({ appSecret, recording }, id, configKey);
  const bucket = recording.storage ? recording.storage.account + "/" + recording.storage.bucket : null;
  const enabled = input.enabled === undefined ? (site?.enabled ?? 1) : Number(input.enabled);
  try {
    if (site) {
      const changed = await env.DB.prepare(`UPDATE sites SET app_id = ?, sealed_config = ?, r2_namespace = ?, enabled = ?,
        registered_on = ?, expires_on = ?, revision = revision + 1 WHERE id = ? AND revision = ?`)
        .bind(appId, sealed, bucket, enabled, registeredOn, expiresOn, id, site.revision).run();
      if (!changed.meta.changes) return error(409, "Website configuration changed; retry with current settings");
    } else {
      await env.DB.prepare(`INSERT INTO sites (id, domain, app_id, r2_namespace, sealed_config, enabled, registered_on, expires_on)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, domain, appId, bucket, sealed, enabled, registeredOn, expiresOn).run();
    }
  } catch (cause) {
    if (String(cause).includes("UNIQUE constraint")) return error(409, "Domain, SFU application or R2 bucket already assigned");
    throw cause;
  }
  return json({ id, domain, appId, registeredOn, expiresOn }, site ? 200 : 201);
}

async function enroll(request, env, outbound) {
  const { domain: inputDomain, credential } = await jsonBody(request);
  const domain = normalizeDomain(inputDomain);
  if (!domain || !credentialPattern.test(credential ?? "")) return error(400, "Invalid enrollment request");
  const site = await getSite(env, "domain", domain);
  if (!site || !site.enabled) return error(404, "Website unavailable for enrollment");
  if (expired(site)) return error(403, "Tên miền đã hết hạn sử dụng Meet.");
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
  const result = await env.DB.prepare(`UPDATE sites SET credential_hash = ? WHERE id = ? AND credential_hash IS NULL AND enabled = 1
    AND (expires_on IS NULL OR expires_on >= ?)`).bind(digest, site.id, localDate()).run();
  if (!result.meta.changes) {
    const current = await getSite(env, "id", site.id);
    if (!current?.enabled || expired(current) || !equal(current.credential_hash, digest)) return error(409, "Website already enrolled");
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
  if (expired(site)) return error(403, "Tên miền đã hết hạn sử dụng Meet.");
  if (!site.enabled) return error(403, "Live disabled");
  if (app !== site.app_id) return error(403, "SFU application belongs to a different website");
  if (!sfuAllowed(request.method, session, operation)) return error(405, "Method not allowed");
  const config = await unseal(site.sealed_config, site.id, await installationSecret(env, "SITE_CONFIG_KEY"));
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
    if (request.method === "GET") {
      const dashboard = serveDashboard(path);
      if (dashboard) return dashboard;
    }
    if (path === "/healthz" && request.method === "GET") {
      await env.DB.prepare("SELECT id FROM sites LIMIT 1").first();
      return json({ status: "ok" });
    }
    if (path === "/v1/admin/sites" || path.startsWith("/v1/admin/sites/")) return await admin(request, env, path);
    if (path === "/v1/admin/setup" || path.startsWith("/v1/admin/session/") ||
        path === "/v1/admin/accounts" || path.startsWith("/v1/admin/accounts/")) {
      return await accounts(request, env, path);
    }
    if (path === "/v1/enroll" && request.method === "POST") return await enroll(request, env, outbound);
    const match = sessionPath.exec(path);
    const isConfig = path === "/v1/config" && request.method === "GET";
    const isBackup = path === "/v1/site-backups" || path.startsWith("/v1/site-backups/");
    if (!(match || isConfig || isBackup)) return error(404, "Not found");
    const token = bearer(request);
    const id = request.headers.get("X-Meet-Site") ?? "";
    if (!token || !/^[a-f0-9]{32}$/.test(id)) return error(401, "Website authentication required");
    const site = await getSite(env, "id", id);
    if (!site || !equal(site.credential_hash, await hash(token))) return error(401, "Website authentication failed");
    if (match) return await sfu(request, match, site, env, outbound);
    if (isBackup) return await uploadBackup(request, env, site, path.split("/").slice(3));
    const config = await unseal(site.sealed_config, site.id, await installationSecret(env, "SITE_CONFIG_KEY"));
    return json({ id: site.id, domain: site.domain, enabled: !!site.enabled && !expired(site), revision: site.revision,
      appId: site.app_id, expiresOn: site.expires_on, recording: config.recording, backupRequestedAt: site.backup_requested_at });
  } catch (cause) {
    if (cause instanceof SyntaxError) return error(400, "Invalid JSON");
    if (cause instanceof RangeError) return error(413, "Request body too large");
    console.error("Meet API request failed", cause?.name ?? "Error");
    return error(502, "Service unavailable");
  }
}

export default {
  fetch(request, env) { return handle(request, env); },
  async scheduled(_event, env) { await Promise.all([scheduledBackups(env), sweepAccounts(env)]); },
};
