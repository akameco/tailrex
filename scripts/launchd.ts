import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const LABEL = "dev.rex-web.server";
const USAGE = "usage: bun scripts/launchd.ts install|uninstall";
const root = join(import.meta.dir, "..");
const plist = join(homedir(), "Library/LaunchAgents", `${LABEL}.plist`);
const logFile = join(root, ".rex-web", "server.log");
const domain = `gui/${process.getuid!()}`;
const service = `${domain}/${LABEL}`;
const searchPath = [join(homedir(), ".bun/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].join(":");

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

const escapeXml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

// REX_WEB_* settings in the environment at install time carry over to the
// agent, e.g. REX_WEB_FRAME_ORIGINS=chrome-extension://<id> bun scripts/launchd.ts install
const agentEnv = () =>
  Object.entries({ PATH: searchPath, ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith("REX_WEB_"))) })
    .map(([name, value]) => `<key>${escapeXml(name)}</key><string>${escapeXml(value ?? "")}</string>`)
    .join("");

const agentPlist = () => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${escapeXml(process.execPath)}</string><string>server/server.ts</string></array>
  <key>WorkingDirectory</key><string>${escapeXml(root)}</string>
  <key>EnvironmentVariables</key>
  <dict>${agentEnv()}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${escapeXml(logFile)}</string>
  <key>StandardErrorPath</key><string>${escapeXml(logFile)}</string>
</dict>
</plist>
`;

const waitUntilUnloaded = () => retry(50, 100, () => !launchctlSucceeds("print", service));
const bootstrapWithRetries = () => retry(10, 300, () => launchctlSucceeds("bootstrap", domain, plist));

function install() {
  mkdirSync(join(root, ".rex-web"), { recursive: true });
  writeFileSync(plist, agentPlist());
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
