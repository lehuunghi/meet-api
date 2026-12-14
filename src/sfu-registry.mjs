import { error, json, jsonBody } from "./http.mjs";
import { identifierPattern, installationSecret, normalizeDomain, seal, unseal } from "./security.mjs";
import { siteSFUs } from "./site-config.mjs";
import { clearCheck, nowSeconds, probeConnection, storeCheck } from "./resource-checks.mjs";

const interval = 86400;
const freshReport = 600;
const recentActivity = 900;
const appPattern = /^(?!pending-)[a-zA-Z0-9_-]{1,128}$/;
const month = () => new Date().toISOString().slice(0, 7);
const registryQuery = `WITH inventory AS (SELECT app_id FROM sfu_registry UNION SELECT app_id FROM site_sfu_apps WHERE app_id NOT LIKE 'pending-%')
  SELECT inventory.app_id AS appId, COALESCE(r.name, inventory.app_id) AS name, s.domain, s.revision,
    r.room_limit AS roomLimit, r.monthly_gb AS monthlyLimitGB, r.weight, r.enabled, c.state, c.checked_at AS checkedAt,
    CASE WHEN m.month = ? THEN m.used_bytes END AS usedBytes,
    CASE WHEN m.reported_at >= ? THEN m.active_rooms END AS activeRooms, m.reported_at AS reportedAt
  FROM inventory LEFT JOIN sfu_registry r ON r.app_id = inventory.app_id
  LEFT JOIN site_sfu_apps a ON a.app_id = inventory.app_id LEFT JOIN sites s ON s.id = a.site_id
  LEFT JOIN resource_checks c ON c.kind = 'sfu' AND c.resource_id = inventory.app_id
  LEFT JOIN sfu_site_metrics m ON m.app_id = inventory.app_id AND m.site_id = s.id`;

async function owner(env, appId) {
  return env.DB.prepare("SELECT s.* FROM sites s JOIN site_sfu_apps a ON a.site_id = s.id WHERE a.app_id = ?").bind(appId).first();
}

async function storedProvider(env, appId, site, registered, key) {
  if (site) {
    const config = await unseal(site.sealed_config, site.id, key);
    return siteSFUs(site, config).find(provider => provider.appId === appId);
  }
  if (registered?.parked_secret) return unseal(registered.parked_secret, "sfu:" + appId, key);
}

async function probeSFUApp(outbound, appId, secret) {
  const result = await probeConnection(outbound, `https://rtc.live.cloudflare.com/v1/apps/${appId}/sessions/new`,
    secret, undefined, data => typeof data?.sessionId === "string" && data.sessionId.trim() && !data.errorCode ? {} : null);
  return result.reason === "invalid_response" ? { ...result, state: "retry" } : result;
}

async function testSFU(env, appId, outbound, manual = false) {
  const [site, row] = await Promise.all([owner(env, appId),
    env.DB.prepare("SELECT * FROM sfu_registry WHERE app_id = ?").bind(appId).first()]);
  const key = await installationSecret(env, "SITE_CONFIG_KEY");
  const config = await storedProvider(env, appId, site, row, key);
  if (!config) return null;
  const result = await probeSFUApp(outbound, appId, config.appSecret);
  const currentSite = await owner(env, appId);
  const currentRow = await env.DB.prepare("SELECT * FROM sfu_registry WHERE app_id = ?").bind(appId).first();
  const current = await storedProvider(env, appId, currentSite, currentRow, key);
  if (current?.appSecret !== config.appSecret) return null;
  // A transient manual check reports the current attempt without advancing the automatic failure count.
  if (manual && result.state === "retry") return { ...result, checked_at: nowSeconds() };
  const saved = await storeCheck(env, "sfu", appId, result);
  return { ...saved, ...result };
}

