import { credentialPattern, equal, hash, installationSecret, normalizeDomain, randomCredential, seal, unseal } from "./security.mjs";
import { bearer, error, json, jsonBody, limitedBody } from "./http.mjs";
import { expired, localDate, validDate } from "./dates.mjs";
import { accounts, adminIdentity, sweepAccounts } from "./accounts.mjs";
import { adminBackups, backupSchedule, backupStores, deleteSite, deletingSite, isBackupBucket, manageBackupSchedule, restoreStoredConfig, scheduledBackups, scheduledSiteBackups, siteSnapshot, uploadBackup } from "./backups.mjs";
import { serveDashboard } from "./dashboard.mjs";
import { assignedRecorders, manageRecorders, recorderIds, replaceRecorderAssignments, resolveRecording } from "./recorders.mjs";
import { manageNativeRecorders, nativeRecorderConfig, reportNativeRecorderStatus } from "./native-recorders.mjs";
import { checkDueSFUs, manageSFUs, readSiteMetrics, sfuPool } from "./sfu-registry.mjs";
import { defaultBackup, defaultRecording, publicRecording, readBackup, readRecording, readSFUs, siteSFUs, versionPattern } from "./site-config.mjs";

const challengePath = "/.well-known/meet-api-enrollment";
const sessionPath = /^\/v1\/sfu\/apps\/([a-zA-Z0-9_-]{1,128})\/sessions\/([a-zA-Z0-9_-]{1,128})(?:\/(tracks\/(?:new|close|update)|renegotiate))?$/;

async function getSite(env, field, value) {
  const sql = field === "id" ? "SELECT * FROM sites WHERE id = ?" : "SELECT * FROM sites WHERE domain = ?";
  return env.DB.prepare(sql).bind(value).first();
}

function latestRelease(env) {
  return env.DB.prepare("SELECT version, install_url AS installUrl FROM website_release WHERE id = 1").first();
}

async function saveSetupCode(env, site, config, key) {
  const sealed = await seal(config, site.id, key);
  const updated = await env.DB.prepare(`UPDATE sites SET sealed_config = ?, revision = revision + 1
    WHERE id = ? AND revision = ?`).bind(sealed, site.id, site.revision).run();
  return updated.meta.changes === 1;
}

