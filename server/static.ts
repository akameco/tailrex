import { extname, normalize, resolve, sep } from "node:path";
import { methodNotAllowed, notFound } from "./http";

const CONTENT_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".wasm", "application/wasm"],
  [".json", "application/json"],
  [".webmanifest", "application/manifest+json"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".woff2", "font/woff2"],
  [".txt", "text/plain; charset=utf-8"],
]);

const REVALIDATE_EVERY_TIME = { "cache-control": "no-cache" };

export function securityHeaders(frameOrigins: readonly string[] = []): Record<string, string> {
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "connect-src 'self' ws: wss:",
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    ["frame-ancestors 'self'", ...frameOrigins].join(" "),
  ].join("; ");
  const headers: Record<string, string> = {
    "content-security-policy": csp,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };
  if (frameOrigins.length === 0) headers["x-frame-options"] = "SAMEORIGIN";
  return headers;
}

export const parseFrameOrigins = (value: string) =>
  value
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => /^[a-z][a-z0-9+.-]*:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin));

export const contentTypeOf = (path: string) => CONTENT_TYPES.get(extname(path)) ?? "application/octet-stream";

export function servedPath(urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const path = normalize(decoded);
  const withIndex = path.endsWith("/") ? `${path}index.html` : path;
  return withIndex.startsWith("/") && !withIndex.includes("..") ? withIndex : null;
}

const matchesIfNoneMatch = (header: string | null, etag: string) =>
  header !== null &&
  header
    .split(",")
    .map((part) => part.trim())
    .some((candidate) => candidate === "*" || candidate === etag);

export const serveDirectory = (dir: string, frameOrigins: readonly string[] = []) => {
  const rootDir = resolve(dir);
  const baseSecurityHeaders = securityHeaders(frameOrigins);
  return async (req: Request) => {
    if (req.method !== "GET" && req.method !== "HEAD") return methodNotAllowed(["GET", "HEAD"]);
    const path = servedPath(new URL(req.url).pathname);
    if (path === null) return notFound();
    const filePath = resolve(rootDir, `.${path}`);
    if (filePath !== rootDir && !filePath.startsWith(`${rootDir}${sep}`)) return notFound();
    const file = Bun.file(filePath);
    if (!(await file.exists())) return notFound();
    const fileStat = await file.stat();
    const etag = `"${fileStat.size}-${Math.trunc(fileStat.mtimeMs)}"`;
    const headers = {
      "content-type": contentTypeOf(path),
      etag,
      ...REVALIDATE_EVERY_TIME,
      ...baseSecurityHeaders,
    };
    if (matchesIfNoneMatch(req.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
    if (req.method === "HEAD") return new Response(null, { headers: { ...headers, "content-length": String(fileStat.size) } });
    return new Response(file, { headers });
  };
};