export async function sfuPool(env, site, config) {
  const entries = siteSFUs(site, config);
  if (!entries.length) return entries;
  const { results } = await env.DB.prepare(`SELECT a.app_id, r.monthly_gb, r.room_limit, c.state
    FROM site_sfu_apps a LEFT JOIN sfu_registry r ON a.app_id = r.app_id
    LEFT JOIN resource_checks c ON c.kind = 'sfu' AND c.resource_id = a.app_id WHERE a.site_id = ?`).bind(site.id).all();
  const metadata = new Map(results.map(row => [row.app_id, row]));
  return entries.map(provider => {
    const row = metadata.get(provider.appId);
    return { ...provider, enabled: provider.enabled && row?.state !== "offline",
      monthlyLimitGB: row?.monthly_gb ?? provider.monthlyLimitGB ?? 1000,
      maxRooms: row?.room_limit ?? provider.maxRooms ?? 0 };
  });
}

export async function manageSFUs(request, env, path, person, outbound) {
  if (person.role !== "admin") return error(403, "Chỉ quản trị viên có thể quản lý Cloudflare SFU.");
  const base = "/v1/admin/sfus";
  const [appId, operation, extra] = path.slice(base.length + 1).split("/");
  if (path === base && request.method === "GET") {
    const params = new URL(request.url).searchParams;
    const after = params.get("after") ?? "";
    const q = (params.get("q") ?? "").trim().toLowerCase().slice(0, 253);
    const { results } = await env.DB.prepare(registryQuery + ` WHERE inventory.app_id > ? AND
      (instr(lower(COALESCE(r.name, inventory.app_id)), ?) > 0 OR instr(lower(inventory.app_id), ?) > 0 OR instr(s.domain, ?) > 0)
      ORDER BY inventory.app_id LIMIT 101`).bind(month(), nowSeconds() - freshReport, after, q, q, q).all();
    return json({ items: results.slice(0, 100), next: results.length > 100 ? results[99].appId : null });
  }
  if (extra || !appPattern.test(appId ?? "")) return error(404, "Không tìm thấy SFU.");
  if (operation === "check" && request.method === "POST") {
    const result = await testSFU(env, appId, outbound, true);
    return result ? json(result) : error(404, "SFU không còn hoặc vừa thay đổi.");
  }
  if (operation) return error(404, "Không tìm thấy chức năng.");
  if (request.method === "DELETE") return deleteSFU(env, appId);
  if (request.method !== "PUT") return error(405, "Thao tác không hợp lệ.");
  return updateSFU(request, env, appId, outbound);
}

function affectedApps(site, pool, appId, removing) {
  // Older clients use a different internal ID for the first provider in the list.
  return removing && site.app_id === appId ? pool.map(provider => provider.appId) : [appId];
}

async function activityConflict(env, site, apps) {
  if (!apps.length) return null;
  const { results } = await env.DB.prepare(`SELECT m.active_rooms, m.reported_at
    FROM json_each(?) a LEFT JOIN sfu_site_metrics m ON m.app_id = a.value AND m.site_id = ?`)
    .bind(JSON.stringify(apps), site.id).all();
  const now = nowSeconds();
  if (results.some(report => report.active_rooms > 0 && report.reported_at >= now - recentActivity)) {
    return error(409, "Còn lớp hoặc phòng chờ đang dùng SFU bị ảnh hưởng. Hãy kết thúc lớp và chờ website cập nhật số lớp.");
  }
  if (site.enabled && site.credential_hash &&
      results.some(report => !report.reported_at || report.reported_at < now - freshReport)) {
    return error(409, "Chưa có báo cáo số lớp mới từ " + site.domain + ". Hãy kiểm tra kết nối website rồi thử lại.");
  }
  return null;
}

