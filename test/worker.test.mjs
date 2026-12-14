import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Script } from "node:vm";
import { handle } from "../src/worker.mjs";
import { hash } from "../src/security.mjs";
import { expired, localDate } from "../src/dates.mjs";
import { checkDueSFUs } from "../src/sfu-registry.mjs";
import { scheduledSiteBackups } from "../src/backups.mjs";

const token = "a".repeat(64);
const other = "b".repeat(64);
const adminToken = "c".repeat(64);
const providerSecret = "private-sfu-secret";

test("only authenticated local clients receive their own media credentials and can revalidate the configuration", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const domain = "school1.edu.vn";
  const { id } = await (await worker.admin(domain, { appId: "alpha", appSecret: providerSecret })).json();
  const headers = { "X-Meet-Config": "local-v1" };
  worker.setProof(await hash(token));
  assert.equal((await worker.enroll(domain, token)).status, 200);
  const legacy = await worker.call("/v1/config", "GET", token, undefined, id);
  assert.ok(!(await legacy.text()).includes(providerSecret));
  const first = await worker.call("/v1/config", "GET", token, undefined, id, headers);
  const tag = first.headers.get("ETag");
  assert.ok(tag);
  const initialSettings = await first.json();
  assert.equal(initialSettings.sfus[0].appSecret, providerSecret);
  assert.equal(initialSettings.recording.allowed, false);
  const conditional = { ...headers, "If-None-Match": tag };
  assert.equal((await worker.call("/v1/config", "GET", other, undefined, id, conditional)).status, 401);
  assert.equal((await worker.call("/v1/config", "GET", token, undefined, id, conditional)).status, 304);
  await worker.admin(domain, { enabled: false });
  const changed = await worker.call("/v1/config", "GET", token, undefined, id, conditional);
  assert.equal(changed.status, 200);
  assert.equal((await changed.json()).liveEnabled, false);
});

function createTestWorker() {
  const sqlite = new DatabaseSync(":memory:");
  for (const name of ["0001_sites.sql", "0002_management.sql", "0003_site_resources.sql", "0004_recorder_registry.sql", "0005_operations.sql", "0006_native_recorders.sql"]) {
    sqlite.exec(readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8"));
  }
  const DB = { prepare(sql) {
    const statement = sqlite.prepare(sql);
    return { bind(...args) {
      return {
        async first() { return statement.get(...args); },
        async all() { return { results: statement.all(...args) }; },
        async run() { return { meta: statement.run(...args) }; },
      };
    }, async first() { return statement.get(); }, async all() { return { results: statement.all() }; } };
  }, async batch(statements) { return Promise.all(statements.map(statement => statement.run())); } };
  const env = { DB, ADMIN_TOKEN: adminToken, SITE_CONFIG_KEY: "d".repeat(64), AUTH_PEPPER: "e".repeat(64) };
  let proof = "";
  let proofStatus = 200;
  let sfuRedirect = false;
  let sfuStatus = 200;
  let sfuReply;
  const calls = [];
  const outbound = async (url, options) => {
    calls.push({ url, options });
    assert.equal(options.redirect, "manual");
    if (url.startsWith("https://school1.edu.vn/") || url.startsWith("https://school2.edu.vn/")) {
      return new Response(proof, { status: proofStatus });
    }
    if (url === "https://node.example.org/capacity") {
      assert.equal(options.headers.Authorization, "Bearer " + token);
      return sfuStatus === 200 ? Response.json({ active: 2, limit: JSON.parse(options.body).limit ?? 4 }) :
        Response.json({}, { status: sfuStatus });
    }
    assert.ok(url.startsWith("https://rtc.live.cloudflare.com/v1/apps/"));
    assert.equal(options.headers.Authorization, "Bearer " + providerSecret);
    if (sfuReply) return sfuReply(url, options);
    if (sfuStatus !== 200) return Response.json({}, { status: sfuStatus });
    if (sfuRedirect) return Response.redirect("https://other.example.org");
    return Response.json({ sessionId: "session1" });
  };
  function call(path, method, auth, body, site = "", headers = {}) {
    return handle(new Request("https://meet.example.org" + path, {
      method,
      headers: { Authorization: "Bearer " + auth, "X-Meet-Site": site, ...headers },
      body: body === undefined || body instanceof Uint8Array ? body : JSON.stringify(body),
    }), env, outbound);
  }
  const admin = (domain, body) => call("/v1/admin/sites/" + domain, "PUT", adminToken, body);
  const enroll = (domain, credential) => call("/v1/enroll", "POST", "", { domain, credential });
  return { sqlite, env, calls, call, admin, enroll,
    setProof(value, status = 200) { proof = value; proofStatus = status; },
    setSFUStatus(status) { sfuStatus = status; },
    setSFUReply(reply) { sfuReply = reply; },
    redirectSFU() { sfuRedirect = true; },
  };
}

test("enrollment proves ownership and keeps SFU credentials central", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const config = { appId: "alpha", appSecret: providerSecret };
  assert.equal((await worker.admin("school1.edu.vn", config)).status, 201);
  assert.equal((await worker.admin("school2.edu.vn", config)).status, 409);
  assert.equal((await worker.enroll("not-registered.edu.vn", token)).status, 404);
  assert.equal(worker.calls.length, 0);
  const proof = await hash(token);
  worker.setProof(proof, 302);
  assert.equal((await worker.enroll("school1.edu.vn", token)).status, 409);
  worker.setProof(proof);
  assert.equal((await worker.enroll("school1.edu.vn", other)).status, 409);
  const result = await worker.enroll("school1.edu.vn", token);
  const { id } = await result.json();
  assert.equal(result.status, 200);
  assert.equal((await worker.enroll("school1.edu.vn", token)).status, 200);
  assert.equal((await worker.enroll("school1.edu.vn", other)).status, 409);
  const persisted = JSON.stringify(worker.sqlite.prepare("SELECT * FROM sites").all());
  assert.ok(!persisted.includes(providerSecret));
  assert.ok(!persisted.includes(token));
  const response = await worker.call("/v1/config", "GET", token, undefined, id);
  assert.equal(response.status, 200);
  assert.ok(!(await response.text()).includes(providerSecret));
});

