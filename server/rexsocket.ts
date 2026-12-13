import { existsSync, lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// The local Rex server's Unix socket.
export function rexSocketPath(): string {
  const env = process.env.REX_WEB_SOCKET ?? process.env.REX_SERVER;
  if (env?.startsWith("unix://")) return decodeURIComponent(new URL(env).pathname);
  if (env?.startsWith("/")) return env;
  if (process.platform === "darwin") return join(homedir(), "Library/Application Support/rex/server.sock");
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (runtime) return join(runtime, "rex/server.sock");
  return join(homedir(), ".local/state/rex/server.sock");
}

// Bun's ws+unix:// URLs can't hold a path with spaces, and on macOS the
// socket lives under "Application Support". Link it from a path without one.
export function rexSocketUrl(path: string, stateDir: string): (p: string) => string {
  let target = path;
  if (/\s/.test(path)) {
    mkdirSync(stateDir, { recursive: true });
    const link = join(stateDir, "rex.sock");
    if (/\s/.test(link)) throw new Error(`state dir must not contain spaces: ${stateDir}`);
    let ok = false;
    try {
      ok = lstatSync(link).isSymbolicLink() && readlinkSync(link) === path;
    } catch {}
    if (!ok) {
      if (existsSync(link) || isDanglingLink(link)) unlinkSync(link);
      symlinkSync(path, link);
    }
    target = link;
  }
  return (p: string) => `ws+unix://${target}:${p}`;
}

function isDanglingLink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}
