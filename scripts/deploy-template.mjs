import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { unstable_readConfig } from "wrangler";

const configPath = "wrangler.json";
const config = unstable_readConfig({ config: configPath });
const bucket = config.r2_buckets.find(item => item.binding === "BACKUPS")?.bucket_name;
if (!bucket) throw new Error("Set the BACKUPS R2 bucket in Wrangler configuration.");
const secondary = config.r2_buckets.find(item => item.binding === "BACKUPS_SECONDARY")?.bucket_name;
if (secondary === bucket) throw new Error("Choose different R2 buckets for the two backup copies.");
const vars = ["--var", "BACKUP_BUCKET_NAME:" + bucket];
if (secondary) vars.push("--var", "BACKUP_SECONDARY_BUCKET_NAME:" + secondary);
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));

for (const args of [
  ["d1", "migrations", "apply", "DB", "--remote"],
  ["deploy", ...vars],
]) {
  const result = spawnSync(process.execPath, [wrangler, ...args, "--config", configPath], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
