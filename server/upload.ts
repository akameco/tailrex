import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { badRequest, jsonResponse, textResponse } from "./http";

export const uploadDir = () => process.env.REX_WEB_UPLOAD_DIR ?? join(homedir(), "Downloads", "rex-web");

const DEFAULT_MAX_UPLOAD_MB = 100;
const BYTES_PER_MIB = 1024 * 1024;

export function maxUploadBytes(): number {
  const configuredMb = Number(process.env.REX_WEB_UPLOAD_MAX_MB ?? DEFAULT_MAX_UPLOAD_MB);
  const validMb = Number.isFinite(configuredMb) && configuredMb > 0 ? configuredMb : DEFAULT_MAX_UPLOAD_MB;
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
  const safeExtension = extension.replace(/[^A-Za-z0-9.]/g, "").slice(0, MAX_EXTENSION_LENGTH);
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
  for (let suffix = 2; ; suffix++) yield join(dir, `${stem}-${suffix}${extension}`);
}

export const firstFreePath = (dir: string, name: string) => candidatePaths(dir, name).find((path) => !existsSync(path))!;

const isAlreadyExists = (error: unknown) => Error.isError(error) && (error as NodeJS.ErrnoException).code === "EEXIST";

async function writeWithoutOverwriting(dir: string, name: string, bytes: Uint8Array): Promise<string> {
  await mkdir(dir, { recursive: true, mode: OWNER_ONLY_DIR });
  for (let attempt = 0; ; attempt++) {
    const path = firstFreePath(dir, name);
    try {
      await writeFile(path, bytes, { flag: FAIL_IF_EXISTS, mode: OWNER_ONLY_FILE });
      return path;
    } catch (error) {
      if (!isAlreadyExists(error) || attempt > MAX_NAME_COLLISION_RETRIES) throw error;
    }
  }
}

function requestedName(req: Request): string {
  try {
    return decodeURIComponent(req.headers.get("x-file-name") ?? FALLBACK_NAME);
  } catch {
    return FALLBACK_NAME;
  }
}

async function readBoundedBytes(req: Request, limit: number): Promise<Uint8Array | null> {
  const body = req.body;
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

export async function upload(req: Request): Promise<Response> {
  const limit = maxUploadBytes();
  const contentLength = req.headers.get("content-length");
  if (contentLength === null) return lengthRequired();
  const declaredBytes = Number(contentLength);
  if (!Number.isFinite(declaredBytes)) return lengthRequired();
  if (declaredBytes < 0 || !Number.isInteger(declaredBytes)) return badRequest("invalid content-length");
  if (declaredBytes > limit) return tooLarge();
  const bytes = await readBoundedBytes(req, limit);
  if (bytes === null) return tooLarge();
  const path = await writeWithoutOverwriting(uploadDir(), shellSafeFileName(requestedName(req)), bytes);
  console.log(`upload: ${path} (${bytes.byteLength} bytes)`);
  return jsonResponse({ path });
}