async function changeSiteSFUs(env, site, config, pool, key, apps, replacement) {
  config.sfus = pool;
  config.appSecret = pool[0]?.appSecret ?? null;
  const sealed = await seal(config, site.id, key);
  const sql = `UPDATE sites SET sealed_config = ?, app_id = ?, sfu_app_ids = ?, revision = revision + 1
    WHERE id = ? AND revision = ? AND NOT EXISTS (SELECT 1 FROM site_deletions WHERE site_id = sites.id)
    AND NOT EXISTS (
      SELECT 1 FROM json_each(?) a LEFT JOIN sfu_site_metrics m ON m.app_id = a.value AND m.site_id = sites.id
      WHERE (m.active_rooms > 0 AND m.reported_at >= ?)
        OR (sites.enabled = 1 AND sites.credential_hash IS NOT NULL AND COALESCE(m.reported_at, 0) < ?)
    )
    AND (? IS NULL OR (NOT EXISTS (SELECT 1 FROM sfu_registry WHERE app_id = ?)
      AND NOT EXISTS (SELECT 1 FROM site_sfu_apps WHERE app_id = ?)))
    AND (? IS NULL OR EXISTS (SELECT 1 FROM sfu_registry r WHERE r.app_id = ? AND r.parked_secret IS ?
      AND NOT EXISTS (SELECT 1 FROM site_sfu_apps WHERE app_id = r.app_id)))`;
  const now = nowSeconds();
  const newId = replacement?.newId ?? null;
  const parked = replacement?.parked;
  const statement = env.DB.prepare(sql).bind(sealed, pool[0]?.appId ?? "pending-" + site.id,
    JSON.stringify(pool.map(provider => provider.appId)), site.id, site.revision,
    JSON.stringify(apps), now - recentActivity, now - freshReport, newId, newId, newId,
    parked?.app_id ?? null, parked?.app_id ?? null, parked?.parked_secret ?? null);
  return { statement, guard: "EXISTS (SELECT 1 FROM sites WHERE id = ? AND sealed_config = ?)", args: [site.id, sealed] };
}

async function deleteSFU(env, appId) {
  const site = await owner(env, appId);
  const remove = env.DB.prepare(`DELETE FROM sfu_registry WHERE app_id = ?
    AND NOT EXISTS (SELECT 1 FROM site_sfu_apps WHERE app_id = ?)`).bind(appId, appId);
  if (!site) {
    const removed = await remove.run();
    if (removed.meta.changes) await clearCheck(env, "sfu", appId).run();
    return removed.meta.changes ? json({ deleted: true }) : error(409, "SFU không còn hoặc vừa được cấp cho website.");
  }
  const key = await installationSecret(env, "SITE_CONFIG_KEY");
  const config = await unseal(site.sealed_config, site.id, key);
  const pool = siteSFUs(site, config);
  const apps = affectedApps(site, pool, appId, true);
  const conflict = await activityConflict(env, site, apps);
  if (conflict) return conflict;
  const change = await changeSiteSFUs(env, site, config, pool.filter(provider => provider.appId !== appId), key, apps);
  const [changed] = await env.DB.batch([
    change.statement,
    env.DB.prepare(`DELETE FROM sfu_registry WHERE app_id = ? AND ${change.guard}`).bind(appId, ...change.args),
    env.DB.prepare(`DELETE FROM resource_checks WHERE kind = 'sfu' AND resource_id = ? AND ${change.guard}`).bind(appId, ...change.args),
  ]);
  if (!changed.meta.changes) return (await activityConflict(env, site, apps)) ?? error(409, "Website vừa thay đổi. Hãy thử lại.");
  return json({ deleted: true });
}

