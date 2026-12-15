import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { rexSocketPath } from "../server/rexsocket";
import { LAUNCHD_LABEL, plistPath } from "./launchd";

const root = join(import.meta.dir, "..");
const args = process.argv.slice(2);
const httpsPort = process.env.REX_WEB_HTTPS_PORT ?? "7443";
const port = process.env.REX_WEB_PORT ?? "7298";
const localUrl = `http://127.0.0.1:${port}`;
const wasm = join(root, "vt/zig-out/bin/rexvt.wasm");
const RELEASED_WASM_URL = "https://github.com/akameco/rex-web/releases/latest/download/rexvt.wasm";
const TAILSCALE_APP_CLI = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const SERVER_START_ATTEMPTS = 20;
const SERVER_START_INTERVAL_MS = 250;
const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d] as const;

const command = args[0] ?? "";
const skipsTailscaleServe = args.includes("--no-serve");

const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const ok = (s: string) => console.log(`\x1b[32m✓\x1b[0m ${s}`);
const warn = (s: string) => console.log(`\x1b[33m!\x1b[0m ${s}`);
const bad = (s: string) => console.error(`\x1b[31m✗\x1b[0m ${s}`);
function fail(s: string): never {
  bad(s);
  process.exit(1);
}

const has = (cmd: string) => Bun.which(cmd) !== null;
function run(cmd: string[], { quiet = false } = {}) {
  const output = quiet ? "pipe" : "inherit";
  const proc = Bun.spawnSync(cmd, { cwd: root, stdout: output, stderr: output });
  return { ok: proc.exitCode === 0, out: proc.stdout?.toString() ?? "" };
}
const quietly = { quiet: true };

const tailscale = has("tailscale") ? "tailscale" : existsSync(TAILSCALE_APP_CLI) ? TAILSCALE_APP_CLI : null;

function uninstall(): never {
  run(["bun", "scripts/launchd.ts", "uninstall"]);
  if (tailscale) run([tailscale, "serve", `--https=${httpsPort}`, "off"]);
  ok("stopped. Settings and keys in .rex-web/ are kept; delete the folder to forget them.");
  process.exit(0);
}

function hasWasmMagic(bytes: Uint8Array): boolean {
  return bytes.byteLength >= WASM_MAGIC.length && WASM_MAGIC.every((byte, index) => bytes[index] === byte);
}

function checkRequirements() {
  if (process.platform !== "darwin") fail("rex-web runs next to Rex on macOS.");
  const sock = rexSocketPath();
  if (existsSync(sock)) ok("Rex is running");
  else warn(`Rex's socket isn't at ${sock}. Start Rex; the server will connect when it's up.`);
  if (!tailscale && !skipsTailscaleServe) fail("Tailscale isn't installed. Install it from https://tailscale.com/download, or pass --no-serve.");
}

async function ensureTerminalEngine() {
  if (existsSync(wasm)) return ok("libghostty-vt (wasm) is built");
  if (has("zig")) {
    console.log("Building libghostty-vt with zig (the first build downloads Ghostty's source)…");
    if (!run(["bun", "run", "build:vt"]).ok) fail("zig build failed");
    return ok("built libghostty-vt");
  }
  console.log("zig isn't installed: downloading the released rexvt.wasm…");
  const res = await fetch(RELEASED_WASM_URL);
  if (!res.ok) fail(`couldn't download ${RELEASED_WASM_URL} (${res.status}). Install zig 0.17 and run again.`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!hasWasmMagic(bytes)) fail(`downloaded file from ${RELEASED_WASM_URL} is not a valid WebAssembly binary.`);
  await mkdir(join(root, "vt/zig-out/bin"), { recursive: true });
  await Bun.write(wasm, bytes);
  ok("downloaded rexvt.wasm");
}

function buildApp() {
  if (!run(["bun", "install", "--frozen-lockfile"], quietly).ok && !run(["bun", "install"]).ok) fail("bun install failed");
  if (!run(["bun", "run", "build:web"], quietly).ok) fail("bun run build:web failed");
  ok("built the app into dist/");
}

async function isServerUp() {
  for (let attempt = 0; attempt < SERVER_START_ATTEMPTS; attempt++) {
    await Bun.sleep(SERVER_START_INTERVAL_MS);
    if (await fetch(`${localUrl}/`).then((res) => res.ok, () => false)) return true;
  }
  return false;
}

