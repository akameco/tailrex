// One-step setup on a Mac:
//   bun run setup              build, keep the server running, publish it on the tailnet
//   bun run setup --no-serve   the same, without touching `tailscale serve`
//   bun run setup uninstall    stop the server and take it off the tailnet
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const args = process.argv.slice(2);
const httpsPort = process.env.REX_WEB_HTTPS_PORT ?? "7443";
const port = process.env.REX_WEB_PORT ?? "7298";
const wasm = join(root, "vt/zig-out/bin/rexvt.wasm");
const releaseWasm = "https://github.com/akameco/rex-web/releases/latest/download/rexvt.wasm";

const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const ok = (s: string) => console.log(`\x1b[32m✓\x1b[0m ${s}`);
const warn = (s: string) => console.log(`\x1b[33m!\x1b[0m ${s}`);
function fail(s: string): never {
  console.error(`\x1b[31m✗\x1b[0m ${s}`);
  process.exit(1);
}

const has = (cmd: string) => Bun.which(cmd) !== null;
function run(cmd: string[], quiet = false) {
  const p = Bun.spawnSync(cmd, { cwd: root, stdout: quiet ? "pipe" : "inherit", stderr: quiet ? "pipe" : "inherit" });
  return { ok: p.exitCode === 0, out: p.stdout?.toString() ?? "" };
}
const tailscale = has("tailscale") ? "tailscale" : existsSync("/Applications/Tailscale.app/Contents/MacOS/Tailscale") ? "/Applications/Tailscale.app/Contents/MacOS/Tailscale" : null;

if (args[0] === "uninstall") {
  run(["bun", "scripts/launchd.ts", "uninstall"]);
  if (tailscale) run([tailscale, "serve", `--https=${httpsPort}`, "off"]);
  ok("stopped. Settings and keys in .rex-web/ are kept; delete the folder to forget them.");
  process.exit(0);
}

console.log(bold("rex-web setup\n"));

// 1. What it needs.
if (process.platform !== "darwin") fail("rex-web runs next to Rex on macOS.");
const sock = process.env.REX_SOCKET ?? join(homedir(), "Library/Application Support/rex/server.sock");
if (existsSync(sock)) ok("Rex is running");
else warn(`Rex's socket isn't at ${sock}. Start Rex; the server will connect when it's up.`);
if (!tailscale && !args.includes("--no-serve")) fail("Tailscale isn't installed. Install it from https://tailscale.com/download, or pass --no-serve.");

// 2. The terminal engine: build it with zig, or take the released build.
if (existsSync(wasm)) ok("libghostty-vt (wasm) is built");
else if (has("zig")) {
  console.log("Building libghostty-vt with zig (the first build downloads Ghostty's source)…");
  if (!run(["bun", "run", "build:vt"]).ok) fail("zig build failed");
  ok("built libghostty-vt");
} else {
  console.log("zig isn't installed: downloading the released rexvt.wasm…");
  const res = await fetch(releaseWasm);
  if (!res.ok) fail(`couldn't download ${releaseWasm} (${res.status}). Install zig 0.17 and run again.`);
  mkdirSync(join(root, "vt/zig-out/bin"), { recursive: true });
  await Bun.write(wasm, res);
  ok("downloaded rexvt.wasm");
}

// 3. The app.
if (!run(["bun", "install", "--frozen-lockfile"], true).ok && !run(["bun", "install"]).ok) fail("bun install failed");
if (!run(["bun", "run", "build:web"], true).ok) fail("bun run build:web failed");
ok("built the app into dist/");

// 4. Keep the server running.
if (!run(["bun", "scripts/launchd.ts", "install"], true).ok) fail("couldn't install the LaunchAgent");
let up = false;
for (let i = 0; i < 20 && !up; i++) {
  await Bun.sleep(250);
  up = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.ok, () => false);
}
if (!up) fail(`the server didn't start. See ${join(root, ".rex-web/server.log")}`);
ok(`server running on http://127.0.0.1:${port} (LaunchAgent dev.rex-web.server)`);

// 5. Publish it inside the tailnet only.
if (args.includes("--no-serve") || !tailscale) {
  console.log(`\nOpen http://127.0.0.1:${port}/ on this Mac.`);
  process.exit(0);
}
if (!run([tailscale, "serve", "--bg", `--https=${httpsPort}`, `http://127.0.0.1:${port}`], true).ok) {
  fail(`tailscale serve failed. Is Tailscale logged in? Try: ${tailscale} serve --bg --https=${httpsPort} http://127.0.0.1:${port}`);
}
const status = run([tailscale, "status", "--self", "--json"], true);
const dns = status.ok ? String(JSON.parse(status.out).Self?.DNSName ?? "").replace(/\.$/, "") : "";
const url = dns ? `https://${dns}:${httpsPort}/` : `https://<this-mac>.<tailnet>.ts.net:${httpsPort}/`;
ok("published on your tailnet (not the internet)");

console.log(`
${bold("Done.")} On your phone:
  1. Install Tailscale and log in to the same tailnet
  2. Open ${bold(url)} in Chrome
  3. Menu → "Add to Home screen"
`);
