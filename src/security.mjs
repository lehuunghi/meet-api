const encoder = new TextEncoder();
const decoder = new TextDecoder();
export const credentialPattern = /^[0-9a-f]{64}$/;
export const identifierPattern = /^[a-zA-Z0-9_-]{1,128}$/;

export function normalizeDomain(value) {
  if (typeof value !== "string") return "";
  const domain = value.trim().toLowerCase();
  if (domain.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(domain)) return "";
  if (/\.(localhost|local|internal|test|invalid|example|onion)$/.test(domain)) return "";
  return domain;
}

function hex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export function randomCredential() {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

export async function hash(value) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
}

export async function installationSecret(env, name) {
  if (env[name] !== undefined) return env[name];
  if (!credentialPattern.test(env.MEET_SETUP_KEY ?? "")) return "";
  const secret = Uint8Array.from(env.MEET_SETUP_KEY.match(/../g), byte => parseInt(byte, 16));
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode("meet-api-installation:" + name))));
}

export function equal(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

async function key(secret) {
  if (!credentialPattern.test(secret ?? "")) throw new Error("Invalid SITE_CONFIG_KEY");
  const bytes = Uint8Array.from(secret.match(/../g), byte => parseInt(byte, 16));
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(value, site, secret) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(site) },
    await key(secret), encoder.encode(JSON.stringify(value)),
  );
  return [hex(iv), btoa(String.fromCharCode(...new Uint8Array(data)))].join(".");
}

export async function unseal(value, site, secret) {
  const [nonce, ciphertext] = value.split(".");
  const iv = Uint8Array.from(nonce.match(/../g), byte => parseInt(byte, 16));
  const data = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(site) },
    await key(secret), Uint8Array.from(atob(ciphertext), char => char.charCodeAt(0)),
  );
  return JSON.parse(decoder.decode(data));
}