test("a website code is private, replaces the previous code and is consumed once by its connected VPS", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const first = "school1.edu.vn";
  const second = "school2.edu.vn";
  const { id } = await (await worker.admin(first, {})).json();
  const { id: otherID } = await (await worker.admin(second, {})).json();
  worker.setProof(await hash(token));
  assert.equal((await worker.enroll(first, token)).status, 200);
  worker.setProof(await hash(other));
  assert.equal((await worker.enroll(second, other)).status, 200);

  const issue = () => worker.call("/v1/admin/sites/" + first + "/setup-code", "POST", adminToken);
  const previous = (await (await issue()).json()).code;
  const latest = await issue();
  assert.equal(latest.status, 201);
  const { code, expiresAt } = await latest.json();
  assert.match(code, /^[a-f0-9]{64}$/);
  assert.ok(expiresAt > Date.now() / 1000);
  const config = await worker.call("/v1/config", "GET", token, undefined, id);
  assert.equal((await config.json()).setup, undefined);
  const verify = value => worker.call("/v1/config", "POST", token, { setupCode: value }, id);
  assert.equal((await verify(id)).status, 403);
  assert.equal((await verify(previous)).status, 403);
  assert.equal((await worker.call("/v1/config", "POST", other, { setupCode: code }, otherID)).status, 403);
  const results = await Promise.all([verify(code), verify(code)]);
  assert.equal(results.filter(response => response.status === 200).length, 1);
  assert.equal((await verify(code)).status, 403);
});

test("backup schedules are controlled by Meet API and scoped to each website", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const domain = "school1.edu.vn";
  assert.equal((await worker.admin(domain, { backup: { automatic: true, intervalHours: 0 } })).status, 400);
  const { id } = await (await worker.admin(domain, { backup: { automatic: false, intervalHours: 12 } })).json();
  worker.setProof(await hash(token));
  assert.equal((await worker.enroll(domain, token)).status, 200);
  const get = async () => (await worker.call("/v1/config", "GET", token, undefined, id)).json();
  assert.deepEqual((await get()).backup, { automatic: false, intervalHours: 12 });
  assert.equal((await worker.admin(domain, { backup: { automatic: true, intervalHours: 2 } })).status, 200);
  assert.deepEqual((await get()).backup, { automatic: true, intervalHours: 2 });
});

test("separate websites cannot open each other's SFU applications and can be disabled", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const config = { appId: "alpha", appSecret: providerSecret };
  await worker.admin("school1.edu.vn", config);
  await worker.admin("school2.edu.vn", { ...config, appId: "beta" });
  worker.setProof(await hash(token));
  const { id } = await (await worker.enroll("school1.edu.vn", token)).json();
  worker.setProof(await hash(other));
  const { id: otherID } = await (await worker.enroll("school2.edu.vn", other)).json();
  const alpha = "/v1/sfu/apps/alpha/sessions/new";
  assert.equal((await worker.call(alpha, "POST", other, undefined, id)).status, 401);
  assert.equal((await worker.call(alpha, "POST", other, undefined, otherID)).status, 403);
  assert.equal((await worker.call(alpha, "GET", token, undefined, id)).status, 405);
  const created = await worker.call(alpha, "POST", token, undefined, id);
  assert.equal(created.status, 200);
  assert.equal((await created.json()).sessionId, "session1");
  worker.redirectSFU();
  const redirected = await worker.call(alpha, "POST", token, undefined, id);
  assert.equal(redirected.status, 502);
  assert.equal(redirected.headers.get("Location"), null);
  assert.equal((await worker.admin("school1.edu.vn", { ...config, enabled: false })).status, 200);
  assert.equal((await worker.call(alpha, "POST", token, undefined, id)).status, 403);
  assert.equal((await worker.call("/v1/admin/sites/school1.edu.vn/reset", "POST", adminToken)).status, 200);
  assert.equal((await worker.call("/v1/config", "GET", token, undefined, id)).status, 401);
});

test("R2 buckets are reserved per website and credentials stay site-scoped", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const config = { appId: "alpha", appSecret: providerSecret, recording: {
    mode: "cloudflare", recorder: { origin: "https://recorder.example.org", token },
    storage: { account: "1".repeat(32), bucket: "school-one", access: "site-access", secret: "site-secret" },
  } };
  worker.env.BACKUP_BUCKET_NAME = "school-one";
  assert.equal((await worker.admin("school1.edu.vn", config)).status, 409);
  worker.env.BACKUP_BUCKET_NAME = "central-backup";
  assert.equal((await worker.admin("school1.edu.vn", config)).status, 201);
  assert.equal((await worker.admin("school2.edu.vn", { ...config, appId: "beta" })).status, 409);
  worker.setProof(await hash(token));
  const { id } = await (await worker.enroll("school1.edu.vn", token)).json();
  const metadata = await worker.call("/v1/admin/sites/school1.edu.vn", "GET", adminToken);
  assert.ok(!(await metadata.text()).includes("site-secret"));
  const settings = await worker.call("/v1/config", "GET", token, undefined, id);
  assert.equal((await settings.json()).recording.storage.secret, "site-secret");
});

test("a replacement Worker restores a website and preserves its connection", async t => {
  const original = createTestWorker();
  const replacement = createTestWorker();
  t.after(() => { original.sqlite.close(); replacement.sqlite.close(); });
  await original.admin("school1.edu.vn", { appId: "alpha", appSecret: providerSecret });
  original.setProof(await hash(token));
  const { id } = await (await original.enroll("school1.edu.vn", token)).json();
  const base = "/v1/admin/sites/school1.edu.vn";
  const snapshot = await (await original.call(base + "/backup", "GET", adminToken)).json();
  assert.ok(!JSON.stringify(snapshot).includes(providerSecret));
  assert.equal((await replacement.call(base + "/restore", "POST", adminToken, { ...snapshot, snapshot: "broken" })).status, 400);
  assert.equal((await replacement.call(base + "/restore", "POST", adminToken, snapshot)).status, 201);
  assert.equal((await replacement.call(base + "/restore", "POST", adminToken, snapshot)).status, 409);
  assert.equal((await replacement.call("/v1/config", "GET", token, undefined, id)).status, 200);
});

