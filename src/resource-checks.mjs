export const nowSeconds = () => Math.floor(Date.now() / 1000);

export async function probeConnection(outbound, url, secret, payload, validate) {
  const signal = AbortSignal.timeout(8000);
  try {
    const response = await outbound(url, { method: "POST", redirect: "manual", signal,
      headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json" },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
    if ([401, 403, 404].includes(response.status)) return { state: "offline", httpStatus: response.status };
    if (!response.ok) return { state: "retry", httpStatus: response.status };
    const data = await response.json().catch(cause => {
      if (cause instanceof SyntaxError) return null;
      throw cause;
    });
    const result = validate(data);
    return result ? { state: "online", ...result } : { state: "offline", reason: "invalid_response", httpStatus: response.status };
  } catch (cause) {
    return { state: "retry", reason: signal.aborted || cause?.name === "TimeoutError" ? "timeout" : "network" };
  }
}

export async function storeCheck(env, kind, id, result) {
  await env.DB.prepare(`INSERT INTO resource_checks (kind, resource_id, checked_at, state, failures, active, capacity)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(kind, resource_id) DO UPDATE SET
    checked_at = excluded.checked_at, failures = CASE WHEN excluded.state = 'online' THEN 0 ELSE failures + 1 END,
    state = CASE WHEN excluded.state = 'retry' AND (state = 'offline' OR failures >= 1) THEN 'offline' ELSE excluded.state END,
    active = excluded.active, capacity = excluded.capacity`).bind(kind, id, nowSeconds(), result.state,
      result.state === "online" ? 0 : 1, result.active ?? null, result.capacity ?? null).run();
  const saved = await env.DB.prepare("SELECT state, checked_at, active, capacity FROM resource_checks WHERE kind = ? AND resource_id = ?")
    .bind(kind, id).first();
  return { ...saved, ...(result.httpStatus ? { httpStatus: result.httpStatus } : {}) };
}

export function clearCheck(env, kind, id) {
  return env.DB.prepare("DELETE FROM resource_checks WHERE kind = ? AND resource_id = ?").bind(kind, id);
}
