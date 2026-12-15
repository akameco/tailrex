import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const LAUNCHD_LABEL = "dev.rex-web.server";
const USAGE = "usage: bun scripts/launchd.ts install|uninstall";
const OWNER_READ_WRITE = 0o600;
const root = join(import.meta.dir, "..");
const plist = join(homedir(), "Library/LaunchAgents", `${LAUNCHD_LABEL}.plist`);
const logFile = join(root, ".rex-web", "server.log");
const domain = `gui/${process.getuid?.() ?? 0}`;
const service = `${domain}/${LAUNCHD_LABEL}`;
const searchPath = [join(homedir(), ".bun/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].join(":");

export const plistPath = () => plist;

const launchctl = (...args: string[]) => Bun.spawnSync(["launchctl", ...args], { stdout: "inherit", stderr: "inherit" });
const launchctlSucceeds = (...args: string[]) =>
  Bun.spawnSync(["launchctl", ...args], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;

function retry(attempts: number, intervalMs: number, attempt: () => boolean): boolean {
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

export function agentEnv(env: Record<string, string | undefined> = process.env, pathValue = searchPath): string {
  const rexWebEntries = Object.entries(env).filter(([name]) => name.startsWith("REX_WEB_"));
  return Object.entries({ PATH: pathValue, ...Object.fromEntries(rexWebEntries) })
    .map(([name, value]) => `<key>${escapeXml(name)}</key><string>${escapeXml(value ?? "")}</string>`)
    .join("");
}

export function agentPlist(
  options: {
    execPath?: string;
    workDir?: string;
    logPath?: string;
    env?: Record<string, string | undefined>;
  } = {},
): string {
  const execPath = options.execPath ?? process.execPath;
  const workDir = options.workDir ?? root;
  const logPath = options.logPath ?? logFile;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${escapeXml(execPath)}</string><string>server/server.ts</string></array>
  <key>WorkingDirectory</key><string>${escapeXml(workDir)}</string>
  <key>EnvironmentVariables</key>
  <dict>${agentEnv(options.env)}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${escapeXml(logPath)}</string>
  <key>StandardErrorPath</key><string>${escapeXml(logPath)}</string>
</dict>
</plist>
`;
}

const waitUntilUnloaded = () => retry(50, 100, () => !launchctlSucceeds("print", service));
const bootstrapWithRetries = () => retry(10, 300, () => launchctlSucceeds("bootstrap", domain, plist));

function install() {
  mkdirSync(join(root, ".rex-web"), { recursive: true, mode: 0o700 });
  writeFileSync(plist, agentPlist(), { mode: OWNER_READ_WRITE });
  launchctlSucceeds("bootout", service);
  waitUntilUnloaded();
  if (!bootstrapWithRetries()) {
    launchctl("bootstrap", domain, plist);
    console.error(`couldn't load ${plist}`);
    process.exit(1);
  }
  console.log(`installed ${plist}`);
}

function uninstall() {
  launchctl("bootout", service);
  if (existsSync(plist)) rmSync(plist);
  console.log(`removed ${plist}`);
}

if (import.meta.main) {
  const commands = new Map([
    ["install", install],
    ["uninstall", uninstall],
  ]);
  const command = commands.get(process.argv[2] ?? "");
  if (!command) {
    console.error(USAGE);
    process.exit(1);
  }
  command();
}
