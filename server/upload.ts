import { existsSync } from "node:fs";
import { mkdir, open, unlink } from "node:fs/promises";
import { extname, join } from "node:path";
import { badRequest, jsonResponse, textResponse } from "./http";

const DEFAULT_UPLOAD_DIR = "/tmp/tailrex";

export const uploadDir = () =>
  process.env.TAILREX_UPLOAD_DIR ?? DEFAULT_UPLOAD_DIR;

// A directory the user chose, such as ~/Downloads, can hold files that
// tailrex didn't write.
export const expiringUploadDir = (
  env: Record<string, string | undefined> = process.env,
): string | null =>
  env.TAILREX_UPLOAD_DIR === undefined ? DEFAULT_UPLOAD_DIR : null;

const DEFAULT_MAX_UPLOAD_MB = 100;
const BYTES_PER_MIB = 1024 * 1024;

export function maxUploadBytes(): number {
  const configuredMb = Number(
    process.env.TAILREX_UPLOAD_MAX_MB ?? DEFAULT_MAX_UPLOAD_MB,
  );
  const validMb =
    Number.isFinite(configuredMb) && configuredMb > 0
      ? configuredMb
      : DEFAULT_MAX_UPLOAD_MB;
  return Math.floor(validMb * BYTES_PER_MIB);
}

const FALLBACK_NAME = "file";
const MAX_EXTENSION_LENGTH = 12;
const MAX_STEM_LENGTH = 80;
const MAX_NAME_COLLISION_RETRIES = 20;
const FAIL_IF_EXISTS = "wx";
const OWNER_ONLY_DIR = 0o700;
const OWNER_ONLY_FILE = 0o600;

const lengthRequired = () => textResponse(411, "length required");
const tooLarge = () => textResponse(413, "too large");

export function shellSafeFileName(name: string): string {
  const base = name.split(/[\\/]/).at(-1) ?? "";
  const extension = extname(base);
  const safeExtension = extension
    .replace(/[^A-Za-z0-9.]/g, "")
    .slice(0, MAX_EXTENSION_LENGTH);
  const safeStem = base
    .slice(0, base.length - extension.length)
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}._-]+/gu, "_")
    .replace(/^[._-]+|_+$/g, "")
    .slice(0, MAX_STEM_LENGTH);
  return `${safeStem || FALLBACK_NAME}${safeExtension}`;
}

function* candidatePaths(dir: string, name: string) {
  const extension = extname(name);
  const stem = name.slice(0, name.length - extension.length);
  yield join(dir, name);
  for (let suffix = 2; ; suffix++)
    yield join(dir, `${stem}-${suffix}${extension}`);
}

export const firstFreePath = (dir: string, name: string) =>
  candidatePaths(dir, name).find((path) => !existsSync(path))!;

const isAlreadyExists = (error: unknown) =>
  Error.isError(error) && (error as NodeJS.ErrnoException).code === "EEXIST";

async function openUniqueFile(dir: string, name: string) {
  await mkdir(dir, { recursive: true, mode: OWNER_ONLY_DIR });
  let attempt = 0;
  for (const path of candidatePaths(dir, name)) {
    try {
      const handle = await open(path, FAIL_IF_EXISTS, OWNER_ONLY_FILE);
      return { path, handle };
    } catch (error) {
      if (!isAlreadyExists(error) || attempt++ > MAX_NAME_COLLISION_RETRIES)
        throw error;
    }
  }
  throw new Error("unreachable");
}

function requestedName(req: Request): string {
  try {
    return decodeURIComponent(req.headers.get("x-file-name") ?? FALLBACK_NAME);
  } catch {
    return FALLBACK_NAME;
  }
}

async function streamToUniqueFile(
  dir: string,
  name: string,
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<{ path: string; bytes: number } | null> {
  const { path, handle } = await openUniqueFile(dir, name);
  if (!body) {
    await handle.close();
    return { path, bytes: 0 };
  }
  const reader = body.getReader();
  let total = 0;
  let closed = false;
  const closeAndCleanup = async () => {
    if (!closed) {
      closed = true;
      await handle.close().catch(() => {});
    }
    await unlink(path).catch(() => {});
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        await closeAndCleanup();
        return null;
      }
      await handle.write(value);
    }
    closed = true;
    await handle.close();
    return { path, bytes: total };
  } catch (error) {
    await reader.cancel().catch(() => {});
    await closeAndCleanup();
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export async function upload(req: Request): Promise<Response> {
  const limit = maxUploadBytes();
  const contentLength = req.headers.get("content-length");
  if (contentLength === null) return lengthRequired();
  const declaredBytes = Number(contentLength);
  if (!Number.isFinite(declaredBytes)) return lengthRequired();
  if (declaredBytes < 0 || !Number.isInteger(declaredBytes))
    return badRequest("invalid content-length");
  if (declaredBytes > limit) return tooLarge();
  const saved = await streamToUniqueFile(
    uploadDir(),
    shellSafeFileName(requestedName(req)),
    req.body,
    limit,
  );
  if (saved === null) return tooLarge();
  console.log(`upload: ${saved.path} (${saved.bytes} bytes)`);
  return jsonResponse({ path: saved.path });
}
