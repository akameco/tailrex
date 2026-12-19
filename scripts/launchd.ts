import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { resolveStateDir } from "../server/config";
import { decodeXmlEntities } from "../server/fs-utils";

export const LAUNCHD_LABEL = "dev.tailrex.server";
const USAGE = "usage: bun scripts/launchd.ts install|uninstall|restart";
const OWNER_ONLY_DIR = 0o700;
const OWNER_READ_WRITE = 0o600;
const DEFAULT_THROTTLE_INTERVAL = 5;
const root = join(import.meta.dir, "..");

const defaultSearchPathDirs = (home = homedir()) => [
  join(home, ".bun/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
];

export type LaunchdOptions = {
  label?: string;
  env?: Record<string, string | undefined>;
  home?: string;
  stateDir?: string;
  appDir?: string;
  serverEntry?: string;
  execPath?: string;
  workDir?: string;
  logPath?: string;
  throttleInterval?: number;
};

export function plistPath(
  options: {
    label?: string;
    env?: Record<string, string | undefined>;
    home?: string;
  } = {},
): string {
  const env = options.env ?? process.env;
  const configured = env.TAILREX_LAUNCHD_PLIST?.trim();
  if (configured) return configured;
  const label =
    options.label ?? (env.TAILREX_LAUNCHD_LABEL?.trim() || LAUNCHD_LABEL);
  const home = options.home ?? homedir();
  return join(home, "Library/LaunchAgents", `${label}.plist`);
}

function serviceTarget(
  options: { label?: string; env?: Record<string, string | undefined> } = {},
) {
  const env = options.env ?? process.env;
  const label =
    options.label ?? (env.TAILREX_LAUNCHD_LABEL?.trim() || LAUNCHD_LABEL);
  const domain = `gui/${process.getuid?.() ?? 0}`;
  return { label, domain, service: `${domain}/${label}` };
}

const launchctl = (...args: string[]) =>
  Bun.spawnSync(["launchctl", ...args], {
    stdout: "inherit",
    stderr: "inherit",
  });
const launchctlSucceeds = (...args: string[]) =>
  Bun.spawnSync(["launchctl", ...args], { stdout: "ignore", stderr: "ignore" })
    .exitCode === 0;

function retry(
  attempts: number,
  intervalMs: number,
  attempt: () => boolean,
): boolean {
  for (let i = 0; i < attempts; i++) {
    if (attempt()) return true;
    Bun.sleepSync(intervalMs);
  }
  return false;
}

export const escapeXml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

export const unescapeXml = decodeXmlEntities;

function brewPrefixOf(path: string | undefined): string | null {
  if (!path) return null;
  if (path.startsWith("/opt/homebrew/")) return "/opt/homebrew";
  if (
    path.startsWith("/usr/local/opt/") ||
    path.startsWith("/usr/local/Cellar/")
  )
    return "/usr/local";
  return null;
}

export function resolveStableBunPath(
  options: {
    env?: Record<string, string | undefined>;
    which?: (cmd: string) => string | null;
    execPath?: string;
    exists?: (path: string) => boolean;
    appDir?: string;
  } = {},
): string {
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  const which = options.which ?? ((cmd: string) => Bun.which(cmd));

  const configured = env.TAILREX_BUN_BIN?.trim();
  if (configured && exists(configured)) return configured;

  const prefix = brewPrefixOf(options.appDir);
  if (prefix) {
    for (const candidate of [
      join(prefix, "opt/bun/bin/bun"),
      join(prefix, "bin/bun"),
    ]) {
      if (exists(candidate)) return candidate;
    }
  }

  const fromPath = which("bun");
  if (fromPath) return fromPath;

  return options.execPath ?? process.execPath;
}

function buildSearchPath(execPath: string, home = homedir()): string {
  const execDir = dirname(execPath);
  const dirs = execDir
    ? [execDir, ...defaultSearchPathDirs(home)]
    : defaultSearchPathDirs(home);
  return [...new Set(dirs)].join(":");
}

export function agentEnv(
  env: Record<string, string | undefined> = process.env,
  pathValue = defaultSearchPathDirs().join(":"),
): string {
  const tailrexEntries = Object.entries(env).filter(
    ([name, value]) => name.startsWith("TAILREX_") && value !== undefined,
  );
  return Object.entries({
    PATH: pathValue,
    ...Object.fromEntries(tailrexEntries),
  })
    .map(
      ([name, value]) =>
        `<key>${escapeXml(name)}</key><string>${escapeXml(value ?? "")}</string>`,
    )
    .join("");
}

export function agentPlist(options: LaunchdOptions = {}): string {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const label =
    options.label ?? (env.TAILREX_LAUNCHD_LABEL?.trim() || LAUNCHD_LABEL);
  const execPath =
    options.execPath ?? resolveStableBunPath({ env, appDir: options.appDir });
  const stateDir =
    options.stateDir ?? (options.env ? undefined : resolveStateDir(env, home));
  const workDir = options.workDir ?? stateDir ?? root;
  const logPath =
    options.logPath ??
    (stateDir
      ? join(stateDir, "server.log")
      : join(resolveStateDir(env, home), "server.log"));
  const serverEntry = options.serverEntry ?? "server/server.ts";
  const throttleInterval =
    options.throttleInterval ?? DEFAULT_THROTTLE_INTERVAL;

  const extraEnv: Record<string, string | undefined> = { ...env };
  if (options.stateDir) extraEnv.TAILREX_STATE_DIR = options.stateDir;
  if (options.appDir) {
    extraEnv.TAILREX_APP_DIR = options.appDir;
    extraEnv.TAILREX_AUTO_RESTART = "1";
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${escapeXml(label)}</string>
  <key>ProgramArguments</key>
  <array><string>${escapeXml(execPath)}</string><string>${escapeXml(serverEntry)}</string></array>
  <key>WorkingDirectory</key><string>${escapeXml(workDir)}</string>
  <key>EnvironmentVariables</key>
  <dict>${agentEnv(extraEnv, buildSearchPath(execPath, home))}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>${throttleInterval}</integer>
  <key>StandardOutPath</key><string>${escapeXml(logPath)}</string>
  <key>StandardErrorPath</key><string>${escapeXml(logPath)}</string>
</dict>
</plist>
`;
}

export function parsePlistEnv(xml: string): Record<string, string> {
  const dictMatch = xml.match(
    /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/,
  );
  if (!dictMatch) return {};
  const result: Record<string, string> = {};
  const pairRegex = /<key>([^<]*)<\/key>\s*<string>([^<]*)<\/string>/g;
  for (const match of dictMatch[1]!.matchAll(pairRegex)) {
    const key = unescapeXml(match[1]!);
    const value = unescapeXml(match[2]!);
    result[key] = value;
  }
  return result;
}

export function parsePlistWorkDir(xml: string): string | null {
  const match = xml.match(
    /<key>WorkingDirectory<\/key>\s*<string>([^<]*)<\/string>/,
  );
  return match ? unescapeXml(match[1]!) : null;
}

const waitUntilUnloaded = (service: string) =>
  retry(50, 100, () => !launchctlSucceeds("print", service));
const bootstrapWithRetries = (domain: string, plist: string) =>
  retry(10, 300, () => launchctlSucceeds("bootstrap", domain, plist));

export function isLaunchAgentLoaded(
  options: {
    label?: string;
    env?: Record<string, string | undefined>;
    home?: string;
  } = {},
): boolean {
  const plist = plistPath(options);
  const { service } = serviceTarget(options);
  return existsSync(plist) && launchctlSucceeds("print", service);
}

export function installLaunchAgent(options: LaunchdOptions = {}): string {
  const env = options.env ?? process.env;
  const stateDir = options.stateDir ?? resolveStateDir(env, options.home);
  const plist = plistPath(options);
  const { domain, service } = serviceTarget(options);

  mkdirSync(stateDir, { recursive: true, mode: OWNER_ONLY_DIR });
  mkdirSync(dirname(plist), { recursive: true });
  writeFileSync(plist, agentPlist({ ...options, stateDir }), {
    mode: OWNER_READ_WRITE,
  });
  chmodSync(plist, OWNER_READ_WRITE);
  launchctlSucceeds("bootout", service);
  waitUntilUnloaded(service);
  if (!bootstrapWithRetries(domain, plist)) {
    launchctl("bootstrap", domain, plist);
    throw new Error(`couldn't load ${plist}`);
  }
  return plist;
}

export function restartLaunchAgent(
  options: {
    label?: string;
    env?: Record<string, string | undefined>;
    home?: string;
  } = {},
): boolean {
  const plist = plistPath(options);
  if (!existsSync(plist)) return false;
  const { domain, service } = serviceTarget(options);
  if (launchctlSucceeds("kickstart", "-k", service)) return true;
  launchctlSucceeds("bootout", service);
  waitUntilUnloaded(service);
  return bootstrapWithRetries(domain, plist);
}

export function uninstallLaunchAgent(
  options: {
    label?: string;
    env?: Record<string, string | undefined>;
    home?: string;
  } = {},
): boolean {
  const plist = plistPath(options);
  const { service } = serviceTarget(options);
  launchctlSucceeds("bootout", service);
  waitUntilUnloaded(service);
  if (!existsSync(plist)) return false;
  rmSync(plist);
  return true;
}

if (import.meta.main) {
  const cmd = process.argv[2] ?? "";
  if (cmd === "install") {
    const plist = installLaunchAgent();
    console.log(`installed ${plist}`);
  } else if (cmd === "uninstall") {
    const plist = plistPath();
    uninstallLaunchAgent();
    console.log(`removed ${plist}`);
  } else if (cmd === "restart") {
    if (!restartLaunchAgent()) {
      console.error(`LaunchAgent is not installed (${plistPath()})`);
      process.exit(1);
    }
    console.log(`restarted ${LAUNCHD_LABEL}`);
  } else {
    console.error(USAGE);
    process.exit(1);
  }
}