async function admin(request, env, path, outbound) {
  const person = await adminIdentity(request, env);
  if (!person) return error(403, "Cần đăng nhập quản trị.");
  if (path === "/v1/admin/native-recorders" || path.startsWith("/v1/admin/native-recorders/")) {
    return manageNativeRecorders(request, env, path, person);
  }
  if (path === "/v1/admin/recorders" || path.startsWith("/v1/admin/recorders/")) {
    return manageRecorders(request, env, path, person, outbound);
  }
  if (path === "/v1/admin/sfus" || path.startsWith("/v1/admin/sfus/")) return manageSFUs(request, env, path, person, outbound);
  if (path === "/v1/admin/backup-stores" && request.method === "GET") {
    return json({ stores: backupStores(env).map(({ id, name }) => ({ id, name: name ?? null })) });
  }
  if (path === "/v1/admin/release") {
    if (request.method === "GET") return json({ release: await latestRelease(env) ?? null });
    if (request.method !== "PUT" || person.role !== "admin") return error(403, "Chỉ quản trị viên có thể công bố bản phát hành.");
    const { version, installUrl } = await jsonBody(request);
    let url;
    try { url = new URL(installUrl); } catch { return error(400, "Địa chỉ bộ cài chưa hợp lệ."); }
    if (typeof version !== "string" || !versionPattern.test(version) ||
        url.protocol !== "https:" || !normalizeDomain(url.hostname) || url.username || url.password ||
        url.search || url.hash || !url.pathname.endsWith("/install.sh")) {
      return error(400, "Nhập mã commit 40 ký tự và đường dẫn HTTPS của install.sh.");
    }
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO website_release(id, version, install_url) VALUES (1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET version = excluded.version, install_url = excluded.install_url`).bind(version, url.href),
      env.DB.prepare("UPDATE sites SET requested_version = NULL, update_error = NULL WHERE requested_version <> ?").bind(version),
    ]);
    return json({ version, installUrl: url.href });
  }
  if (path === "/v1/admin/sites" && request.method === "GET") {
    const url = new URL(request.url);
    const after = normalizeDomain(url.searchParams.get("after"));
    const search = (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 253);
    const { results } = await env.DB.prepare(`SELECT domain, app_id, enabled, registered_on, expires_on, installed_version,
      requested_version, update_error, credential_hash IS NOT NULL AS connected, config_backup_day, vps_backup_at,
      b.time_local AS backup_time, b.weekday AS backup_weekday, b.config_enabled AS backup_config, b.vps_enabled AS backup_vps
      FROM sites LEFT JOIN backup_schedules b ON b.site_id = sites.id
      WHERE domain > ? AND instr(domain, ?) > 0 ORDER BY domain LIMIT 101`).bind(after, search).all();
    return json({ sites: results.slice(0, 100).map(site => ({ ...site, expired: expired(site) })),
      next: results.length > 100 ? results[99].domain : null, today: localDate(), release: await latestRelease(env) ?? null });
  }
  const domain = normalizeDomain(path.split("/")[4] ?? "");
  if (!domain) return error(400, "Invalid domain");
  const site = await getSite(env, "domain", domain);
  if (path === "/v1/admin/sites/" + domain && request.method === "DELETE") {
    if (person.role !== "admin") return error(403, "Chỉ quản trị viên có thể xóa website.");
    if (!site) return error(404, "Không tìm thấy website.");
    return deleteSite(request, env, site);
  }
  if (site && request.method !== "GET" && await deletingSite(env, site)) {
    return error(409, "Website đang được xóa.");
  }
  if (path === "/v1/admin/sites/" + domain + "/backup-schedule") {
    if (!site) return error(404, "Không tìm thấy website.");
    if (request.method !== "GET" && person.role !== "admin") return error(403, "Chỉ quản trị viên có thể đặt lịch sao lưu.");
    return manageBackupSchedule(request, env, site);
  }
  if (path === "/v1/admin/sites/" + domain + "/rename" && request.method === "POST") {
    if (person.role !== "admin") return error(403, "Chỉ quản trị viên có thể đổi tên miền.");
    if (!site) return error(404, "Không tìm thấy website.");
    const body = await jsonBody(request, 1024);
    const next = normalizeDomain(body.domain);
    if (!next || next === domain) return error(400, "Nhập tên miền mới hợp lệ.");
    if (site.credential_hash) return error(409, "Sao lưu và thu hồi kết nối VPS cũ trước khi đổi tên miền.");
    const key = await installationSecret(env, "SITE_CONFIG_KEY");
    const config = await unseal(site.sealed_config, site.id, key);
    delete config.setup;
    if (config.recording?.mode === "cloudflare" && !(await assignedRecorders(env, site)).length) {
      return error(409, "Cấp máy ghi từ mục Cài đặt hoặc tắt ghi hình trước khi đổi tên miền.");
    }
    try {
      const updated = await env.DB.prepare(`UPDATE sites SET domain = ?, sealed_config = ?, revision = revision + 1,
        installed_version = NULL, last_seen_at = NULL, requested_version = NULL, update_error = NULL
        WHERE id = ? AND revision = ? AND credential_hash IS NULL`)
        .bind(next, await seal(config, site.id, key), site.id, site.revision).run();
      if (!updated.meta.changes) return error(409, "Kết nối website vừa thay đổi. Hãy mở lại chi tiết.");
    } catch (cause) {
      if (String(cause).includes("UNIQUE constraint")) return error(409, "Tên miền mới đã được sử dụng.");
      throw cause;
    }
    return json({ id: site.id, domain: next });
  }
  if (path === "/v1/admin/sites/" + domain + "/setup-code" && request.method === "POST") {
    if (person.role !== "admin") return error(403, "Chỉ quản trị viên có thể cấp mã website.");
    if (!site) return error(404, "Không tìm thấy website.");
    if (!site.enabled || expired(site)) return error(409, "Website cần đang hoạt động và còn hạn.");
    const key = await installationSecret(env, "SITE_CONFIG_KEY");
    const config = await unseal(site.sealed_config, site.id, key);
    const code = randomCredential();
    const expiresAt = Math.floor(Date.now() / 1000) + 86400;
    config.setup = { digest: await hash(code), expiresAt };
    if (!await saveSetupCode(env, site, config, key)) return error(409, "Website vừa thay đổi. Hãy thử cấp mã lại.");
    return json({ code, expiresAt, revision: site.revision + 1 }, 201);
  }
  if (path === "/v1/admin/sites/" + domain + "/update" && request.method === "POST") {
    if (!site?.credential_hash) return error(409, "Kết nối VPS trước khi yêu cầu cập nhật.");
    const release = await latestRelease(env);
    if (!release) return error(409, "Chưa công bố phiên bản website.");
    if (site.installed_version === release.version) return json({ current: true, version: release.version });
    await env.DB.prepare("UPDATE sites SET requested_version = ?, update_error = NULL WHERE id = ?")
      .bind(release.version, site.id).run();
    return json({ queued: true, version: release.version }, 202);
  }
  const backupPrefix = "/v1/admin/sites/" + domain + "/backups";
  if (path === backupPrefix || path.startsWith(backupPrefix + "/")) {
    if (!site) return error(404, "Không tìm thấy website.");
    if (request.method === "DELETE" && person.role !== "admin") return error(403, "Chỉ quản trị viên có thể xóa bản sao lưu.");
    const tail = path === backupPrefix ? [] : path.slice(backupPrefix.length + 1).split("/");
    if (request.method === "POST" && tail.length === 3 && tail[0] === "config" && tail[2] === "restore") {
      if (person.role !== "admin") return error(403, "Chỉ quản trị viên có thể phục hồi cấu hình.");
      return restoreStoredConfig(request, env, site, tail[1]);
    }
    return adminBackups(request, env, site, tail);
  }
  const reset = path === "/v1/admin/sites/" + domain + "/reset";
  if (reset && request.method === "POST") {
    if (!site) return error(404, "Website not found");
    const key = await installationSecret(env, "SITE_CONFIG_KEY");
    const config = await unseal(site.sealed_config, site.id, key);
    delete config.setup;
    const updated = await env.DB.prepare(`UPDATE sites SET credential_hash = NULL, sealed_config = ?, revision = revision + 1
      WHERE id = ? AND revision = ?`).bind(await seal(config, site.id, key), site.id, site.revision).run();
    if (!updated.meta.changes) return error(409, "Website vừa thay đổi. Hãy thử lại.");
    return json({ id: site.id, domain });
  }
  if (path === "/v1/admin/sites/" + domain + "/backup" && request.method === "GET") {
    if (!site) return error(404, "Website not found");
    return json(await siteSnapshot(site, env));
  }
  if (path === "/v1/admin/sites/" + domain + "/restore" && request.method === "POST") {
    if (site) return error(409, "Website already exists");
    const backup = await jsonBody(request, 131072);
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
      const config = await unseal(restored.sealed_config, restored.id, await installationSecret(env, "SITE_CONFIG_KEY"));
      if (config.recording?.storage && isBackupBucket(env, config.recording.storage.bucket)) {
        return error(409, "Kho R2 sao lưu được dành riêng.");
      }
      delete config.setup;
      const sealed = await seal(config, restored.id, await installationSecret(env, "SITE_CONFIG_KEY"));
      const ids = JSON.stringify(siteSFUs(restored, config).map(entry => entry.appId));
      await env.DB.prepare(`INSERT INTO sites
        (id, domain, app_id, r2_namespace, sealed_config, credential_hash, enabled, revision, registered_on, expires_on, sfu_app_ids)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(restored.id, domain, restored.app_id, restored.r2_namespace,
        sealed, restored.credential_hash, restored.enabled, restored.revision,
        restored.registered_on ?? null, restored.expires_on ?? null, ids).run();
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
    const sfus = siteSFUs(site, config).map(({ appId, enabled, weight }) => ({ appId, enabled, weight }));
    const assigned = await assignedRecorders(env, site);
    const origin = new URL(request.url).origin;
    return json({ id: site.id, domain, enabled: !!site.enabled, connected: !!site.credential_hash, revision: site.revision,
      appId: sfus[0]?.appId ?? null, sfus, registeredOn: site.registered_on, expiresOn: site.expires_on, expired: expired(site),
      connection: { origin, enrollment: origin + "/v1/enroll", config: origin + "/v1/config" },
      version: { installed: site.installed_version, lastSeen: site.last_seen_at, requested: site.requested_version,
        error: site.update_error, release: await latestRelease(env) ?? null },
      recording: publicRecording(config.recording), recorderIds: assigned.map(node => node.id),
      allocation: config.allocation ?? { sfuRoundRobin: true, recorderRoundRobin: false },
      backup: config.backup ?? defaultBackup, storage: { backupBucket: env.BACKUP_BUCKET_NAME ?? null,
        secondaryBackupBucket: env.BACKUPS_SECONDARY ? env.BACKUP_SECONDARY_BUCKET_NAME ?? "Kho thứ hai" : null } });
  }
  if (!["PUT", "POST"].includes(request.method)) return error(405, "Method not allowed");
  if (request.method === "POST" && site) return error(409, "Tên miền đã được đăng ký.");
  const input = await jsonBody(request, 32768);
  if (input.revision !== undefined && input.revision !== site?.revision) {
    return error(409, "Website đã được thay đổi. Hãy mở lại chi tiết rồi thử lại.");
  }
  const configKey = await installationSecret(env, "SITE_CONFIG_KEY");
  const saved = site && await unseal(site.sealed_config, site.id, configKey);
  const sfus = readSFUs(input, saved ? siteSFUs(site, saved) : [], site);
  if (sfus === false) return error(409, "Tạm dừng Live và xác nhận thay SFU chính trước khi thay hoặc xóa cấu hình.");
  const previousNodes = site ? await assignedRecorders(env, site) : [];
  const assignments = await recorderIds(input.recorderIds, previousNodes, env);
  if (!assignments) return error(400, "Chỉ chọn tối đa 8 máy ghi có trong mục Cài đặt.");
  if (site?.enabled && previousNodes.some(node => !assignments.includes(node.id))) {
    return error(409, "Tạm dừng Live và kết thúc lượt ghi trước khi gỡ máy ghi.");
  }
  const recording = input.recording === undefined ? (saved?.recording ?? defaultRecording) :
    readRecording(input, saved?.recording, assignments.length > 0);
  const allocation = input.allocation ?? saved?.allocation ?? { sfuRoundRobin: true, recorderRoundRobin: false };
  if (typeof allocation.sfuRoundRobin !== "boolean" || typeof allocation.recorderRoundRobin !== "boolean") {
    return error(400, "Chọn chế độ quay vòng cho website.");
  }
  const backup = input.backup === undefined ? (saved?.backup ?? defaultBackup) : readBackup(input.backup);
  const registeredOn = input.registeredOn ?? (site ? site.registered_on : localDate());
  const expiresOn = input.expiresOn === undefined ? (site?.expires_on ?? null) : (input.expiresOn === "" ? null : input.expiresOn);
  if ((registeredOn !== null && !validDate(registeredOn)) ||
      (expiresOn !== null && (!validDate(expiresOn) || (registeredOn && expiresOn < registeredOn)))) {
    return error(400, "Ngày hết hạn phải bằng hoặc sau ngày đăng ký.");
  }
  if (!sfus || !recording || !backup ||
      (input.enabled !== undefined && typeof input.enabled !== "boolean")) return error(400, "Invalid site configuration");
  if (recording.mode === "cloudflare" && !assignments.length && !recording.recorders?.length && !recording.recorder) {
    return error(400, "Chọn ít nhất một máy ghi cho chế độ Cloudflare.");
  }
  const savedRecorders = saved?.recording?.recorders ?? (saved?.recording?.recorder ? [saved.recording.recorder] : []);
  const nextRecorders = recording.recorders ?? (recording.recorder ? [recording.recorder] : []);
  if (site?.enabled && savedRecorders.some(node => !nextRecorders.some(entry => entry.origin === node.origin))) {
    return error(409, "Tạm dừng Live trước khi gỡ hoặc thay máy ghi Cloudflare.");
  }
  if (recording.storage && isBackupBucket(env, recording.storage.bucket)) {
    return error(409, "Kho R2 sao lưu trung tâm được dành riêng, hãy chọn bucket video khác.");
  }
  const id = site?.id ?? crypto.randomUUID().replaceAll("-", "");
  const appId = sfus[0]?.appId ?? ("pending-" + id);
  const appIds = JSON.stringify(sfus.map(entry => entry.appId));
  const sealed = await seal({ appSecret: sfus[0]?.appSecret ?? null, sfus, recording, backup,
    allocation: { sfuRoundRobin: allocation.sfuRoundRobin, recorderRoundRobin: allocation.recorderRoundRobin }, setup: saved?.setup },
    id, configKey);
  const bucket = recording.storage ? recording.storage.account + "/" + recording.storage.bucket : null;
  const enabled = input.enabled === undefined ? (site?.enabled ?? 1) : Number(input.enabled);
  try {
    if (site) {
      const update = env.DB.prepare(`UPDATE sites SET app_id = ?, sfu_app_ids = ?, sealed_config = ?, r2_namespace = ?, enabled = ?,
        registered_on = ?, expires_on = ?, revision = revision + 1 WHERE id = ? AND revision = ?`)
        .bind(appId, appIds, sealed, bucket, enabled, registeredOn, expiresOn, id, site.revision);
      const [changed] = await env.DB.batch([update, ...replaceRecorderAssignments(env, id, assignments, sealed)]);
      if (!changed.meta.changes) return error(409, "Website configuration changed; retry with current settings");
    } else {
      const insert = env.DB.prepare(`INSERT INTO sites (id, domain, app_id, sfu_app_ids, r2_namespace, sealed_config, enabled, registered_on, expires_on)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, domain, appId, appIds, bucket, sealed, enabled, registeredOn, expiresOn);
      await env.DB.batch([insert, ...replaceRecorderAssignments(env, id, assignments, sealed)]);
    }
  } catch (cause) {
    if (String(cause).includes("UNIQUE constraint")) return error(409, "Domain, SFU application or R2 bucket already assigned");
    throw cause;
  }
  return json({ id, domain, appId: sfus[0]?.appId ?? null, registeredOn, expiresOn }, site ? 200 : 201);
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
      redirect: "manual", signal: AbortSignal.timeout(8000), headers: { "Cache-Control": "no-cache" },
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
  if (!sfuAllowed(request.method, session, operation)) return error(405, "Method not allowed");
  const config = await unseal(site.sealed_config, site.id, await installationSecret(env, "SITE_CONFIG_KEY"));
  const provider = (await sfuPool(env, site, config)).find(entry => entry.appId === app);
  if (!provider) return error(403, "SFU application belongs to a different website");
  if (session === "new" && !provider.enabled) return error(403, "SFU is disabled for new sessions");
  const headers = { Authorization: "Bearer " + provider.appSecret, "Content-Type": "application/json" };
  const body = request.method === "GET" ? undefined : await limitedBody(request, 2 << 20);
  const path = "apps/" + app + "/sessions/" + session + (operation ? "/" + operation : "");
  const response = await outbound("https://rtc.live.cloudflare.com/v1/" + path, {
    method: request.method, headers, body: body?.length ? body : undefined, redirect: "manual", signal: AbortSignal.timeout(16000),
  });
  if (response.status >= 300 && response.status < 400) return error(502, "Service unavailable");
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
      await env.DB.prepare("SELECT id, sfu_app_ids FROM sites LIMIT 1").first();
      return json({ status: "ok" });
    }
    if (path === "/v1/admin/release" || path === "/v1/admin/backup-stores" || path === "/v1/admin/sites" || path.startsWith("/v1/admin/sites/") ||
        path === "/v1/admin/native-recorders" || path.startsWith("/v1/admin/native-recorders/") ||
        path === "/v1/admin/recorders" || path.startsWith("/v1/admin/recorders/") ||
        path === "/v1/admin/sfus" || path.startsWith("/v1/admin/sfus/")) return await admin(request, env, path, outbound);
    if (path === "/v1/admin/setup" || path.startsWith("/v1/admin/session/") ||
        path === "/v1/admin/accounts" || path.startsWith("/v1/admin/accounts/")) {
      return await accounts(request, env, path);
    }
    if (path === "/v1/enroll" && request.method === "POST") return await enroll(request, env, outbound);
    const match = sessionPath.exec(path);
    const isConfig = path === "/v1/config" && ["GET", "POST"].includes(request.method);
    const isHeartbeat = path === "/v1/client-status" && request.method === "POST";
    const isMetrics = path === "/v1/sfu-metrics" && request.method === "POST";
    const isRecorderStatus = path === "/v1/native-recorder-status" && request.method === "POST";
    const isBackup = path === "/v1/site-backups" || path.startsWith("/v1/site-backups/");
    if (!(match || isConfig || isBackup || isHeartbeat || isMetrics || isRecorderStatus)) return error(404, "Not found");
    const token = bearer(request);
    const id = request.headers.get("X-Meet-Site") ?? "";
    if (!token || !/^[a-f0-9]{32}$/.test(id)) return error(401, "Website authentication required");
    const site = await getSite(env, "id", id);
    if (!site || !equal(site.credential_hash, await hash(token))) return error(401, "Website authentication failed");
    if (match) return await sfu(request, match, site, env, outbound);
    if (isMetrics) return await readSiteMetrics(request, env, site);
    if (isRecorderStatus) return await reportNativeRecorderStatus(request, env, site);
    if (isBackup) return await uploadBackup(request, env, site, path.split("/").slice(3));
    if (isHeartbeat) {
      const { version, updateError } = await jsonBody(request, 1024);
      if (typeof version !== "string" || !versionPattern.test(version) ||
          (updateError !== undefined && !["busy", "failed", "release"].includes(updateError))) {
        return error(400, "Invalid website version status");
      }
      await env.DB.prepare(`UPDATE sites SET installed_version = ?, last_seen_at = ?, update_error = ?,
        requested_version = CASE WHEN requested_version = ? THEN NULL ELSE requested_version END
        WHERE id = ?`).bind(version, Math.floor(Date.now() / 1000), updateError ?? null, version, site.id).run();
      return json({ ok: true });
    }
    const key = await installationSecret(env, "SITE_CONFIG_KEY");
    const config = await unseal(site.sealed_config, site.id, key);
    if (request.method === "POST") {
      const { setupCode } = await jsonBody(request, 512);
      if (!site.enabled || expired(site) || typeof setupCode !== "string" || !credentialPattern.test(setupCode) ||
          !config.setup || config.setup.expiresAt <= Date.now() / 1000 ||
          !equal(config.setup.digest, await hash(setupCode))) {
        return error(403, "Mã website không hợp lệ hoặc đã hết hạn.");
      }
      delete config.setup;
      if (!await saveSetupCode(env, site, config, key)) return error(409, "Website vừa thay đổi. Hãy thử lại.");
      return json({ verified: true });
    }
    const local = request.headers.get("X-Meet-Config") === "local-v1";
    const sfus = (await sfuPool(env, site, config)).map(({ appId, appSecret, weight, enabled, monthlyLimitGB, maxRooms }) =>
      local ? { appId, appSecret, weight, enabled, monthlyLimitGB, maxRooms } : { appId, weight, enabled });
    const latest = site.requested_version ? await latestRelease(env) : null;
    const live = !!site.enabled && !expired(site);
    const recording = await resolveRecording(env, site, config.recording, await assignedRecorders(env, site));
    const settings = { id: site.id, domain: site.domain, enabled: live && !!sfus[0]?.enabled,
      liveEnabled: live && siteSFUs(site, config).some(entry => entry.enabled), revision: site.revision,
      appId: site.app_id, sfus, expiresOn: site.expires_on,
      recording: { ...recording, allowed: recording.mode !== "none" },
      ...(local ? { allocation: config.allocation ?? { sfuRoundRobin: true, recorderRoundRobin: false },
        nativeRecorders: await nativeRecorderConfig(env, site.id) } : {}),
      backup: (await backupSchedule(env, site)) ? { automatic: false, intervalHours: 24 } : config.backup ?? defaultBackup,
      backupRequestedAt: site.backup_requested_at,
      update: latest?.version === site.requested_version ? latest : null };
    if (!local) return json(settings);
    const body = JSON.stringify(settings);
    const etag = '"' + await hash(body) + '"';
    const headers = { ETag: etag, "Cache-Control": "private, no-store", "Content-Type": "application/json" };
    if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
    return new Response(body, { headers });
  } catch (cause) {
    if (cause instanceof SyntaxError) return error(400, "Invalid JSON");
    if (cause instanceof RangeError) return error(413, "Request body too large");
    console.error("Meet API request failed", cause?.name ?? "Error");
    return error(502, "Service unavailable");
  }
}

export default {
  fetch(request, env) { return handle(request, env); },
  async scheduled(event, env) {
    await Promise.all([scheduledSiteBackups(env, new Date(event.scheduledTime)), checkDueSFUs(env)]);
    if (new Date(event.scheduledTime).getUTCMinutes() % 30 === 0) await Promise.all([scheduledBackups(env), sweepAccounts(env)]);
  },
};