async function updateSFU(request, env, appId, outbound) {
  const { appId: newId = appId, name, appSecret, domain, weight, enabled, monthlyLimitGB, maxRooms } = await jsonBody(request, 4096);
  if (typeof newId !== "string" || !appPattern.test(newId) ||
      typeof name !== "string" || !name.trim() || name.length > 100 || typeof appSecret !== "string" ||
      appSecret.length > 1024 || /[\s\x00-\x1f]/.test(appSecret) || typeof domain !== "string" ||
      (domain && domain !== normalizeDomain(domain)) || !Number.isInteger(weight) || weight < 1 || weight > 100 ||
      typeof enabled !== "boolean" || !Number.isInteger(monthlyLimitGB) || monthlyLimitGB < 1 || monthlyLimitGB > 1000000 ||
      !Number.isInteger(maxRooms) || maxRooms < 0 || maxRooms > 10000) return error(400, "Kiểm tra dữ liệu SFU.");
  const [oldSite, registered] = await Promise.all([owner(env, appId),
    env.DB.prepare("SELECT * FROM sfu_registry WHERE app_id = ?").bind(appId).first()]);
  const replacing = newId !== appId;
  if (replacing) {
    if (!oldSite && !registered) return error(404, "Không tìm thấy SFU cần đổi App ID.");
    if (!appSecret) return error(400, "Nhập App Secret của App ID mới.");
    const [assigned, registeredNew] = await Promise.all([owner(env, newId),
      env.DB.prepare("SELECT app_id FROM sfu_registry WHERE app_id = ?").bind(newId).first()]);
    if (assigned || registeredNew) return error(409, "App ID mới đã có trong Meet API.");
  }
  if (oldSite && domain && domain !== oldSite.domain) return error(409, "Gỡ SFU khỏi website cũ trước khi cấp cho website khác.");
  const target = domain ? oldSite ?? await env.DB.prepare("SELECT * FROM sites WHERE domain = ?").bind(domain).first() : null;
  if (domain && !target) return error(404, "Không tìm thấy website.");
  const site = oldSite ?? target;
  const key = await installationSecret(env, "SITE_CONFIG_KEY");
  const old = await storedProvider(env, appId, oldSite, registered, key);
  const secret = appSecret || old?.appSecret;
  if (!secret) return error(400, "Nhập App Secret của Cloudflare.");
  const lastDomain = oldSite?.domain ?? old?.lastDomain;
  if (target && lastDomain && target.domain !== lastDomain && secret === old?.appSecret) {
    return error(409, "Đổi App Secret trên Cloudflare và nhập khóa mới trước khi chuyển sang website khác.");
  }
  const provider = { appId: newId, appSecret: secret, weight, enabled, monthlyLimitGB, maxRooms };
  const parked = target ? null : await seal({ ...provider,
    ...(!replacing && lastDomain && (oldSite || secret === old?.appSecret) ? { lastDomain } : {}) }, "sfu:" + newId, key);
  let change;
  let apps = [];
  if (site) {
    const config = await unseal(site.sealed_config, site.id, key);
    const pool = siteSFUs(site, config);
    const next = !target ? pool.filter(entry => entry.appId !== appId) :
      oldSite ? pool.map(entry => entry.appId === appId ? provider : entry) : [...pool, provider];
    if (next.length > 12) return error(409, "Website đã có tối đa 12 ứng dụng SFU.");
    if (oldSite && (!target || replacing || secret !== old?.appSecret)) {
      apps = affectedApps(site, pool, appId, !target);
      const conflict = await activityConflict(env, site, apps);
      if (conflict) return conflict;
    }
    change = await changeSiteSFUs(env, site, config, next, key, apps,
      replacing ? { newId, parked: oldSite ? null : registered } : null);
  }
  // A same-ID settings edit need not open a test session.
  if (replacing) {
    const result = await probeSFUApp(outbound, newId, secret);
    if (result.state !== "online") return error(result.state === "retry" ? 503 : 400,
      "Chưa kết nối được App ID mới với App Secret đã nhập" + (result.httpStatus ? " (HTTP " + result.httpStatus + ")." : "."));
  }
  try {
    if (replacing && !site) {
      const rename = env.DB.prepare(`UPDATE sfu_registry SET app_id = ?, name = ?, parked_secret = ?,
        weight = ?, enabled = ?, monthly_gb = ?, room_limit = ?
        WHERE app_id = ? AND parked_secret IS ?
        AND NOT EXISTS (SELECT 1 FROM site_sfu_apps WHERE app_id IN (?, ?))
        AND NOT EXISTS (SELECT 1 FROM sfu_registry WHERE app_id = ?)`)
        .bind(newId, name.trim(), parked, weight, Number(enabled), monthlyLimitGB, maxRooms, appId,
          registered.parked_secret, appId, newId, newId);
      const [changed] = await env.DB.batch([rename, env.DB.prepare(`DELETE FROM resource_checks
        WHERE kind = 'sfu' AND resource_id IN (?, ?) AND EXISTS
        (SELECT 1 FROM sfu_registry WHERE app_id = ? AND parked_secret = ?)`)
        .bind(appId, newId, newId, parked)]);
      if (!changed.meta.changes) return error(409, "SFU hoặc App ID mới vừa thay đổi. Hãy tải lại danh sách.");
    } else {
      const { guard = "NOT EXISTS (SELECT 1 FROM site_sfu_apps WHERE app_id = ?)", args = [appId] } = change ?? {};
      const save = env.DB.prepare(`INSERT INTO sfu_registry(app_id, name, parked_secret, weight, enabled, monthly_gb, room_limit)
        SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${guard}
        ON CONFLICT(app_id) DO UPDATE SET name = excluded.name, parked_secret = excluded.parked_secret,
          weight = excluded.weight, enabled = excluded.enabled, monthly_gb = excluded.monthly_gb, room_limit = excluded.room_limit`)
        .bind(newId, name.trim(), parked, weight, Number(enabled), monthlyLimitGB, maxRooms, ...args);
      if (change) {
        const statements = [change.statement, save];
        if (replacing) statements.push(env.DB.prepare(`DELETE FROM sfu_registry WHERE app_id = ? AND ${guard}`).bind(appId, ...args));
        if (appSecret) statements.push(env.DB.prepare(`DELETE FROM resource_checks
          WHERE kind = 'sfu' AND resource_id IN (?, ?) AND ${guard}`).bind(appId, newId, ...args));
        const [result] = await env.DB.batch(statements);
        if (!result.meta.changes) return (await activityConflict(env, site, apps)) ?? error(409, "Website hoặc SFU vừa thay đổi. Hãy thử lại.");
      } else {
        if (!(await save.run()).meta.changes) return error(409, "SFU vừa được cấp cho website. Hãy tải lại danh sách.");
        if (appSecret) await clearCheck(env, "sfu", appId).run();
      }
    }
  } catch (cause) {
    if (String(cause).includes("UNIQUE constraint")) return error(409, "Ứng dụng đang được cấp cho website khác.");
    throw cause;
  }
  return json({ appId: newId, domain });
}

