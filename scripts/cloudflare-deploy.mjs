import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeDomain, credentialPattern } from "../src/security.mjs";

const env = process.env;
const account = env.CLOUDFLARE_ACCOUNT_ID;
const token = env.CLOUDFLARE_API_TOKEN;
const host = normalizeDomain(env.DEPLOY_DOMAIN);
const workerName = env.MEET_WORKER_NAME || "meet-api";
const dbName = env.MEET_D1_NAME || "meet-api";
const bucket = env.MEET_BACKUP_BUCKET || "meet-api-backups";
const secondary = env.MEET_BACKUP_SECONDARY_BUCKET || "meet-api-backups-secondary";
const validBucket = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

if (!host || !token || !/^[a-f0-9]{32}$/.test(account ?? "") ||
    !/^[a-z0-9][a-z0-9-]{0,56}[a-z0-9]$/.test(workerName) ||
    !/^[a-zA-Z0-9_-]{1,63}$/.test(dbName) ||
    !validBucket.test(bucket) || !validBucket.test(secondary) || bucket === secondary) {
  throw new Error("Check the Cloudflare account, domain and resource names.");
}

const secrets = {
  ADMIN_TOKEN: env.MEET_ADMIN_TOKEN,
  SITE_CONFIG_KEY: env.MEET_SITE_CONFIG_KEY,
  AUTH_PEPPER: env.MEET_AUTH_PEPPER,
};
if (!Object.values(secrets).every(value => credentialPattern.test(value ?? "")) ||
    new Set(Object.values(secrets)).size !== 3) {
  throw new Error("Configure three different Meet secrets using 64 lowercase hexadecimal characters each.");
}

const scope = "/accounts/" + account;

async function cloud(path, method = "GET", body, notFound = false) {
  const response = await fetch("https://api.cloudflare.com/client/v4" + path, {
    method, redirect: "error", signal: AbortSignal.timeout(30000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const envelope = await response.json();
  if (notFound && response.status === 404) return null;
  if (!response.ok || !envelope.success) {
    const codes = (envelope.errors ?? []).map(item => item.code).join(", ");
    throw new Error(`Cloudflare request failed (${response.status}${codes ? "; " + codes : ""})`);
  }
  return envelope.result;
}

// Pick the most specific active zone (zones can be delegated independently).
let zone;
const labels = host.split(".");
for (let i = 0; i < labels.length - 1 && !zone; i++) {
  const domain = labels.slice(i).join(".");
  const result = await cloud("/zones?" + new URLSearchParams({ name: domain, "account.id": account, status: "active" }));
  zone = result.find(entry => entry.name === domain && entry.status === "active" && entry.account.id === account);
}
if (!zone) throw new Error("The domain must belong to an active Cloudflare zone in this account.");

const existing = await cloud(scope + "/workers/domains?" + new URLSearchParams({ hostname: host }));
const binding = existing.find(item => item.hostname === host);
if (binding && binding.service !== workerName) throw new Error("The hostname is already attached to another Worker.");
if (!binding) {
  const dns = await cloud("/zones/" + zone.id + "/dns_records?" + new URLSearchParams({ name: host, per_page: "100" }));
  if (dns.some(record => record.name === host && ["A", "AAAA", "CNAME"].includes(record.type))) {
    throw new Error("The hostname has an existing origin. Choose an unused subdomain for the first deployment.");
  }
}

const dbPath = scope + "/d1/database";
const list = await cloud(dbPath + "?" + new URLSearchParams({ name: dbName }));
const database = list.find(item => item.name === dbName) ?? await cloud(dbPath, "POST", { name: dbName });
if (!/^[a-f0-9-]{36}$/.test(database.uuid ?? "")) throw new Error("Cloudflare did not return a valid D1 database ID.");
const buckets = scope + "/r2/buckets";
for (const name of [bucket, secondary]) {
  if (!await cloud(buckets + "/" + name, "GET", undefined, true)) await cloud(buckets, "POST", { name });
}

const config = {
  name: workerName,
  main: "src/worker.mjs",
  compatibility_date: "2026-11-12",
  workers_dev: false,
  preview_urls: false,
  routes: [{ pattern: host, custom_domain: true }],
  d1_databases: [{ binding: "DB", database_name: dbName, database_id: database.uuid, migrations_dir: "migrations" }],
  r2_buckets: [{ binding: "BACKUPS", bucket_name: bucket }, { binding: "BACKUPS_SECONDARY", bucket_name: secondary }],
  vars: { BACKUP_BUCKET_NAME: bucket, BACKUP_SECONDARY_BUCKET_NAME: secondary },
  triggers: { crons: ["*/30 * * * *"] },
};
writeFileSync("wrangler.generated.json", JSON.stringify(config, null, 2) + "\n");
writeFileSync(join(env.RUNNER_TEMP, "meet-worker-secrets.json"), JSON.stringify(secrets), { mode: 0o600 });
console.log(`Prepared ${workerName} with D1 ${dbName} and R2 ${bucket}, ${secondary} for ${host}.`);