test("a disabled site stays disabled when rotating keys and requires explicit SFU replacement", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const current = { appId: "alpha", appSecret: providerSecret };
  const replacement = { ...current, appId: "beta", replaceApp: true, enabled: false };
  assert.equal((await worker.admin("school1.edu.vn", current)).status, 201);
  assert.equal((await worker.admin("school1.edu.vn", replacement)).status, 409);
  assert.equal((await worker.admin("school1.edu.vn", { ...current, enabled: false })).status, 200);
  assert.equal((await worker.admin("school1.edu.vn", current)).status, 200);
  assert.equal((await worker.admin("school1.edu.vn", replacement)).status, 200);
  const status = await worker.call("/v1/admin/sites/school1.edu.vn", "GET", adminToken);
  const site = await status.json();
  assert.equal(site.appId, "beta");
  assert.equal(site.enabled, false);
});

test("a website starts from dates only, then connects SFU and recorder pools", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const domain = "school1.edu.vn";
  const base = "/v1/admin/sites/" + domain;
  const created = await worker.admin(domain, { registeredOn: "2026-01-01", expiresOn: "2099-01-01" });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  worker.setProof(await hash(token));
  assert.equal((await worker.enroll(domain, token)).status, 200);
  assert.equal((await (await worker.call("/v1/config", "GET", token, undefined, id)).json()).enabled, false);
  const sfus = ["alpha", "beta"].map(appId => ({ appId, appSecret: providerSecret, weight: 5 }));
  const recorders = ["https://one.recorder.org", "https://two.recorder.org"].map(origin => ({ origin, token }));
  const recording = { mode: "cloudflare", recorders, storage: {
    account: "1".repeat(32), bucket: "school-one", access: "private-key", secret: "private-bucket-secret",
  } };
  assert.equal((await worker.admin(domain, { sfus, recording })).status, 200);
  const view = await (await worker.call(base, "GET", adminToken)).json();
  assert.equal(view.connection.enrollment, "https://meet.example.org/v1/enroll");
  assert.equal(view.sfus.length, 2);
  assert.equal(view.recording.recorders.length, 2);
  assert.ok(!JSON.stringify(view).includes(providerSecret));
  assert.equal((await worker.call("/v1/sfu/apps/beta/sessions/new", "POST", token, undefined, id)).status, 200);
  assert.equal((await worker.admin("school2.edu.vn", { sfus: [{ appId: "beta", appSecret: providerSecret }] })).status, 409);
  assert.equal((await worker.admin(domain, { sfus: sfus.slice(0, 1) })).status, 409);
  const status = await worker.call("/v1/config", "GET", token, undefined, id);
  assert.equal((await status.json()).recording.recorders.length, 2);
  const release = { version: "a".repeat(40), installUrl: "https://downloads.edu.vn/school/install.sh" };
  assert.equal((await worker.call("/v1/admin/release", "PUT", adminToken, release)).status, 200);
  assert.equal((await worker.call(base + "/update", "POST", adminToken)).status, 202);
  const updating = await (await worker.call("/v1/config", "GET", token, undefined, id)).json();
  assert.equal(updating.update.version, release.version);
  assert.equal((await worker.call("/v1/client-status", "POST", token, { version: release.version }, id)).status, 200);
  const updated = await (await worker.call(base, "GET", adminToken)).json();
  assert.equal(updated.version.installed, release.version);
  assert.equal(updated.version.requested, null);
});

test("the expiry date includes the full day in Vietnam and can be extended", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const domain = "school1.edu.vn";
  const app = { appId: "alpha", appSecret: providerSecret, registeredOn: "2000-01-01" };
  const site = await (await worker.admin(domain, app)).json();
  worker.setProof(await hash(token));
  await worker.enroll(domain, token);
  assert.equal((await worker.admin(domain, { expiresOn: "2024-02-30" })).status, 400);
  assert.equal((await worker.admin(domain, { expiresOn: "2000-01-02" })).status, 200);
  const config = await worker.call("/v1/config", "GET", token, undefined, site.id);
  assert.equal((await config.json()).enabled, false);
  assert.equal((await worker.call("/v1/sfu/apps/alpha/sessions/new", "POST", token, undefined, site.id)).status, 403);
  const date = localDate(new Date("2026-12-31T16:59:59Z"));
  assert.equal(date, "2026-12-31");
  assert.equal(expired({ expires_on: date }, date), false);
  assert.equal(expired({ expires_on: date }, localDate(new Date("2026-12-31T17:00:00Z"))), true);
  assert.equal((await worker.admin(domain, { expiresOn: "2099-01-01" })).status, 200);
  assert.equal((await worker.call("/v1/sfu/apps/alpha/sessions/new", "POST", token, undefined, site.id)).status, 200);
});

test("admins use secure sessions and operators must change temporary passwords", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const platform = "/v1/admin/accounts";
  const session = "/v1/admin/session/";
  const login = (username, password, headers = {}) => worker.call(session + "login", "POST", "", { username, password },
    "", { Origin: "https://meet.example.org", ...headers });
  const browser = (path, method, cookie, body, origin = "https://meet.example.org") =>
    worker.call(path, method, "", body, "", { Cookie: cookie, Origin: origin });
  const oldPassword = "temporary-password-41";
  const newPassword = "my-new-password-414";
  assert.equal((await worker.call(platform, "POST", adminToken, { username: "admin", role: "admin",
    password: oldPassword, mustChange: false })).status, 201);
  assert.equal((await login("admin", oldPassword, { Origin: "https://elsewhere.example.org" })).status, 403);
  const admin = await login("admin", oldPassword);
  assert.equal(admin.status, 200);
  assert.match(admin.headers.get("Set-Cookie"), /HttpOnly; SameSite=Strict/);
  const adminCookie = admin.headers.get("Set-Cookie").split(";")[0];
  assert.equal((await browser(platform, "POST", adminCookie, { username: "operator", role: "operator",
    password: oldPassword })).status, 201);
  const operatorCookie = (await login("operator", oldPassword)).headers.get("Set-Cookie").split(";")[0];
  assert.equal((await browser("/v1/admin/sites", "GET", operatorCookie)).status, 403);
  const changed = await browser(session + "password", "POST", operatorCookie, { current: oldPassword, password: newPassword });
  assert.equal(changed.status, 200);
  assert.equal((await browser(session + "me", "GET", operatorCookie)).status, 401);
  const newCookie = changed.headers.get("Set-Cookie").split(";")[0];
  assert.equal((await browser("/v1/admin/sites", "GET", newCookie)).status, 200);
  assert.equal((await browser(platform, "GET", newCookie)).status, 403);
  assert.equal((await browser(platform + "/operator", "PATCH", adminCookie, { enabled: false }, "https://elsewhere.example.org")).status, 401);
  assert.equal((await browser(platform + "/operator", "PATCH", adminCookie, { enabled: false })).status, 200);
  assert.equal((await browser(session + "me", "GET", newCookie)).status, 401);

  const page = await worker.call("/admin", "GET", "");
  assert.match(page.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
  assert.match(await page.text(), /Đăng nhập quản trị/);
  const script = await (await worker.call("/admin/app.js", "GET", "")).text();
  assert.doesNotThrow(() => new Script(script));
});

