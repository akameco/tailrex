import { extname, normalize, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants } from "node:zlib";
import { methodNotAllowed, notFound } from "./http";

const compressBrotli = promisify(brotliCompress);
const BROTLI_OPTIONS = {
  params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
} as const;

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

const COMPRESSIBLE_EXTENSIONS = new Set([
  ".html",
  ".js",
  ".css",
  ".wasm",
  ".json",
  ".webmanifest",
  ".svg",
  ".txt",
]);
const MIN_COMPRESS_BYTES = 512;
const MAX_COMPRESSED_CACHE_ENTRIES = 64;
const REVALIDATE_EVERY_TIME = { "cache-control": "no-cache" };
const IMMUTABLE_FONT_CACHE = {
  "cache-control": "public, max-age=31536000, immutable",
};

type Encoding = "br" | "zstd" | "gzip";

const ETAG_SUFFIX: Record<Encoding, string> = {
  br: "br",
  zstd: "zst",
  gzip: "gz",
};

export function securityHeaders(
  frameOrigins: readonly string[] = [],
): Record<string, string> {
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
    .filter((origin) =>
      /^[a-z][a-z0-9+.-]*:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin),
    );

export const contentTypeOf = (path: string) =>
  CONTENT_TYPES.get(extname(path)) ?? "application/octet-stream";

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
  return withIndex.startsWith("/") && !withIndex.includes("..")
    ? withIndex
    : null;
}

const stripWeak = (tag: string) => (tag.startsWith("W/") ? tag.slice(2) : tag);

const matchesIfNoneMatch = (header: string | null, etag: string) => {
  if (header === null) return false;
  const normalized = stripWeak(etag);
  return header
    .split(",")
    .map((part) => part.trim())
    .some(
      (candidate) => candidate === "*" || stripWeak(candidate) === normalized,
    );
};

function preferredEncoding(header: string | null): Encoding | null {
  if (!header) return null;
  let acceptsBr = false;
  let acceptsZstd = false;
  let acceptsGzip = false;
  for (const rawPart of header.split(",")) {
    const [rawName, ...params] = rawPart.trim().split(";");
    const name = rawName?.trim().toLowerCase();
    if (name !== "br" && name !== "zstd" && name !== "gzip") continue;
    const qParam = params.find((p) => p.trim().toLowerCase().startsWith("q="));
    if (qParam) {
      const q = Number(qParam.split("=")[1]);
      if (Number.isFinite(q) && q === 0) continue;
    }
    if (name === "br") acceptsBr = true;
    else if (name === "zstd") acceptsZstd = true;
    else acceptsGzip = true;
  }
  if (acceptsBr) return "br";
  if (acceptsZstd) return "zstd";
  if (acceptsGzip) return "gzip";
  return null;
}

function cacheControlFor(path: string, extension: string) {
  return extension === ".woff2" && path.startsWith("/fonts/")
    ? IMMUTABLE_FONT_CACHE
    : REVALIDATE_EVERY_TIME;
}

export const serveDirectory = (
  dir: string,
  frameOrigins: readonly string[] = [],
) => {
  const rootDir = resolve(dir);
  const baseSecurityHeaders = securityHeaders(frameOrigins);
  const compressedCache = new Map<string, Uint8Array<ArrayBuffer>>();
  const compressedInflight = new Map<
    string,
    Promise<Uint8Array<ArrayBuffer>>
  >();

  const getCompressed = async (
    filePath: string,
    file: ReturnType<typeof Bun.file>,
    size: number,
    mtimeMs: number,
    encoding: Encoding,
  ) => {
    const key = `${filePath}|${size}|${mtimeMs}|${encoding}`;
    const hit = compressedCache.get(key);
    if (hit) return hit;
    const inflight = compressedInflight.get(key);
    if (inflight) return inflight;
    const task = (async () => {
      try {
        const raw = await file.bytes();
        const compressed =
          encoding === "br"
            ? await compressBrotli(raw, BROTLI_OPTIONS)
            : encoding === "zstd"
              ? await Bun.zstdCompress(raw)
              : Bun.gzipSync(raw);
        const out =
          compressed.byteLength < raw.byteLength
            ? new Uint8Array(compressed)
            : new Uint8Array(0);
        if (compressedCache.size >= MAX_COMPRESSED_CACHE_ENTRIES) {
          const oldest = compressedCache.keys().next().value;
          if (oldest !== undefined) compressedCache.delete(oldest);
        }
        compressedCache.set(key, out);
        return out;
      } finally {
        compressedInflight.delete(key);
      }
    })();
    compressedInflight.set(key, task);
    return task;
  };

  return async (req: Request) => {
    if (req.method !== "GET" && req.method !== "HEAD")
      return methodNotAllowed(["GET", "HEAD"]);
    const path = servedPath(new URL(req.url).pathname);
    if (path === null) return notFound();
    const filePath = resolve(rootDir, `.${path}`);
    if (filePath !== rootDir && !filePath.startsWith(`${rootDir}${sep}`))
      return notFound();

    const file = Bun.file(filePath);
    let fileStat: Awaited<ReturnType<typeof file.stat>>;
    try {
      fileStat = await file.stat();
    } catch {
      return notFound();
    }
    if (!fileStat.isFile()) return notFound();

    const extension = extname(path);
    const baseEtag = `"${fileStat.size}-${Math.trunc(fileStat.mtimeMs)}"`;
    const encoding =
      COMPRESSIBLE_EXTENSIONS.has(extension) &&
      fileStat.size >= MIN_COMPRESS_BYTES
        ? preferredEncoding(req.headers.get("accept-encoding"))
        : null;

    let compressedBody: Uint8Array<ArrayBuffer> | null = null;
    if (encoding) {
      const candidate = await getCompressed(
        filePath,
        file,
        fileStat.size,
        fileStat.mtimeMs,
        encoding,
      );
      if (candidate.byteLength > 0) compressedBody = candidate;
    }

    const etag =
      compressedBody && encoding
        ? `"${fileStat.size}-${Math.trunc(fileStat.mtimeMs)}-${ETAG_SUFFIX[encoding]}"`
        : baseEtag;
    const headers: Record<string, string> = {
      "content-type": contentTypeOf(path),
      etag,
      ...(COMPRESSIBLE_EXTENSIONS.has(extension)
        ? { vary: "Accept-Encoding" }
        : {}),
      ...(compressedBody && encoding ? { "content-encoding": encoding } : {}),
      ...cacheControlFor(path, extension),
      ...baseSecurityHeaders,
    };

    if (matchesIfNoneMatch(req.headers.get("if-none-match"), etag))
      return new Response(null, { status: 304, headers });
    const length = compressedBody ? compressedBody.byteLength : fileStat.size;
    if (req.method === "HEAD")
      return new Response(null, {
        headers: { ...headers, "content-length": String(length) },
      });
    return new Response(compressedBody ?? file, { headers });
  };
};