export async function readSiteMetrics(request, env, site) {
  const { month: period, usage, active } = await jsonBody(request, 16384);
  const valid = value => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length <= 40 &&
    Object.entries(value).every(([id, n]) => identifierPattern.test(id) && Number.isSafeInteger(n) && n >= 0);
  if (period !== month() || !valid(usage) || !valid(active)) return error(400, "Báo cáo SFU chưa hợp lệ.");
  const { results } = await env.DB.prepare("SELECT app_id FROM site_sfu_apps WHERE site_id = ?").bind(site.id).all();
  const seen = nowSeconds();
  if (results.length) await env.DB.batch(results.map(({ app_id }) => env.DB.prepare(`INSERT INTO sfu_site_metrics
    (site_id, app_id, month, used_bytes, active_rooms, reported_at)
    SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM site_sfu_apps WHERE site_id = ? AND app_id = ?)
    ON CONFLICT(site_id, app_id) DO UPDATE SET month = excluded.month,
      used_bytes = CASE WHEN month = excluded.month THEN MAX(used_bytes, excluded.used_bytes) ELSE excluded.used_bytes END,
      active_rooms = excluded.active_rooms, reported_at = excluded.reported_at`).bind(site.id, app_id, period,
    Object.hasOwn(usage, app_id) ? usage[app_id] : 0, Object.hasOwn(active, app_id) ? active[app_id] : 0, seen, site.id, app_id)));
  return json({ ok: true });
}

export async function checkDueSFUs(env, outbound = fetch) {
  const { results } = await env.DB.prepare(`SELECT inventory.appId FROM (
    SELECT app_id AS appId FROM sfu_registry UNION SELECT app_id FROM site_sfu_apps WHERE app_id NOT LIKE 'pending-%'
  ) inventory LEFT JOIN resource_checks c ON c.kind = 'sfu' AND c.resource_id = inventory.appId
    WHERE c.checked_at IS NULL OR c.checked_at <= ? OR (c.state = 'retry' AND c.checked_at <= ?)
    ORDER BY COALESCE(c.checked_at, 0), inventory.appId LIMIT 8`).bind(nowSeconds() - interval, nowSeconds() - 300).all();
  await Promise.allSettled(results.map(({ appId }) => testSFU(env, appId, outbound)));
}
