import { normalizeDomain } from "../src/security.mjs";

const host = normalizeDomain(process.env.DEPLOY_DOMAIN);
const password = process.env.MEET_FIRST_ADMIN_PASSWORD;
const username = process.env.MEET_FIRST_ADMIN_USERNAME || "admin";
if (!host || !password || password.length < 12 || password.length > 256 || !/^[a-z0-9][a-z0-9_.-]{2,63}$/.test(username)) {
  throw new Error("Set a valid initial admin account and password (12–256 characters).");
}
const origin = "https://" + host;
const headers = { Authorization: "Bearer " + process.env.MEET_ADMIN_TOKEN, "Content-Type": "application/json" };
for (let attempt = 0; attempt < 45; attempt++) {
  let result;
  try {
    result = await fetch(origin + "/healthz", { redirect: "error", signal: AbortSignal.timeout(4000) });
    if (result.ok && (await result.json()).status === "ok") break;
  } catch {
    // Cloudflare can take time to publish the hostname and certificate.
  }
  if (attempt === 44) throw new Error("Worker deployed, but the domain did not reach /healthz.");
  await new Promise(resolve => setTimeout(resolve, 5000));
}
const method = { headers, redirect: "error", signal: AbortSignal.timeout(20000) };
const list = await fetch(origin + "/v1/admin/accounts", method);
if (!list.ok) throw new Error("Could not verify the admin account list.");
const { accounts } = await list.json();
if (!accounts.some(user => user.role === "admin" && user.enabled)) {
  const result = await fetch(origin + "/v1/admin/accounts", {
    ...method, method: "POST", body: JSON.stringify({ username, password, role: "admin" }),
  });
  if (!result.ok) throw new Error(`Initial admin setup failed (${result.status}).`);
}
console.log("Meet API dashboard: " + origin + "/admin");
