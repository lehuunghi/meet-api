import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { handle } from "../src/worker.mjs";
import { hash } from "../src/security.mjs";

const token = "a".repeat(64);
const other = "b".repeat(64);
const adminToken = "c".repeat(64);
const providerSecret = "private-sfu-secret";

function createTestWorker() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../migrations/0001_sites.sql", import.meta.url), "utf8"));
  const DB = { prepare(sql) {
    const statement = sqlite.prepare(sql);
    return { bind(...args) {
      return {
        async first() { return statement.get(...args); },
        async run() { return { meta: statement.run(...args) }; },
      };
    }, async first() { return statement.get(); } };
  } };
  const env = { DB, ADMIN_TOKEN: adminToken, SITE_CONFIG_KEY: "d".repeat(64) };
  let proof = "";
  const calls = [];
  const outbound = async (url, options) => {
    calls.push({ url, options });
    if (url.startsWith("https://school1.edu.vn/") || url.startsWith("https://school2.edu.vn/")) return new Response(proof);
    assert.ok(url.startsWith("https://rtc.live.cloudflare.com/v1/apps/"));
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer " + providerSecret);
    return Response.json({ sessionId: "session1" });
  };
  function call(path, method, auth, body, site = "") {
    return handle(new Request("https://meet.example.org" + path, {
      method,
      headers: { Authorization: "Bearer " + auth, "X-Meet-Site": site },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env, outbound);
  }
  const admin = (domain, body) => call("/v1/admin/sites/" + domain, "PUT", adminToken, body);
  const enroll = (domain, credential) => call("/v1/enroll", "POST", "", { domain, credential });
  return { sqlite, calls, call, admin, enroll, setProof: value => { proof = value; } };
}

test("enrollment proves ownership and keeps SFU credentials central", async t => {
  const worker = createTestWorker();
  t.after(() => worker.sqlite.close());
  const config = { appId: "alpha", appSecret: providerSecret };
  assert.equal((await worker.admin("school1.edu.vn", config)).status, 201);
  assert.equal((await worker.admin("school2.edu.vn", config)).status, 409);
  assert.equal((await worker.enroll("not-registered.edu.vn", token)).status, 404);
  assert.equal(worker.calls.length, 0);
  worker.setProof(await hash(token));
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