test("Deploy to Cloudflare setup key creates one admin and preserves encrypted backups", async t => {
  const worker = createTestWorker();
  const restored = createTestWorker();
  t.after(() => { worker.sqlite.close(); restored.sqlite.close(); });
  const key = "f".repeat(64);
  for (const current of [worker, restored]) {
    delete current.env.AUTH_PEPPER;
    delete current.env.SITE_CONFIG_KEY;
    current.env.MEET_SETUP_KEY = key;
  }
  const path = "/v1/admin/setup";
  const sameOrigin = { Origin: "https://meet.example.org" };
  const password = "first-account-secure-password";
  const bootstrap = (username, secret, headers = sameOrigin) =>
    worker.call(path, "POST", "", { username, password, key: secret }, "", headers);
  assert.equal((await (await worker.call(path, "GET", "")).json()).available, true);
  assert.equal((await bootstrap("admin", key, {})).status, 403);
  assert.equal((await bootstrap("admin", token)).status, 403);
  const concurrent = await Promise.all([bootstrap("admin", key), bootstrap("second", key)]);
  assert.deepEqual(concurrent.map(r => r.status).sort(), [201, 409]);
  assert.equal((await (await worker.call(path, "GET", "")).json()).available, false);
  const { username } = await concurrent.find(r => r.status === 201).json();
  const login = await worker.call("/v1/admin/session/login", "POST", "", { username, password }, "", sameOrigin);
  assert.equal(login.status, 200);
  const site = "/v1/admin/sites/school1.edu.vn";
  assert.equal((await worker.admin("school1.edu.vn", { appId: "alpha", appSecret: providerSecret })).status, 201);
  const backup = await (await worker.call(site + "/backup", "GET", adminToken)).json();
  assert.equal((await restored.call(site + "/restore", "POST", adminToken, backup)).status, 201);
  const config = await restored.call(site, "GET", adminToken);
  assert.equal(config.status, 200);
  assert.equal((await config.json()).appId, "alpha");
});

function testR2(tagPrefix = "") {
  const objects = new Map();
  const uploads = new Map();
  async function put(key, body) {
    const buffer = Buffer.from(body);
    const object = { key, buffer, size: buffer.byteLength, uploaded: new Date() };
    objects.set(key, object);
    return object;
  }
  function resumeMultipartUpload(key, uploadId) {
    const parts = uploads.get(uploadId);
    return {
      uploadId,
      async uploadPart(partNumber, data) {
        parts.set(partNumber, Buffer.from(data));
        return { partNumber, etag: tagPrefix + partNumber };
      },
      async complete(list) {
        for (const part of list) assert.equal(part.etag, tagPrefix + part.partNumber);
        uploads.delete(uploadId);
        return put(key, Buffer.concat(list.map(part => parts.get(part.partNumber))));
      },
      async abort() { uploads.delete(uploadId); },
    };
  }
  return {
    put,
    async delete(keys) {
      for (const key of [].concat(keys)) objects.delete(key);
    },
    async head(key) { return objects.get(key) ?? null; },
    async get(key) {
      const object = objects.get(key);
      return object ? { ...object, body: object.buffer, async json() { return JSON.parse(object.buffer); } } : null;
    },
    async list({ prefix }) {
      return { objects: Array.from(objects.values()).filter(object => object.key.startsWith(prefix)), truncated: false };
    },
    resumeMultipartUpload,
    async createMultipartUpload(key) {
      const uploadId = crypto.randomUUID();
      uploads.set(uploadId, new Map());
      return resumeMultipartUpload(key, uploadId);
    },
  };
}

test("R2 keeps separate configuration and VPS archives for each domain", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  worker.env.BACKUPS = testR2();
  await worker.admin("school1.edu.vn", { appId: "alpha", appSecret: providerSecret });
  await worker.admin("school2.edu.vn", { appId: "beta", appSecret: providerSecret });
  worker.setProof(await hash(token));
  const { id } = await (await worker.enroll("school1.edu.vn", token)).json();
  worker.setProof(await hash(other));
  const { id: second } = await (await worker.enroll("school2.edu.vn", other)).json();
  const configPath = "/v1/admin/sites/school1.edu.vn/backups";
  assert.equal((await worker.call(configPath, "POST", adminToken, { kind: "vps" })).status, 202);
  const snapshot = await worker.call(configPath, "POST", adminToken, { kind: "config" });
  assert.equal(snapshot.status, 201);
  const { name } = await snapshot.json();
  const downloaded = await worker.call(configPath + "/config/" + name, "GET", adminToken);
  assert.equal(downloaded.status, 200);
  assert.ok(!(await downloaded.text()).includes(providerSecret));
  assert.equal((await worker.call("/v1/admin/sites/school2.edu.vn/backups/config/" + name, "GET", adminToken)).status, 404);
  const response = await worker.call("/v1/site-backups", "POST", token, undefined, id);
  const upload = "/v1/site-backups/" + (await response.json()).id;
  assert.equal((await worker.call(upload + "/parts/1", "PUT", other, new Uint8Array([1]), second)).status, 404);
  const part = await (await worker.call(upload + "/parts/1", "PUT", token, new Uint8Array([1, 2, 3]), id)).json();
  assert.equal((await worker.call(upload + "/complete", "POST", token, { parts: [part] }, id)).status, 200);
  assert.equal((await worker.call(upload + "/complete", "POST", token, { parts: [part] }, id)).status, 200);
  const backups = (await (await worker.call(configPath, "GET", adminToken)).json()).items;
  assert.deepEqual(backups.map(item => item.kind), ["config", "vps"]);
  const vps = await worker.call(configPath + "/vps/" + backups[1].name, "GET", adminToken);
  assert.deepEqual(new Uint8Array(await vps.arrayBuffer()), new Uint8Array([1, 2, 3]));
});

