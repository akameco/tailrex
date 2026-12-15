// Keeps the rex-web server running on macOS with a LaunchAgent.
//   bun scripts/launchd.ts install     write the agent and start it
//   bun scripts/launchd.ts uninstall   stop it and remove the agent
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const label = "dev.rex-web.server";
const root = join(import.meta.dir, "..");
const plist = join(homedir(), "Library/LaunchAgents", `${label}.plist`);
const logDir = join(root, ".rex-web");
const domain = `gui/${process.getuid!()}`;

const launchctl = (...args: string[]) => Bun.spawnSync(["launchctl", ...args], { stdout: "inherit", stderr: "inherit" });

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

const cmd = process.argv[2];
if (cmd === "install") {
  mkdirSync(logDir, { recursive: true });
  const path = [join(homedir(), ".bun/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].join(":");
  writeFileSync(
    plist,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array><string>${esc(process.execPath)}</string><string>server/server.ts</string></array>
  <key>WorkingDirectory</key><string>${esc(root)}</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${esc(path)}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${esc(join(logDir, "server.log"))}</string>
  <key>StandardErrorPath</key><string>${esc(join(logDir, "server.log"))}</string>
</dict>
</plist>
`,
  );
  // bootout returns before the old agent is gone, and bootstrap fails until
  // it is: wait for it, then retry a few times.
  const quiet = (...args: string[]) => Bun.spawnSync(["launchctl", ...args], { stdout: "ignore", stderr: "ignore" }).exitCode;
  quiet("bootout", `${domain}/${label}`);
  for (let i = 0; i < 50 && quiet("print", `${domain}/${label}`) === 0; i++) Bun.sleepSync(100);
  let loaded = false;
  for (let i = 0; i < 10 && !loaded; i++) {
    loaded = quiet("bootstrap", domain, plist) === 0;
    if (!loaded) Bun.sleepSync(300);
  }
  if (!loaded) {
    launchctl("bootstrap", domain, plist);
    console.error(`couldn't load ${plist}`);
    process.exit(1);
  }
  console.log(`installed ${plist}`);
} else if (cmd === "uninstall") {
  launchctl("bootout", `${domain}/${label}`);
  if (existsSync(plist)) rmSync(plist);
  console.log(`removed ${plist}`);
} else {
  console.error("usage: bun scripts/launchd.ts install|uninstall");
  process.exit(1);
}
