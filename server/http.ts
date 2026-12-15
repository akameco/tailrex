const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
} as const;

export const textResponse = (status: number, message: string) =>
  new Response(`${message}\n`, { status, headers: SECURITY_HEADERS });

export const jsonResponse = (data: unknown, init: ResponseInit = {}) =>
  Response.json(data, { ...init, headers: { ...SECURITY_HEADERS, ...init.headers } });

export const methodNotAllowed = (allowed: readonly string[]) =>
  new Response("method not allowed\n", { status: 405, headers: { allow: allowed.join(", "), ...SECURITY_HEADERS } });

export const badRequest = (message: string) => textResponse(400, message);
export const forbidden = (why: string) => textResponse(403, `forbidden: ${why}`);
export const notFound = () => textResponse(404, "not found");

export const NO_STORE = { "cache-control": "no-store" };

export const readJson = (req: Request): Promise<unknown> => req.json().catch(() => null);