test("R2 mirrors new archives using the ETags returned by each bucket and can download the mirror independently", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  worker.env.BACKUPS = testR2("primary-");
  await worker.admin("school1.edu.vn", { appId: "alpha", appSecret: providerSecret });
  worker.setProof(await hash(token));
  const { id } = await (await worker.enroll("school1.edu.vn", token)).json();
  const endpoint = "/v1/site-backups";
  const begin = async () => endpoint + "/" + (await (await worker.call(endpoint, "POST", token, undefined, id)).json()).id;
  const olderUpload = await begin();
  worker.env.BACKUPS_SECONDARY = testR2("secondary-");
  worker.env.BACKUP_SECONDARY_BUCKET_NAME = "secondary-backups";
  const path = "/v1/admin/sites/school1.edu.vn/backups";
  const { name, mirrored } = await (await worker.call(path, "POST", adminToken, { kind: "config" })).json();
  assert.equal(mirrored, true);
  const second = await worker.call(`${path}/config/${name}?store=secondary`, "GET", adminToken);
  const first = await worker.call(`${path}/config/${name}`, "GET", adminToken);
  assert.equal(await second.text(), await first.text());

  for (const upload of [olderUpload, await begin()]) {
    const part = await (await worker.call(upload + "/parts/1", "PUT", token, new Uint8Array([1, 2, 3]), id)).json();
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal((await worker.call(upload + "/complete", "POST", token, { parts: [part] }, id)).status, 200);
    }
  }
  const { items, stores } = await (await worker.call(path + "?store=secondary", "GET", adminToken)).json();
  assert.equal(stores[1].name, "secondary-backups");
  assert.deepEqual(items.map(item => item.kind), ["config", "vps"]);
  const archive = await worker.call(`${path}/vps/${items[1].name}?store=secondary`, "GET", adminToken);
  assert.deepEqual(new Uint8Array(await archive.arrayBuffer()), new Uint8Array([1, 2, 3]));
});

test("SFU registry assigns an application to one website, drains it after a failed check, and reports usage", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const registry = "/v1/admin/sfus/alpha";
  const current = "school1.edu.vn";
  const next = "school2.edu.vn";
  await worker.admin(current, {});
  await worker.admin(next, {});
  const save = (domain, appSecret = "") => worker.call(registry, "PUT", adminToken, {
    name: "Live chính", domain, appSecret, weight: 2, maxRooms: 4, monthlyLimitGB: 120, enabled: true,
  });
  assert.equal((await save("", providerSecret)).status, 200);
  assert.equal((await save(current)).status, 200);
  assert.equal((await save(next)).status, 409);
  worker.setProof(await hash(token));
  const { id } = await (await worker.enroll(current, token)).json();
  const config = async () => (await worker.call("/v1/config", "GET", token, undefined, id, { "X-Meet-Config": "local-v1" })).json();
  assert.deepEqual((await config()).sfus[0], { appId: "alpha", appSecret: providerSecret, weight: 2,
    enabled: true, monthlyLimitGB: 120, maxRooms: 4 });
  const result = await worker.call("/v1/sfu-metrics", "POST", token, {
    month: new Date().toISOString().slice(0, 7), usage: { alpha: 3e9, "invalid id": 100 }, active: { alpha: 2 },
  }, id);
  assert.equal(result.status, 400);
  assert.equal((await worker.call("/v1/sfu-metrics", "POST", token, {
    month: new Date().toISOString().slice(0, 7), usage: { alpha: 3e9, external: 100 }, active: { alpha: 2 },
  }, id)).status, 200);
  worker.setSFUStatus(403);
  assert.equal((await (await worker.call(registry + "/check", "POST", adminToken, {})).json()).state, "offline");
  assert.equal((await config()).sfus[0].enabled, false);
  let checks = 0;
  const probe = async () => { checks++; return Response.json({ sessionId: "sample" }); };
  await checkDueSFUs(worker.env, probe);
  assert.equal(checks, 0);
  worker.sqlite.exec("UPDATE resource_checks SET checked_at = checked_at - 86401");
  await checkDueSFUs(worker.env, probe);
  assert.equal(checks, 1);
  assert.equal((await config()).sfus[0].enabled, true);
  const inventory = await (await worker.call("/v1/admin/sfus", "GET", adminToken)).json();
  assert.equal(inventory.items[0].usedBytes, 3e9);
  assert.equal(inventory.items[0].activeRooms, 2);
  assert.ok(!JSON.stringify(inventory).includes(providerSecret));
  assert.equal((await worker.call(registry, "DELETE", adminToken)).status, 409);
  assert.equal((await save("")).status, 409);
  await worker.admin(current, { enabled: false });
  assert.equal((await save("")).status, 409);
  assert.equal((await worker.call("/v1/sfu-metrics", "POST", token, {
    month: new Date().toISOString().slice(0, 7), usage: {}, active: {},
  }, id)).status, 200);
  assert.equal((await save("")).status, 200);
  assert.equal((await config()).sfus.length, 0);
  assert.equal((await save(next)).status, 409);
  assert.equal((await save(next, "rotated-key")).status, 200);
});

