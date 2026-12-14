import { credentialPattern, identifierPattern, normalizeDomain } from "./security.mjs";

const modes = new Set(["none", "browser", "cluster", "cloudflare"]);
const secretValue = value => typeof value === "string" && value.length > 0 && value.length <= 1024 && !/[\s\u0000-\u001f]/.test(value);
export const versionPattern = /^[0-9a-f]{40}$/;
export const defaultBackup = { automatic: true, intervalHours: 24 };
export const defaultRecording = { mode: "none", retentionDays: 30, storage: null, recorder: null, recorders: [] };

export function readBackup(input = defaultBackup) {
  if (typeof input?.automatic !== "boolean" || !Number.isInteger(input.intervalHours) ||
      input.intervalHours < 1 || input.intervalHours > 168) return null;
  return { automatic: input.automatic, intervalHours: input.intervalHours };
}

export function siteSFUs(site, config) {
  if (Array.isArray(config.sfus)) return config.sfus;
  if (!secretValue(config.appSecret)) return [];
  return [{ appId: site.app_id, appSecret: config.appSecret, enabled: true, weight: 1 }];
}

export function readSFUs(input, previous, site) {
  const main = previous[0];
  let list = input.sfus;
  if (list === undefined) {
    if (input.appId === undefined && input.appSecret === undefined) return previous;
    const appId = input.appId ?? main?.appId;
    if (!appId) return null;
    list = [{ appId, appSecret: input.appSecret, enabled: main?.enabled ?? true, weight: main?.weight ?? 1 }, ...previous.slice(1)];
  }
  if (!Array.isArray(list) || list.length > 12) return null;
  if (main && list[0]?.appId !== main.appId && !(input.replaceApp === true && !site?.enabled && input.enabled === false)) {
    return false;
  }
  if (site?.enabled && previous.some(entry => !list.some(item => item?.appId === entry.appId))) return false;
  const result = [];
  for (const item of list) {
    if (!item || typeof item.appId !== "string" || !identifierPattern.test(item.appId) ||
        item.appId.startsWith("pending-") || result.some(entry => entry.appId === item.appId)) return null;
    const old = previous.find(entry => entry.appId === item.appId);
    const appSecret = item.appSecret || old?.appSecret;
    const weight = item.weight ?? old?.weight ?? 1;
    const enabled = item.enabled ?? old?.enabled ?? true;
    if (!secretValue(appSecret) || !Number.isInteger(weight) || weight < 1 || weight > 100 || typeof enabled !== "boolean") return null;
    result.push({ appId: item.appId, appSecret, weight, enabled });
  }
  return result;
}

export function readRecording(input, previous, managedRecorders = false) {
  const recording = input.recording ?? { mode: "none" };
  if (!modes.has(recording.mode)) return null;
  const retentionDays = recording.retentionDays ?? 30;
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) return null;
  let storage = null;
  if (recording.storage) {
    const { account, bucket } = recording.storage;
    const keepKeys = previous?.storage?.account === account && previous?.storage?.bucket === bucket;
    const access = recording.storage.access || (keepKeys ? previous.storage.access : null);
    const secret = recording.storage.secret || (keepKeys ? previous.storage.secret : null);
    if (!/^[a-f0-9]{32}$/.test(account ?? "") || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket ?? "") ||
        !secretValue(access) || !secretValue(secret)) return null;
    storage = { account, bucket, access, secret };
  }
  if (recording.mode !== "none" && !storage) return null;
  const recorders = [];
  if (recording.mode === "cloudflare" && !managedRecorders) {
    const previousNodes = previous?.recorders ?? (previous?.recorder ? [previous.recorder] : []);
    const nodes = recording.recorders ?? (recording.recorder ? [recording.recorder] : []);
    if (!Array.isArray(nodes) || !nodes.length || nodes.length > 8) return null;
    for (const entry of nodes) {
      let origin;
      try { origin = new URL(entry?.origin ?? ""); } catch { return null; }
      const token = entry?.token || previousNodes.find(node => node.origin === origin.origin)?.token;
      if (origin.protocol !== "https:" || !normalizeDomain(origin.hostname) || origin.href !== origin.origin + "/" ||
          !credentialPattern.test(token ?? "") || recorders.some(node => node.origin === origin.origin)) return null;
      recorders.push({ origin: origin.origin, token });
    }
  }
  return { mode: recording.mode, retentionDays, storage, recorder: recorders[0] ?? null, recorders };
}

export function publicRecording(recording = defaultRecording) {
  const { mode, retentionDays, storage, recorder } = recording;
  const recorders = recording.recorders ?? (recorder ? [recorder] : []);
  return {
    mode, allowed: mode !== "none", retentionDays, storage: storage && { account: storage.account, bucket: storage.bucket },
    recorder: recorder && { origin: recorder.origin },
    recorders: recorders.map(node => ({ origin: node.origin })),
  };
}
