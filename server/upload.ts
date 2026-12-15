// Files sent from the phone (the 📎 key or Android's share sheet) are saved
// on this Mac, and the app types their paths into the terminal, the way a
// file dropped on a desktop terminal works. Claude Code, for one, reads an
// image from a pasted path.

import { existsSync, mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join } from "node:path";

export const uploadDir = () => process.env.REX_WEB_UPLOAD_DIR ?? join(homedir(), "Downloads", "rex-web");
const maxBytes = Number(process.env.REX_WEB_UPLOAD_MAX_MB ?? 100) * 1024 * 1024;

// A file name that is safe to type into a shell unquoted: letters, digits,
// dot, dash, underscore. Keeps the extension; falls back to "file".
export function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const ext = extname(base).replace(/[^A-Za-z0-9.]/g, "").slice(0, 12);
  const stem = base
    .slice(0, base.length - extname(base).length)
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}._-]+/gu, "_")
    .replace(/^[._-]+|_+$/g, "")
    .slice(0, 80);
  return `${stem || "file"}${ext}`;
}

// A path in dir for name that doesn't exist yet: name, name-2, name-3, ...
export function freePath(dir: string, name: string): string {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let p = join(dir, name);
  for (let i = 2; existsSync(p); i++) p = join(dir, `${stem}-${i}${ext}`);
  return p;
}

// POST /api/upload with the raw bytes as the body and the file name in
// X-File-Name (URI-encoded). Answers { path }.
export async function upload(req: Request): Promise<Response> {
  const size = Number(req.headers.get("content-length") ?? NaN);
  if (!Number.isFinite(size)) return new Response("length required\n", { status: 411 });
  if (size > maxBytes) return new Response("too large\n", { status: 413 });
  let name = "file";
  try {
    name = decodeURIComponent(req.headers.get("x-file-name") ?? "file");
  } catch {}
  const bytes = await req.arrayBuffer();
  if (bytes.byteLength > maxBytes) return new Response("too large\n", { status: 413 });
  const dir = uploadDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // "wx" fails if the file exists, so another upload that picked the same
  // name a moment ago makes this one try the next.
  let path = "";
  for (let tries = 0; ; tries++) {
    path = freePath(dir, safeName(name));
    try {
      await writeFile(path, new Uint8Array(bytes), { flag: "wx", mode: 0o600 });
      break;
    } catch (err: any) {
      if (err?.code !== "EEXIST" || tries > 20) throw err;
    }
  }
  console.log(`upload: ${path} (${bytes.byteLength} bytes)`);
  return Response.json({ path });
}
