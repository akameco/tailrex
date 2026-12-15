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
export const NO_FRAMING_BY_OTHER_SITES = { "content-security-policy": "frame-ancestors 'self'", "x-frame-options": "SAMEORIGIN" };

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

export const serveDirectory = (dir: string) => async (req: Request) => {
  const path = servedPath(new URL(req.url).pathname);
  if (path === null) return notFound();
  const file = Bun.file(join(dir, path));
  if (!(await file.exists())) return notFound();
  return new Response(file, { headers: { "content-type": contentTypeOf(path), ...REVALIDATE_EVERY_TIME, ...NO_FRAMING_BY_OTHER_SITES } });
};
