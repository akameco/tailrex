import {
  lstatSync,
  mkdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function rexSocketPath(): string {
  const configured = process.env.TAILREX_SOCKET ?? process.env.REX_SERVER;
  if (configured?.startsWith("unix://"))
    return decodeURIComponent(new URL(configured).pathname);
  if (configured?.startsWith("/")) return configured;
  if (process.platform === "darwin")
    return join(homedir(), "Library/Application Support/rex/server.sock");
  const runtimeDir = process.env.XDG_RUNTIME_DIR;
  return runtimeDir
    ? join(runtimeDir, "rex/server.sock")
    : join(homedir(), ".local/state/rex/server.sock");
}

const hasWhitespace = (path: string) => /\s/.test(path);

export function rexSocketUrl(
  socketPath: string,
  stateDir: string,
): (path: string) => string {
  const wsUnixPath = hasWhitespace(socketPath)
    ? linkWithoutWhitespace(socketPath, stateDir)
    : socketPath;
  return (path) => `ws+unix://${wsUnixPath}:${path}`;
}

function linkWithoutWhitespace(target: string, stateDir: string): string {
  mkdirSync(stateDir, { recursive: true });
  const link = join(stateDir, "rex.sock");
  if (hasWhitespace(link))
    throw new Error(`state dir must not contain spaces: ${stateDir}`);
  if (!isSymlinkTo(link, target)) {
    rmSync(link, { force: true });
    symlinkSync(target, link);
  }
  return link;
}

function isSymlinkTo(link: string, target: string): boolean {
  try {
    return lstatSync(link).isSymbolicLink() && readlinkSync(link) === target;
  } catch {
    return false;
  }
}
