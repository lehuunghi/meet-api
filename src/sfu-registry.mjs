import { error, json, jsonBody } from "./http.mjs";
import { identifierPattern, installationSecret, normalizeDomain, seal, unseal } from "./security.mjs";
import { siteSFUs } from "./site-config.mjs";
import { clearCheck, nowSeconds, probeConnection, storeCheck } from "./resource-checks.mjs";

const interval = 86400;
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

async function testSFU(env, appId, outbound) {
  const [site, row] = await Promise.all([owner(env, appId),
    env.DB.prepare("SELECT * FROM sfu_registry WHERE app_id = ?").bind(appId).first()]);
  const key = await installationSecret(env, "SITE_CONFIG_KEY");
  const config = await storedProvider(env, appId, site, row, key);
  if (!config) return null;
  const result = await probeConnection(outbound, `https://rtc.live.cloudflare.com/v1/apps/${appId}/sessions/new`,
    config.appSecret, {}, response => response?.sessionId && !response.errorCode ? {} : null);
  const currentSite = await owner(env, appId);
  const currentRow = await env.DB.prepare("SELECT * FROM sfu_registry WHERE app_id = ?").bind(appId).first();
  const current = await storedProvider(env, appId, currentSite, currentRow, key);
  if (current?.appSecret === config.appSecret) return storeCheck(env, "sfu", appId, result);
  return null;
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
      ORDER BY inventory.app_id LIMIT 101`).bind(month(), nowSeconds() - 600, after, q, q, q).all();
    return json({ items: results.slice(0, 100), next: results.length > 100 ? results[99].appId : null });
  }
  if (extra || !appPattern.test(appId ?? "")) return error(404, "Không tìm thấy SFU.");
  if (operation === "check" && request.method === "POST") {
    const result = await testSFU(env, appId, outbound);
    return result ? json(result) : error(404, "SFU không còn hoặc vừa thay đổi.");
  }
  if (operation) return error(404, "Không tìm thấy chức năng.");
  if (request.method === "DELETE") return deleteSFU(env, appId);
  if (request.method !== "PUT") return error(405, "Thao tác không hợp lệ.");
  return updateSFU(request, env, appId);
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
  if (site.enabled) return error(409, "Kết thúc lớp và tạm dừng Live của " + site.domain + " trước khi xóa SFU.");
  const key = await installationSecret(env, "SITE_CONFIG_KEY");
  const config = await unseal(site.sealed_config, site.id, key);
  const pool = siteSFUs(site, config).filter(provider => provider.appId !== appId);
  config.sfus = pool;
  config.appSecret = pool[0]?.appSecret ?? null;
  const sealed = await seal(config, site.id, key);
  const [changed] = await env.DB.batch([
    env.DB.prepare(`UPDATE sites SET sealed_config = ?, app_id = ?, sfu_app_ids = ?, revision = revision + 1
      WHERE id = ? AND revision = ? AND enabled = 0 AND NOT EXISTS (SELECT 1 FROM site_deletions WHERE site_id = ?)
      AND NOT EXISTS (SELECT 1 FROM sfu_site_metrics WHERE site_id = ? AND active_rooms > 0 AND reported_at > ?)`)
      .bind(sealed, pool[0]?.appId ?? "pending-" + site.id, JSON.stringify(pool.map(provider => provider.appId)),
        site.id, site.revision, site.id, site.id, nowSeconds() - 900),
    env.DB.prepare(`DELETE FROM sfu_registry WHERE app_id = ? AND EXISTS
      (SELECT 1 FROM sites WHERE id = ? AND sealed_config = ?)`).bind(appId, site.id, sealed),
  ]);
  if (!changed.meta.changes) return error(409, "SFU còn lớp hoạt động hoặc website vừa thay đổi. Kiểm tra trước khi thử lại.");
  await clearCheck(env, "sfu", appId).run();
  return json({ deleted: true });
}

async function updateSFU(request, env, appId) {
  const { name, appSecret, domain, weight, enabled, monthlyLimitGB, maxRooms } = await jsonBody(request, 4096);
  if (typeof name !== "string" || !name.trim() || name.length > 100 || typeof appSecret !== "string" ||
      appSecret.length > 1024 || /[\s\x00-\x1f]/.test(appSecret) || typeof domain !== "string" ||
      (domain && domain !== normalizeDomain(domain)) || !Number.isInteger(weight) || weight < 1 || weight > 100 ||
      typeof enabled !== "boolean" || !Number.isInteger(monthlyLimitGB) || monthlyLimitGB < 1 || monthlyLimitGB > 1000000 ||
      !Number.isInteger(maxRooms) || maxRooms < 0 || maxRooms > 10000) return error(400, "Kiểm tra dữ liệu SFU.");
  const [oldSite, registered] = await Promise.all([owner(env, appId),
    env.DB.prepare("SELECT * FROM sfu_registry WHERE app_id = ?").bind(appId).first()]);
  if (oldSite && domain && domain !== oldSite.domain) return error(409, "Gỡ SFU khỏi website cũ trước khi cấp cho website khác.");
  const target = domain ? oldSite ?? await env.DB.prepare("SELECT * FROM sites WHERE domain = ?").bind(domain).first() : null;
  if (domain && !target) return error(404, "Không tìm thấy website.");
  if (oldSite?.enabled && (!target || appSecret)) return error(409, "Kết thúc lớp và tạm dừng Live trước khi gỡ SFU hoặc thay khóa.");
  const site = oldSite ?? target;
  const key = await installationSecret(env, "SITE_CONFIG_KEY");
  const old = await storedProvider(env, appId, oldSite, registered, key);
  const secret = appSecret || old?.appSecret;
  if (!secret) return error(400, "Nhập App Secret của Cloudflare.");
  const lastDomain = oldSite?.domain ?? old?.lastDomain;
  if (target && lastDomain && target.domain !== lastDomain && secret === old?.appSecret) {
    return error(409, "Đổi App Secret trên Cloudflare và nhập khóa mới trước khi chuyển sang website khác.");
  }
  const provider = { appId, appSecret: secret, weight, enabled, monthlyLimitGB, maxRooms };
  const parked = target ? null : await seal({ ...provider,
    ...(lastDomain && (oldSite || secret === old?.appSecret) ? { lastDomain } : {}) }, "sfu:" + appId, key);
  let changed = null;
  let guard = "1 = 1";
  let args = [];
  if (site) {
    const config = await unseal(site.sealed_config, site.id, key);
    const pool = siteSFUs(site, config);
    const next = !target ? pool.filter(entry => entry.appId !== appId) :
      oldSite ? pool.map(entry => entry.appId === appId ? provider : entry) : [...pool, provider];
    if (next.length > 12) return error(409, "Website đã có tối đa 12 ứng dụng SFU.");
    config.sfus = next;
    config.appSecret = next[0]?.appSecret ?? null;
    const sealed = await seal(config, site.id, key);
    changed = env.DB.prepare(`UPDATE sites SET sealed_config = ?, app_id = ?, sfu_app_ids = ?, revision = revision + 1
      WHERE id = ? AND revision = ? AND NOT EXISTS (SELECT 1 FROM site_deletions WHERE site_id = ?)`)
      .bind(sealed, next[0]?.appId ?? "pending-" + site.id, JSON.stringify(next.map(entry => entry.appId)), site.id, site.revision, site.id);
    guard = "EXISTS (SELECT 1 FROM sites WHERE id = ? AND sealed_config = ?)";
    args = [site.id, sealed];
  }
  try {
    const save = env.DB.prepare(`INSERT INTO sfu_registry(app_id, name, parked_secret, weight, enabled, monthly_gb, room_limit)
      SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${guard}
      ON CONFLICT(app_id) DO UPDATE SET name = excluded.name, parked_secret = excluded.parked_secret,
        weight = excluded.weight, enabled = excluded.enabled, monthly_gb = excluded.monthly_gb, room_limit = excluded.room_limit`)
      .bind(appId, name.trim(), parked, weight, Number(enabled), monthlyLimitGB, maxRooms, ...args);
    if (changed) {
      const [result] = await env.DB.batch([changed, save]);
      if (!result.meta.changes) return error(409, "Website vừa thay đổi. Hãy thử lại.");
    } else await save.run();
  } catch (cause) {
    if (String(cause).includes("UNIQUE constraint")) return error(409, "Ứng dụng đang được cấp cho website khác.");
    throw cause;
  }
  if (appSecret) await clearCheck(env, "sfu", appId).run();
  return json({ appId, domain });
}

export async function readSiteMetrics(request, env, site) {
  const { month: period, usage, active } = await jsonBody(request, 16384);
  const valid = value => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length <= 40 &&
    Object.entries(value).every(([id, n]) => identifierPattern.test(id) && Number.isSafeInteger(n) && n >= 0);
  if (period !== month() || !valid(usage) || !valid(active)) return error(400, "Báo cáo SFU chưa hợp lệ.");
  const { results } = await env.DB.prepare("SELECT app_id FROM site_sfu_apps WHERE site_id = ?").bind(site.id).all();
  const seen = nowSeconds();
  if (results.length) await env.DB.batch(results.map(({ app_id }) => env.DB.prepare(`INSERT INTO sfu_site_metrics
    (site_id, app_id, month, used_bytes, active_rooms, reported_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(site_id, app_id) DO UPDATE SET month = excluded.month,
      used_bytes = CASE WHEN month = excluded.month THEN MAX(used_bytes, excluded.used_bytes) ELSE excluded.used_bytes END,
      active_rooms = excluded.active_rooms, reported_at = excluded.reported_at`).bind(site.id, app_id, period,
    Object.hasOwn(usage, app_id) ? usage[app_id] : 0, Object.hasOwn(active, app_id) ? active[app_id] : 0, seen)));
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