test("a manual SFU check makes one bodyless request and reports the current result", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const domain = "school1.edu.vn";
  const path = "/v1/admin/sfus/alpha/check";
  await worker.admin(domain, { appId: "alpha", appSecret: providerSecret });
  const check = async () => {
    const before = worker.calls.length;
    const response = await worker.call(path, "POST", adminToken, {});
    assert.equal(response.status, 200);
    assert.equal(worker.calls.length, before + 1);
    const [{ url, options }] = worker.calls.slice(before);
    assert.equal(url, "https://rtc.live.cloudflare.com/v1/apps/alpha/sessions/new");
    assert.equal(options.method, "POST");
    assert.ok(!Object.hasOwn(options, "body"));
    return response.json();
  };
  assert.equal((await check()).state, "online");

  worker.setSFUStatus(503);
  for (let i = 0; i < 2; i++) {
    const result = await check();
    assert.equal(result.state, "retry");
    assert.equal(result.httpStatus, 503);
  }
  const list = async () => (await (await worker.call("/v1/admin/sfus", "GET", adminToken)).json()).items;
  assert.equal((await list())[0].state, "online");

  worker.setSFUReply(() => { throw new DOMException("timed out", "TimeoutError"); });
  assert.equal((await check()).reason, "timeout");
  worker.setSFUReply(() => { throw new TypeError("network failure details"); });
  assert.equal((await check()).reason, "network");
  worker.setSFUReply(() => new Response("<html>Error</html>"));
  assert.equal((await check()).reason, "invalid_response");

  worker.setSFUReply();
  worker.setSFUStatus(403);
  const failed = await check();
  assert.equal(failed.state, "offline");
  assert.equal(failed.httpStatus, 403);
  assert.equal((await list())[0].state, "offline");
  worker.setSFUStatus(200);
  assert.equal((await check()).state, "online");
  assert.equal((await list())[0].state, "online");
});

test("backup schedule runs once on the chosen day and deletion is scoped to the selected bucket", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  worker.env.BACKUPS = testR2();
  worker.env.BACKUPS_SECONDARY = testR2();
  const domain = "school1.edu.vn";
  const site = "/v1/admin/sites/" + domain;
  const path = site + "/backups";
  await worker.admin(domain, {});
  worker.setProof(await hash(token));
  const { id } = await (await worker.enroll(domain, token)).json();
  assert.equal((await worker.call(site + "/backup-schedule", "PUT", adminToken,
    { time: "02:30", weekday: 1, config: true, vps: true })).status, 200);
  await scheduledSiteBackups(worker.env, new Date("2026-12-13T19:29:00Z"));
  assert.deepEqual((await (await worker.call(path, "GET", adminToken)).json()).items, []);
  for (const at of ["2026-12-13T19:30:00Z", "2026-12-13T19:35:00Z", "2026-12-14T19:35:00Z"]) {
    await scheduledSiteBackups(worker.env, new Date(at));
  }
  const { items } = await (await worker.call(path, "GET", adminToken)).json();
  assert.equal(items.length, 1);
  const config = await (await worker.call("/v1/config", "GET", token, undefined, id)).json();
  assert.equal(config.backup.automatic, false);
  assert.ok(config.backupRequestedAt > 0);
  const copy = path + "/config/" + items[0].name;
  assert.equal((await worker.call(copy + "?store=secondary", "DELETE", adminToken, { confirmName: "incorrect" })).status, 400);
  assert.equal((await worker.call(copy + "?store=secondary", "DELETE", adminToken, { confirmName: items[0].name })).status, 200);
  assert.equal((await worker.call(copy + "?store=secondary", "GET", adminToken)).status, 404);
  assert.equal((await worker.call(copy, "GET", adminToken)).status, 200);
});

test("native recorder pairing and rotating policies are scoped to the connected website", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const domain = "school1.edu.vn";
  const section = "/v1/admin/native-recorders";
  const nextSite = "school2.edu.vn";
  const allocation = { sfuRoundRobin: false, recorderRoundRobin: true };
  await worker.admin(domain, { allocation });
  await worker.admin(nextSite, {});
  const add = () => worker.call(section, "POST", adminToken, { name: "Máy ghi phòng họp", domain });
  assert.equal((await add()).status, 409);
  worker.setProof(await hash(token));
  const { id } = await (await worker.enroll(domain, token)).json();
  worker.setProof(await hash(other));
  const { id: nextId } = await (await worker.enroll(nextSite, other)).json();
  const response = await add();
  assert.equal(response.status, 201);
  const node = await response.json();
  assert.match(node.code, /^[a-f0-9]{64}$/);
  const config = async (credential, siteId, local = true) => (await worker.call("/v1/config", "GET", credential, undefined,
    siteId, local ? { "X-Meet-Config": "local-v1" } : {})).json();
  const settings = await config(token, id);
  assert.deepEqual(settings.allocation, allocation);
  assert.equal(settings.nativeRecorders[0].enrollmentHash, await hash(node.code));
  assert.deepEqual((await config(other, nextId)).nativeRecorders, []);
  assert.equal((await config(token, id, false)).nativeRecorders, undefined);
  const report = { nodes: [{ id: node.id, platform: "linux", version: "2", lastSeen: Math.floor(Date.now() / 1000), busy: false }] };
  assert.equal((await worker.call("/v1/native-recorder-status", "POST", other, report, nextId)).status, 200);
  assert.ok((await config(token, id)).nativeRecorders[0].enrollmentHash);
  assert.equal((await worker.call("/v1/native-recorder-status", "POST", token, report, id)).status, 200);
  assert.equal((await config(token, id)).nativeRecorders[0].enrollmentHash, undefined);
  assert.ok(!(await (await worker.call(section, "GET", adminToken)).text()).includes(node.code));
  assert.equal((await worker.call(section + "/" + node.id, "PUT", adminToken, { enabled: false })).status, 200);
  assert.equal((await config(token, id)).nativeRecorders[0].enabled, false);
  assert.equal((await worker.call(section + "/" + node.id, "DELETE", adminToken)).status, 200);
  assert.deepEqual((await config(token, id)).nativeRecorders, []);
});

