import { extname, join, normalize } from "node:path";
import { notFound } from "./http";

const CONTENT_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".wasm", "application/wasm"],
  [".json", "application/json"],
  [".webmanifest", "application/manifest+json"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
]);

const REVALIDATE_EVERY_TIME = { "cache-control": "no-cache" };

// Only this app may frame itself, plus the origins in REX_WEB_FRAME_ORIGINS
// (such as a browser extension's side panel). Anything else could overlay it
// and steal taps on a terminal. X-Frame-Options can't list origins, so it is
// sent only when no other origin is allowed.
export function framingHeaders(frameOrigins: readonly string[]): Record<string, string> {
  const csp = { "content-security-policy": ["frame-ancestors 'self'", ...frameOrigins].join(" ") };
  return frameOrigins.length ? csp : { ...csp, "x-frame-options": "SAMEORIGIN" };
}

// Origins look like scheme://host[:port]; anything else (spaces, quotes,
// wildcards, paths) is dropped so it can't widen the policy.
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
  const path = normalize(decoded);
  const withIndex = path.endsWith("/") ? `${path}index.html` : path;
  return withIndex.startsWith("/") && !withIndex.includes("..") ? withIndex : null;
}

export const serveDirectory = (dir: string, frameOrigins: readonly string[] = []) => async (req: Request) => {
  const path = servedPath(new URL(req.url).pathname);
  if (path === null) return notFound();
  const file = Bun.file(join(dir, path));
  if (!(await file.exists())) return notFound();
  return new Response(file, { headers: { "content-type": contentTypeOf(path), ...REVALIDATE_EVERY_TIME, ...framingHeaders(frameOrigins) } });
};
