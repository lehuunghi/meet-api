export const json = (result, status = 200, headers = {}) =>
  Response.json(result, { status, headers: { "Cache-Control": "no-store", ...headers } });
export const error = (status, message) => json({ error: message }, status);
export const bearer = request => request.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1] ?? "";

export async function limitedBody(message, limit) {
  if (!message.body) return new Uint8Array();
  const reader = message.body.getReader();
  const pieces = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        throw new RangeError("Request body too large");
      }
      pieces.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (pieces.length === 1) return pieces[0];
  const result = new Uint8Array(size);
  let offset = 0;
  for (const piece of pieces) {
    result.set(piece, offset);
    offset += piece.length;
  }
  return result;
}

export async function jsonBody(request, limit = 8192) {
  const value = JSON.parse(new TextDecoder().decode(await limitedBody(request, limit)));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SyntaxError("Expected an object");
  return value;
}

export function sameOrigin(request) {
  return request.headers.get("Origin") === new URL(request.url).origin;
}