test("SFU deletion requires a fresh idle report from an enabled connected website", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const domain = "school1.edu.vn";
  const { id } = await (await worker.admin(domain, { appId: "old-app", appSecret: providerSecret })).json();
  worker.setProof(await hash(token));
  assert.equal((await worker.enroll(domain, token)).status, 200);
  const path = "/v1/admin/sfus/old-app";
  const report = active => worker.call("/v1/sfu-metrics", "POST", token, {
    month: new Date().toISOString().slice(0, 7), usage: {}, active,
  }, id);
  assert.equal((await worker.call(path, "DELETE", adminToken)).status, 409);
  assert.equal((await report({ "old-app": 1 })).status, 200);
  assert.match((await (await worker.call(path, "DELETE", adminToken)).json()).error, /Còn lớp/);
  assert.equal((await report({})).status, 200);
  worker.sqlite.exec("UPDATE sfu_site_metrics SET reported_at = reported_at - 601");
  assert.match((await (await worker.call(path, "DELETE", adminToken)).json()).error, /Chưa có báo cáo/);
  assert.equal((await report({})).status, 200);
  assert.equal((await worker.call(path, "DELETE", adminToken)).status, 200);
  const list = (await (await worker.call("/v1/admin/sfus", "GET", adminToken)).json()).items;
  assert.deepEqual(list, []);
  const settings = await (await worker.call("/v1/admin/sites/" + domain, "GET", adminToken)).json();
  assert.deepEqual(settings.sfus, []);
  assert.equal(settings.enabled, true);
  assert.equal(settings.connected, true);
});

test("changing an idle SFU App ID keeps its website assignment and verifies the new credential", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const domain = "school1.edu.vn";
  const root = "/v1/admin/sfus";
  const save = (from, appId, appSecret, target = domain) => worker.call(root + "/" + from, "PUT", adminToken,
    { appId, appSecret, domain: target, enabled: true, name: "Live", weight: 3, maxRooms: 2, monthlyLimitGB: 100 });
  const { id } = await (await worker.admin(domain, { sfus: [
    { appId: "old-app", appSecret: providerSecret }, { appId: "backup-app", appSecret: providerSecret },
  ] })).json();
  worker.setProof(await hash(token));
  assert.equal((await worker.enroll(domain, token)).status, 200);
  const report = active => worker.call("/v1/sfu-metrics", "POST", token, {
    month: new Date().toISOString().slice(0, 7), usage: {}, active,
  }, id);
  assert.equal((await save("old-app", "new-app", "")).status, 400);
  assert.equal((await save("old-app", "backup-app", providerSecret)).status, 409);
  assert.equal((await report({ "old-app": 1 })).status, 200);
  assert.equal((await save("old-app", "new-app", providerSecret)).status, 409);
  assert.equal((await report({ "backup-app": 1 })).status, 200);
  assert.equal((await worker.call(root + "/old-app", "DELETE", adminToken)).status, 409);
  worker.setSFUStatus(403);
  assert.equal((await save("old-app", "new-app", providerSecret)).status, 400);
  const read = async () => (await worker.call("/v1/config", "GET", token, undefined, id, { "X-Meet-Config": "local-v1" })).json();
  assert.deepEqual((await read()).sfus.map(provider => provider.appId), ["old-app", "backup-app"]);
  worker.setSFUStatus(200);
  const batch = worker.env.DB.batch;
  worker.env.DB.batch = async statements => {
    worker.env.DB.batch = batch;
    worker.sqlite.prepare("UPDATE sfu_site_metrics SET active_rooms = 1 WHERE app_id = ?").run("old-app");
    return batch(statements);
  };
  assert.equal((await save("old-app", "new-app", providerSecret)).status, 409);
  assert.deepEqual((await read()).sfus.map(provider => provider.appId), ["old-app", "backup-app"]);
  assert.equal((await report({ "backup-app": 1 })).status, 200);
  assert.equal((await save("old-app", "new-app", providerSecret)).status, 200);
  assert.ok(worker.calls.some(call => call.url.endsWith("/new-app/sessions/new")));
  const config = await read();
  assert.equal(config.liveEnabled, true);
  assert.deepEqual(config.sfus.map(provider => provider.appId), ["new-app", "backup-app"]);
  assert.deepEqual(config.sfus[0], { appId: "new-app", appSecret: providerSecret, weight: 3,
    enabled: true, monthlyLimitGB: 100, maxRooms: 2 });
  const { items } = await (await worker.call(root, "GET", adminToken)).json();
  assert.deepEqual(items.map(sfu => sfu.appId), ["backup-app", "new-app"]);
  assert.ok(!JSON.stringify(items).includes(providerSecret));
  assert.equal((await save("old-app", "another-app", providerSecret)).status, 404);

  assert.equal((await save("parked", "parked", providerSecret, "")).status, 200);
  assert.equal((await save("parked", "parked-new", providerSecret, "")).status, 200);
  assert.equal((await save("parked-new", "parked-new", "", domain)).status, 200);
  assert.ok((await read()).sfus.some(provider => provider.appId === "parked-new" && provider.appSecret === providerSecret));
  assert.equal((await save("unassigned", "unassigned", providerSecret, "")).status, 200);
  assert.equal((await save("unassigned", "assigned-new", providerSecret)).status, 200);
  assert.ok((await read()).sfus.some(provider => provider.appId === "assigned-new"));
});

test("recorder distribution applies only to the selected websites and guards against stale edits", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const registry = "/v1/admin/recorders";
  const create = async (name, origin) => (await worker.call(registry, "POST", adminToken, { name, origin, secret: token })).json();
  const first = await create("First", "https://first.example.org");
  const second = await create("Second", "https://second.example.org");
  await worker.admin("school1.edu.vn", { recorderIds: [first.id] });
  await worker.admin("school2.edu.vn", {});
  const path = registry + "/" + second.id + "/sites";
  const { sites } = await (await worker.call(path + "?q=school1", "GET", adminToken)).json();
  assert.deepEqual(sites.map(site => [site.domain, site.assigned]), [["school1.edu.vn", 0]]);
  const request = async (site, assigned) => (await (await worker.call(path, "PUT", adminToken, {
    changes: [{ domain: site.domain, revision: site.revision, assigned }],
  })).json()).results[0];
  assert.equal((await request(sites[0], true)).error, null);
  const view = async domain => (await worker.call("/v1/admin/sites/" + domain, "GET", adminToken)).json();
  assert.deepEqual((await view("school1.edu.vn")).recorderIds, [first.id, second.id]);
  assert.deepEqual((await view("school2.edu.vn")).recorderIds, []);
  assert.match((await request(sites[0], false)).error, /vừa thay đổi/);
  assert.match((await request(await view("school1.edu.vn"), false)).error, /Tạm dừng/);
  await worker.admin("school1.edu.vn", { enabled: false });
  assert.equal((await request(await view("school1.edu.vn"), false)).error, null);
  assert.deepEqual((await view("school1.edu.vn")).recorderIds, [first.id]);
});

