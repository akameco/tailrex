import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const OWNER_ONLY_DIR = 0o700;
const OWNER_READ_WRITE = 0o600;

export const PERSISTED_ENV_EXCLUDES = new Set([
  "REX_WEB_STATE_DIR",
  "REX_WEB_APP_DIR",
  "REX_WEB_AUTO_RESTART",
  "REX_WEB_DIST_DIR",
  "REX_WEB_INSTALL_DIR",
  "REX_WEB_BUN_BIN",
]);

export const defaultStateDir = (home = homedir()) => join(home, ".rex-web");

export function resolveStateDir(
  env: Record<string, string | undefined> = process.env,
  home = homedir(),
): string {
  const configured = env.REX_WEB_STATE_DIR?.trim();
  return configured ? configured : defaultStateDir(home);
}

export const envFilePath = (stateDir: string) => join(stateDir, "env");

export const isPersistableRexWebEnvKey = (key: string) =>
  key.startsWith("REX_WEB_") && !PERSISTED_ENV_EXCLUDES.has(key);

function unwrapQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\(["\\])/g, "$1")
      .replace(/\\n/g, "\n");
  }
  return trimmed;
}

export function parseEnvFile(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice("export ".length).trimStart();
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    const value = unwrapQuotes(line.slice(eq + 1));
    result[key] = value;
  }
  return result;
}

function formatEnvValue(key: string, value: string): string {
  if (/[\r\n]/.test(value)) {
    throw new Error(`env value for ${key} must not contain newlines`);
  }
  if (value === "" || /[\s#"'\\]/.test(value)) {
    const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return `"${escaped}"`;
  }
  return value;
}

export function formatEnvFile(entries: Record<string, string>): string {
  const keys = Object.keys(entries).sort();
  if (keys.length === 0) return "";
  return `${keys.map((key) => `${key}=${formatEnvValue(key, entries[key]!)}`).join("\n")}\n`;
}

export function readEnvFile(stateDir: string): Record<string, string> {
  const path = envFilePath(stateDir);
  if (!existsSync(path)) return {};
  return parseEnvFile(readFileSync(path, "utf8"));
}

export function writeEnvFile(stateDir: string, entries: Record<string, string>): void {
  mkdirSync(stateDir, { recursive: true, mode: OWNER_ONLY_DIR });
  const path = envFilePath(stateDir);
  const tmpPath = `${path}.${crypto.randomUUID()}.tmp`;
  writeFileSync(tmpPath, formatEnvFile(entries), { mode: OWNER_READ_WRITE });
  chmodSync(tmpPath, OWNER_READ_WRITE);
  renameSync(tmpPath, path);
}

export function mergeEnvFile(
  stateDir: string,
  updates: Record<string, string | undefined>,
): Record<string, string> {
  const path = envFilePath(stateDir);
  const fileExists = existsSync(path);
  const current = fileExists ? readEnvFile(stateDir) : {};
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(current)) {
    if (isPersistableRexWebEnvKey(key) && value !== "") next[key] = value;
  }

  let changed = false;
  for (const [key, value] of Object.entries(updates)) {
    if (!isPersistableRexWebEnvKey(key) || value === undefined) continue;
    if (value === "") {
      if (key in next) {
        delete next[key];
        changed = true;
      }
    } else if (next[key] !== value) {
      next[key] = value;
      changed = true;
    }
  }

  if (!fileExists && Object.keys(next).length === 0) return {};
  if (changed || !fileExists) writeEnvFile(stateDir, next);
  return next;
}

export function applyStateEnv(
  stateDir: string,
  targetEnv: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const stored = readEnvFile(stateDir);
  const applied: Record<string, string> = {};
  for (const [key, value] of Object.entries(stored)) {
    if (!isPersistableRexWebEnvKey(key)) continue;
    if (targetEnv[key] === undefined) {
      targetEnv[key] = value;
      applied[key] = value;
    }
  }
  return applied;
}
