import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const account = "1".repeat(32);
const database = "31efa2b4-cdc4-40fb-8010-3199d8d8c4b3";
const script = fileURLToPath(new URL("../scripts/cloudflare-deploy.mjs", import.meta.url));

function runDeployment(t, blocked = false) {
  const cwd = mkdtempSync(join(tmpdir(), "meet-deploy-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const mock = join(cwd, "mock.mjs");
  writeFileSync(mock, `
globalThis.fetch = async (url, options) => {
  const path = new URL(url).pathname;
  const success = result => Response.json({ success: true, result });
  if (path === "/client/v4/zones") {
    const name = new URL(url).searchParams.get("name");
    return success(name === "school.edu.vn" ? [{ name, status: "active", id: "verified-zone", account: { id: "${account}" } }] : []);
  }
  if (path.endsWith("/workers/domains")) return success([]);
  if (path.endsWith("/dns_records")) return success(${blocked ? '[{ name: "meet.school.edu.vn", type: "CNAME" }]' : '[]'});
  if (path.endsWith("/d1/database")) return success(options.method === "POST" ? { uuid: "${database}" } : []);
  if (path.includes("/r2/buckets/")) return Response.json({success:false}, {status:404});
  if (path.endsWith("/r2/buckets") && options.method === "POST") return success(JSON.parse(options.body));
  throw new Error("Unexpected Cloudflare operation: " + path);
};`);
  const result = spawnSync(process.execPath, ["--import", pathToFileURL(mock).href, script], {
    cwd, encoding: "utf8",
    env: { ...process.env, RUNNER_TEMP: cwd, CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: "test-only",
      DEPLOY_DOMAIN: "meet.school.edu.vn", MEET_ADMIN_TOKEN: "a".repeat(64), MEET_SITE_CONFIG_KEY: "b".repeat(64),
      MEET_AUTH_PEPPER: "c".repeat(64), MEET_WORKER_NAME: "", MEET_D1_NAME: "", MEET_BACKUP_BUCKET: "", MEET_BACKUP_SECONDARY_BUCKET: "" },
  });
  return { result, cwd };
}

test("deployment prepares D1, private R2 and the selected domain without including secrets in Wrangler config", t => {
  const { result, cwd } = runDeployment(t);
  assert.equal(result.status, 0, result.stderr);
  const source = readFileSync(join(cwd, "wrangler.generated.json"), "utf8");
  const config = JSON.parse(source);
  assert.equal(config.d1_databases[0].database_id, database);
  assert.equal(config.r2_buckets[0].binding, "BACKUPS");
  assert.deepEqual(config.r2_buckets[1], { binding: "BACKUPS_SECONDARY", bucket_name: "meet-api-backups-secondary" });
  assert.deepEqual(config.routes, [{ pattern: "meet.school.edu.vn", custom_domain: true }]);
  assert.ok(!source.includes("AUTH_PEPPER"));
  assert.equal(JSON.parse(readFileSync(join(cwd, "meet-worker-secrets.json"), "utf8")).ADMIN_TOKEN, "a".repeat(64));
});

test("deployment refuses a hostname that already points to an origin", t => {
  const { result } = runDeployment(t, true);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /hostname has an existing origin/);
});