test("recorder capacity and failed connections stop new recording assignments while preserving the node", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const root = "/v1/admin/recorders";
  const { id: nodeId } = await (await worker.call(root, "POST", adminToken, {
    name: "Máy ghi", origin: "https://node.example.org", secret: token,
  })).json();
  const domain = "school1.edu.vn";
  const storage = { account: "0".repeat(32), bucket: "school-video", access: "r2-access", secret: "r2-secret" };
  await worker.admin(domain, { recording: { mode: "cloudflare", storage }, recorderIds: [nodeId] });
  worker.setProof(await hash(other));
  const { id } = await (await worker.enroll(domain, other)).json();
  const read = async () => (await (await worker.call("/v1/config", "GET", other, undefined, id)).json()).recording;
  const check = async (body = {}) => (await worker.call(root + "/" + nodeId + "/check", "POST", adminToken, body)).json();
  assert.equal((await check()).capacity, 4);
  assert.equal((await read()).recorders.length, 1);
  assert.equal((await check({ limit: 0 })).capacity, 0);
  assert.deepEqual((await read()).recorders, []);
  assert.equal((await read()).retiredRecorders[0].origin, "https://node.example.org");
  await check({ limit: 5 });
  worker.setSFUStatus(403);
  assert.equal((await check()).state, "offline");
  assert.equal((await read()).recorders.length, 0);
  worker.setSFUStatus(200);
  assert.equal((await check()).state, "online");
  assert.equal((await read()).recorders.length, 1);
});

test("recorder credentials follow a renamed site and R2 config stays accessible by stable ID", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  worker.env.BACKUPS = testR2();
  worker.env.BACKUP_BUCKET_NAME = "meet-api-backups";
  const registry = "/v1/admin/recorders";
  const create = (name, origin, secret) => worker.call(registry, "POST", adminToken, { name, origin, secret });
  const origin = "https://recorder.example.org";
  const secret = "7".repeat(64);
  const first = await (await create("Máy chính", origin, secret)).json();
  const second = await (await create("Máy phụ", "https://recorder2.example.org", "8".repeat(64))).json();
  assert.equal((await create("Trùng", origin, secret)).status, 409);
  assert.ok(!(await (await worker.call(registry, "GET", adminToken)).text()).includes(secret));
  const a = "school1.edu.vn";
  const b = "school2.edu.vn";
  const prefix = "/v1/admin/sites/";
  const storage = { account: "0".repeat(32), bucket: "school-video", access: "r2-access", secret: "r2-secret" };
  const data = { recorderIds: [second.id, first.id], recording: { mode: "cloudflare", storage } };
  assert.equal((await worker.admin(a, {
    ...data, recording: { ...data.recording, storage: { ...storage, bucket: worker.env.BACKUP_BUCKET_NAME } },
  })).status, 409);
  const { id } = await (await worker.admin(a, data)).json();
  assert.equal((await worker.call(registry + "/" + first.id, "DELETE", adminToken)).status, 409);
  worker.setProof(await hash(token));
  assert.equal((await worker.enroll(a, token)).status, 200);
  const digest = domain => createHmac("sha256", secret).update(`site\n${id}\nhttps://${domain}`).digest("hex");
  const config = async credential => (await worker.call("/v1/config", "GET", credential, undefined, id)).json();
  const old = await config(token);
  assert.equal(old.recording.recorders[0].origin, second.origin);
  assert.equal(old.recording.recorders[1].token, digest(a));
  const snapshot = await worker.call(prefix + a + "/backups", "POST", adminToken, { kind: "config" });
  const { name } = await snapshot.json();
  assert.equal((await worker.call(prefix + a + "/rename", "POST", adminToken, { domain: b })).status, 409);
  assert.equal((await worker.call(prefix + a + "/reset", "POST", adminToken)).status, 200);
  const changed = await worker.call(prefix + a + "/rename", "POST", adminToken, { domain: b });
  assert.deepEqual(await changed.json(), { id, domain: b });
  assert.equal((await worker.call(prefix + a, "GET", adminToken)).status, 404);
  const backup = prefix + b + "/backups/config/" + name;
  assert.equal((await worker.call(backup, "GET", adminToken)).status, 200);
  assert.equal((await worker.call(backup + "/restore", "POST", adminToken, { confirmDomain: a })).status, 400);
  assert.equal((await worker.call(backup + "/restore", "POST", adminToken, { confirmDomain: b })).status, 200);
  assert.equal((await worker.call("/v1/config", "GET", token, undefined, id)).status, 401);
  worker.setProof(await hash(other));
  assert.equal((await worker.enroll(b, other)).status, 200);
  assert.equal((await config(other)).recording.recorders[1].token, digest(b));
});

test("deletion purges only backups and rows of the confirmed, disconnected website", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  worker.env.BACKUPS = testR2();
  const prefix = "/v1/admin/sites/";
  const first = "school1.edu.vn";
  const second = "school2.edu.vn";
  await worker.admin(first, {});
  await worker.admin(second, {});
  const snapshot = async domain => worker.call(prefix + domain + "/backups", "POST", adminToken, { kind: "config" });
  const remove = (domain, confirmDomain) => worker.call(prefix + domain, "DELETE", adminToken, { confirmDomain });
  assert.equal((await snapshot(first)).status, 201);
  assert.equal((await snapshot(second)).status, 201);
  assert.equal((await remove(first, second)).status, 400);
  assert.equal((await remove(first, first)).status, 409);
  await worker.admin(first, { enabled: false });
  assert.equal((await remove(first, first)).status, 200);
  assert.equal((await remove(first, first)).status, 404);
  const remaining = await worker.env.BACKUPS.list({ prefix: "sites/" });
  assert.equal(remaining.objects.length, 1);
  const sites = await (await worker.call("/v1/admin/sites", "GET", adminToken)).json();
  assert.deepEqual(sites.sites.map(site => site.domain), [second]);
});
