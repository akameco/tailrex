const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
} as const;

export const textResponse = (status: number, message: string) =>
  new Response(`${message}\n`, { status, headers: SECURITY_HEADERS });

export const jsonResponse = (data: unknown, init: ResponseInit = {}) =>
  Response.json(data, {
    ...init,
    headers: { ...SECURITY_HEADERS, ...init.headers },
  });

export const methodNotAllowed = (allowed: readonly string[]) =>
  new Response("method not allowed\n", {
    status: 405,
    headers: { allow: allowed.join(", "), ...SECURITY_HEADERS },
  });

export const badRequest = (message: string) => textResponse(400, message);
export const forbidden = (why: string) =>
  textResponse(403, `forbidden: ${why}`);
export const notFound = () => textResponse(404, "not found");

export const NO_STORE = { "cache-control": "no-store" };

const DEFAULT_MAX_JSON_BYTES = 64 * 1024;
const utf8Decoder = new TextDecoder();

export async function readJson(
  req: Request,
  maxBytes = DEFAULT_MAX_JSON_BYTES,
): Promise<unknown> {
  const declared = req.headers.get("content-length");
  if (declared !== null) {
    const len = Number(declared);
    if (Number.isFinite(len) && len > maxBytes) return null;
  }
  const body = req.body;
  if (!body) return req.json().catch(() => null);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
  if (total === 0) return null;
  try {
    return JSON.parse(utf8Decoder.decode(Bun.concatArrayBuffers(chunks)));
  } catch {
    return null;
  }
}