async function keepServerRunning() {
  if (!run(["bun", "scripts/launchd.ts", "install"], quietly).ok) fail("couldn't install the LaunchAgent");
  if (!(await isServerUp())) fail(`the server didn't start. See ${join(root, ".rex-web/server.log")}`);
  ok(`server running on ${localUrl} (LaunchAgent dev.rex-web.server)`);
}

function tailscaleSelfDnsName(tailscaleCli: string): string {
  const status = run([tailscaleCli, "status", "--self", "--json"], quietly);
  if (!status.ok) return "";
  try {
    return String(JSON.parse(status.out).Self?.DNSName ?? "").replace(/\.$/, "");
  } catch {
    return "";
  }
}

function tailnetUrl(tailscaleCli: string) {
  const dnsName = tailscaleSelfDnsName(tailscaleCli);
  return dnsName ? `https://${dnsName}:${httpsPort}/` : `https://<this-mac>.<tailnet>.ts.net:${httpsPort}/`;
}

function publishOnTailnet(tailscale: string) {
  if (!run([tailscale, "serve", "--bg", `--https=${httpsPort}`, localUrl], quietly).ok) {
    fail(`tailscale serve failed. Is Tailscale logged in? Try: ${tailscale} serve --bg --https=${httpsPort} ${localUrl}`);
  }
  const url = tailnetUrl(tailscale);
  ok("published on your tailnet (not the internet)");
  console.log(`
${bold("Done.")} On your phone:
  1. Install Tailscale and log in to the same tailnet
  2. Open ${bold(url)} in Chrome
  3. Menu → "Add to Home screen"
`);
}

async function doctor(): Promise<never> {
  console.log(bold("rex-web doctor\n"));
  let problems = 0;
  const check = (passed: boolean, goodText: string, badText: string) => {
    if (passed) ok(goodText);
    else {
      bad(badText);
      problems++;
    }
  };

  check(process.platform === "darwin", "macOS", `unsupported platform: ${process.platform}`);

  const sock = rexSocketPath();
  check(existsSync(sock), `Rex socket found at ${sock}`, `Rex socket missing at ${sock}`);

  const wasmValid = existsSync(wasm) && hasWasmMagic(await readFile(wasm));
  check(wasmValid, `rexvt.wasm ready at ${wasm}`, `rexvt.wasm missing or invalid at ${wasm} (run: bun run build:vt)`);

  const distIndex = join(root, "dist/index.html");
  check(existsSync(distIndex), "dist/ bundle is built", "dist/index.html missing (run: bun run build:web)");

  const plist = plistPath();
  const service = `gui/${process.getuid?.() ?? 0}/${LAUNCHD_LABEL}`;
  const serviceLoaded = existsSync(plist) && run(["launchctl", "print", service], quietly).ok;
  if (serviceLoaded) ok(`LaunchAgent ${LAUNCHD_LABEL} is loaded`);
  else warn(`LaunchAgent ${LAUNCHD_LABEL} is not loaded (run: bun run setup)`);

  try {
    const res = await fetch(`${localUrl}/api/health`, { signal: AbortSignal.timeout(2000) });
    if (res.ok) {
      const health = (await res.json()) as { ok?: boolean; rex?: boolean };
      ok(`server responding at ${localUrl} (rex connected: ${Boolean(health.rex)})`);
      if (!health.rex) problems++;
    } else {
      bad(`server at ${localUrl}/api/health returned ${res.status}`);
      problems++;
    }
  } catch {
    bad(`server not reachable at ${localUrl}`);
    problems++;
  }

  if (!tailscale) {
    bad("Tailscale CLI not found");
    problems++;
  } else {
    const dnsName = tailscaleSelfDnsName(tailscale);
    check(Boolean(dnsName), `Tailscale logged in (${tailnetUrl(tailscale)})`, "Tailscale is installed but not logged in");
  }

  process.exit(problems === 0 ? 0 : 1);
}

if (command === "uninstall") uninstall();
if (command === "doctor") await doctor();

console.log(bold("rex-web setup\n"));
checkRequirements();
await ensureTerminalEngine();
buildApp();
await keepServerRunning();

if (skipsTailscaleServe || !tailscale) console.log(`\nOpen ${localUrl}/ on this Mac.`);
else publishOnTailnet(tailscale);
