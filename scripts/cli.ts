import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  applyStateEnv,
  envFilePath,
  isPersistableTailrexEnvKey,
  mergeEnvFile,
  resolveStateDir,
} from "../server/config";
import { readBuildInfo, type BuildInfo } from "../server/fs-utils";
import { rexSocketPath } from "../server/rexsocket";
import {
  findTailscaleCli,
  inspectTailscaleServePorts,
  readTailscaleServeStatusSync,
  tailscaleSelfDnsName,
  unpublishTailscaleServeHttpsSync,
  type TailscaleServeStatus,
} from "../server/tailscale";
import { WASM_MAGIC, hasWasmMagic } from "./build-vt";
import { renderQrTerminal } from "./qr";
import {
  LAUNCHD_LABEL,
  installLaunchAgent,
  isLaunchAgentLoaded,
  parsePlistEnv,
  parsePlistWorkDir,
  plistPath,
  resolveStableBunPath,
  restartLaunchAgent,
  uninstallLaunchAgent,
} from "./launchd";

export type InstallMode = "homebrew" | "source";

export type CliBuildInfo = BuildInfo;

export type InstallContext = {
  appDir: string;
  installMode: InstallMode;
  stateDir: string;
  buildInfo: CliBuildInfo;
};

const OWNER_ONLY_DIR = 0o700;
const OWNER_READ_WRITE = 0o600;
const SERVER_START_ATTEMPTS = 25;
const SERVER_START_INTERVAL_MS = 250;
const LEGACY_STATE_FILES = ["vapid.json", "push-subscriptions.json"] as const;

const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const ok = (s: string) => console.log(`\x1b[32m✓\x1b[0m ${s}`);
const warn = (s: string) => console.log(`\x1b[33m!\x1b[0m ${s}`);
const bad = (s: string) => console.error(`\x1b[31m✗\x1b[0m ${s}`);
function fail(s: string): never {
  bad(s);
  process.exit(1);
}

export function detectInstallMode(appDir: string): InstallMode {
  if (
    appDir.startsWith("/opt/homebrew/") ||
    appDir.startsWith("/usr/local/opt/") ||
    appDir.startsWith("/usr/local/Cellar/")
  ) {
    return "homebrew";
  }
  return "source";
}

export function resolveInstallContext(
  options: {
    env?: Record<string, string | undefined>;
    appDir?: string;
    stateDir?: string;
    home?: string;
  } = {},
): InstallContext {
  const env = options.env ?? process.env;
  const appDir =
    options.appDir ?? (env.TAILREX_INSTALL_DIR?.trim() || import.meta.dir);
  const stateDir =
    options.stateDir ?? resolveStateDir(env, options.home ?? homedir());
  return {
    appDir,
    installMode: detectInstallMode(appDir),
    stateDir,
    buildInfo: readBuildInfo(appDir),
  };
}

export function migrateLegacyState(options: {
  stateDir: string;
  legacyDirs?: readonly string[];
  existingPlistXml?: string | null;
  currentEnv?: Record<string, string | undefined>;
}): { copiedFiles: string[]; migratedEnvKeys: string[] } {
  const { stateDir } = options;
  mkdirSync(stateDir, { recursive: true, mode: OWNER_ONLY_DIR });

  const candidates: string[] = [];
  for (const dir of options.legacyDirs ?? []) {
    if (dir) candidates.push(dir);
  }
  if (options.existingPlistXml) {
    const workDir = parsePlistWorkDir(options.existingPlistXml);
    if (workDir) candidates.push(join(workDir, ".tailrex"));
  }

  const targetResolved = resolve(stateDir);
  const uniqueSources = [
    ...new Set(candidates.map((dir) => resolve(dir))),
  ].filter((dir) => dir !== targetResolved && existsSync(dir));

  const copiedFiles: string[] = [];
  for (const file of LEGACY_STATE_FILES) {
    const dest = join(stateDir, file);
    if (existsSync(dest)) continue;
    for (const sourceDir of uniqueSources) {
      const src = join(sourceDir, file);
      if (!existsSync(src)) continue;
      copyFileSync(src, dest);
      chmodSync(dest, OWNER_READ_WRITE);
      copiedFiles.push(file);
      break;
    }
  }

  const updates: Record<string, string | undefined> = {};
  if (options.existingPlistXml) {
    for (const [key, value] of Object.entries(
      parsePlistEnv(options.existingPlistXml),
    )) {
      if (isPersistableTailrexEnvKey(key)) updates[key] = value;
    }
  }
  for (const [key, value] of Object.entries(options.currentEnv ?? {})) {
    if (isPersistableTailrexEnvKey(key) && value !== undefined) {
      updates[key] = value;
    }
  }

  const merged = mergeEnvFile(stateDir, updates);
  return {
    copiedFiles,
    migratedEnvKeys: Object.keys(merged),
  };
}

function runSync(cmd: string[], quiet = false) {
  const stdio = quiet ? "pipe" : "inherit";
  const proc = Bun.spawnSync(cmd, { stdout: stdio, stderr: stdio });
  return {
    ok: proc.exitCode === 0,
    out: proc.stdout?.toString() ?? "",
    err: proc.stderr?.toString() ?? "",
  };
}

function extractTailscaleErrorDetail(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) => line.length > 0 && !/^Warning: client version /i.test(line),
    );
  const detail = lines.join(" ");
  return detail.length > 400 ? `${detail.slice(0, 397)}...` : detail;
}

export function formatTailscaleServeFailure(options: {
  tailscale: string;
  httpsPort: string;
  localUrl: string;
  output: string;
  envVar?: string;
}): string {
  const detail = extractTailscaleErrorDetail(options.output);
  const envVar = options.envVar ?? "TAILREX_HTTPS_PORT";
  const hints: string[] = [];
  if (
    /https|certificate|cert|magicdns|admin\/dns|enable.*serve/i.test(detail)
  ) {
    hints.push(
      "Enable MagicDNS and HTTPS certificates at https://login.tailscale.com/admin/dns, then run again.",
    );
  }
  if (/already|in use|conflict|occupied|exists/i.test(detail)) {
    hints.push(
      `Port https:${options.httpsPort} may already be in use; set ${envVar} to use another port.`,
    );
  }
  const lines = ["tailscale serve failed."];
  if (detail) lines.push(`  Reason: ${detail}`);
  for (const hint of hints) lines.push(`  ${hint}`);
  lines.push(
    `  Try: ${options.tailscale} serve --bg --https=${options.httpsPort} ${options.localUrl}`,
  );
  return lines.join("\n");
}

export function diagnoseTailscaleServe(
  status: TailscaleServeStatus | null,
  options: {
    httpsPort: string;
    localUrl: string;
    previewHttpsPort: string;
    previewLocalUrl: string;
  },
): {
  main: "published" | "occupied" | "missing";
  preview: "published" | "missing";
  previewPorts: number[];
} {
  const mainPort = Number(options.httpsPort);
  const mainInspection = inspectTailscaleServePorts(status, options.localUrl);
  const main: "published" | "occupied" | "missing" =
    mainInspection.ownedHttpsPorts.has(mainPort)
      ? "published"
      : mainInspection.occupiedPorts.has(mainPort)
        ? "occupied"
        : "missing";

  const previewInspection = inspectTailscaleServePorts(
    status,
    options.previewLocalUrl,
  );
  const previewPorts = [...previewInspection.ownedHttpsPorts].sort(
    (a, b) => a - b,
  );
  return {
    main,
    preview: previewPorts.length > 0 ? "published" : "missing",
    previewPorts,
  };
}

export async function checkTailnetHttpsReachable(
  url: string,
  options: {
    fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
    attempts?: number;
    retryDelayMs?: number;
    timeoutMs?: number;
  } = {},
): Promise<{ ok: boolean; status?: number; error?: string }> {
  const healthUrl = new URL("/api/health", url).toString();
  const fetchFn = options.fetchFn ?? fetch;
  const attempts = Math.max(1, options.attempts ?? 3);
  const retryDelayMs = options.retryDelayMs ?? 1500;
  const timeoutMs = options.timeoutMs ?? 4000;

  let lastStatus: number | undefined;
  let lastError: string | undefined;

  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const res = await fetchFn(healthUrl, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok || res.status === 401 || res.status === 403) {
        return { ok: true, status: res.status };
      }
      lastStatus = res.status;
      lastError = undefined;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      lastStatus = undefined;
    }
    if (attempt + 1 < attempts && retryDelayMs > 0) {
      await Bun.sleep(retryDelayMs);
    }
  }

  return {
    ok: false,
    ...(lastStatus !== undefined ? { status: lastStatus } : {}),
    ...(lastError !== undefined ? { error: lastError } : {}),
  };
}

function isColorEnabled(): boolean {
  return !(process.env.NO_COLOR && process.env.NO_COLOR.length > 0);
}

export function formatQrOutput(
  url: string,
  options: { color?: boolean; published?: boolean } = {},
): string {
  let qr: string | null;
  try {
    qr = renderQrTerminal(url, {
      indent: "  ",
      color: options.color ?? true,
    });
  } catch {
    qr = null;
  }
  const lines = [bold(url)];
  if (qr) lines.push("", qr);
  if (options.published === false) {
    lines.push(
      "",
      "Note: tailscale serve is not currently publishing this URL. Run `tailrex setup` first.",
    );
  }
  return lines.join("\n");
}

function tailnetUrl(tailscaleCli: string, httpsPort: string): string {
  const dnsName = tailscaleSelfDnsName(tailscaleCli);
  return dnsName
    ? `https://${dnsName}:${httpsPort}/`
    : `https://<this-mac>.<tailnet>.ts.net:${httpsPort}/`;
}

async function waitForServer(localUrl: string): Promise<boolean> {
  for (let attempt = 0; attempt < SERVER_START_ATTEMPTS; attempt++) {
    await Bun.sleep(SERVER_START_INTERVAL_MS);
    if (
      await fetch(`${localUrl}/api/health`).then(
        (res) => res.ok,
        () => false,
      )
    )
      return true;
  }
  return false;
}

function flagValues(args: readonly string[], name: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name && args[i + 1]) values.push(args[i + 1]!);
  }
  return values;
}

function flagValue(args: readonly string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : undefined;
}

function checkRequirements(skipsTailscaleServe: boolean): string | null {
  if (process.platform !== "darwin") fail("tailrex runs next to Rex on macOS.");
  const sock = rexSocketPath();
  if (existsSync(sock)) ok("Rex is running");
  else
    warn(
      `Rex's socket isn't at ${sock}. Start Rex; the server will connect when it's up.`,
    );

  const tailscale = findTailscaleCli();
  if (skipsTailscaleServe) return tailscale;
  if (!tailscale)
    fail(
      "Tailscale isn't installed. Install it from https://tailscale.com/download, or pass --no-serve.",
    );
  if (!tailscaleSelfDnsName(tailscale)) {
    fail(
      "Tailscale isn't logged in. Open Tailscale on this Mac, log in, and run again.",
    );
  }
  ok("Tailscale is logged in");
  return tailscale;
}

export function formatSetupDoneMessage(
  url: string,
  options: { showQr?: boolean; color?: boolean } = {},
): string {
  let qr: string | null = null;
  if (options.showQr) {
    try {
      qr = renderQrTerminal(url, {
        indent: "  ",
        color: options.color ?? true,
      });
    } catch {
      qr = null;
    }
  }
  if (qr) {
    return `\n${bold("Done.")} On your phone:\n  1. Install Tailscale and log in to the same tailnet\n  2. Scan the QR code or open ${bold(url)} in Safari (iOS) or Chrome (Android)\n  3. Add to Home Screen (Safari: Share → "Add to Home Screen", Chrome: Menu → "Add to Home screen")\n\n${qr}\n`;
  }
  return `\n${bold("Done.")} On your phone:\n  1. Install Tailscale and log in to the same tailnet\n  2. Open ${bold(url)} in Safari (iOS) or Chrome (Android)\n  3. Add to Home Screen (Safari: Share → "Add to Home Screen", Chrome: Menu → "Add to Home screen")\n`;
}

async function publishOnTailnet(
  tailscale: string,
  localUrl: string,
  httpsPort: string,
  previewLocalUrl: string,
  previewHttpsPort: string,
  showQr: boolean,
): Promise<void> {
  const mainServe = runSync(
    [tailscale, "serve", "--bg", `--https=${httpsPort}`, localUrl],
    true,
  );
  if (!mainServe.ok) {
    fail(
      formatTailscaleServeFailure({
        tailscale,
        httpsPort,
        localUrl,
        output: `${mainServe.err}\n${mainServe.out}`,
      }),
    );
  }
  const dnsName = tailscaleSelfDnsName(tailscale);
  const url = tailnetUrl(tailscale, httpsPort);
  ok("published on your tailnet (not the internet)");
  const previewServe = runSync(
    [
      tailscale,
      "serve",
      "--bg",
      `--https=${previewHttpsPort}`,
      previewLocalUrl,
    ],
    true,
  );
  if (previewServe.ok) {
    ok(
      `published dev-server preview on ${tailnetUrl(tailscale, previewHttpsPort)}`,
    );
  } else {
    const detail = extractTailscaleErrorDetail(
      `${previewServe.err}\n${previewServe.out}`,
    );
    warn(
      `couldn't publish preview proxy on https:${previewHttpsPort} (another service may use it; set TAILREX_PREVIEW_HTTPS_PORT to customize)${detail ? ` — ${detail}` : ""}`,
    );
  }
  if (dnsName) {
    const reachability = await checkTailnetHttpsReachable(url);
    if (reachability.ok) {
      ok(`HTTPS reachable at ${url}`);
    } else {
      warn(
        "HTTPS check didn't complete yet (Tailscale may still be provisioning the TLS certificate — wait a few seconds or enable HTTPS certificates at https://login.tailscale.com/admin/dns)",
      );
    }
  }
  console.log(
    formatSetupDoneMessage(url, {
      showQr: showQr && Boolean(dnsName),
      color: isColorEnabled(),
    }),
  );
}

async function cmdSetup(
  ctx: InstallContext,
  args: readonly string[],
): Promise<never> {
  const skipsTailscaleServe = args.includes("--no-serve");
  const skipsQr = args.includes("--no-qr");
  const legacyDirs = flagValues(args, "--legacy-dir");
  const serverEntry = join(ctx.appDir, "server.js");

  console.log(bold(`tailrex setup (${ctx.buildInfo.version})\n`));
  if (!existsSync(serverEntry))
    fail(`server bundle not found at ${serverEntry}`);

  const tailscale = checkRequirements(skipsTailscaleServe);

  const plist = plistPath({ env: process.env });
  const existingPlistXml = existsSync(plist)
    ? readFileSync(plist, "utf8")
    : null;
  const migration = migrateLegacyState({
    stateDir: ctx.stateDir,
    legacyDirs,
    existingPlistXml,
    currentEnv: process.env,
  });
  if (migration.copiedFiles.length > 0) {
    ok(`migrated ${migration.copiedFiles.join(", ")} into ${ctx.stateDir}`);
  }
  applyStateEnv(ctx.stateDir);

  const port = process.env.TAILREX_PORT ?? "7298";
  const httpsPort = process.env.TAILREX_HTTPS_PORT ?? "7443";
  const previewPort = process.env.TAILREX_PREVIEW_PORT ?? "7299";
  const previewHttpsPort = process.env.TAILREX_PREVIEW_HTTPS_PORT ?? "7444";
  const localUrl = `http://127.0.0.1:${port}`;
  const previewLocalUrl = `http://127.0.0.1:${previewPort}`;

  try {
    installLaunchAgent({
      appDir: ctx.appDir,
      stateDir: ctx.stateDir,
      serverEntry,
      execPath: resolveStableBunPath({ appDir: ctx.appDir }),
    });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }

  if (!(await waitForServer(localUrl))) {
    fail(`the server didn't start. See ${join(ctx.stateDir, "server.log")}`);
  }
  ok(`server running on ${localUrl} (LaunchAgent ${LAUNCHD_LABEL})`);

  if (skipsTailscaleServe || !tailscale)
    console.log(`\nOpen ${localUrl}/ on this Mac.`);
  else
    await publishOnTailnet(
      tailscale,
      localUrl,
      httpsPort,
      previewLocalUrl,
      previewHttpsPort,
      !skipsQr,
    );
  process.exit(0);
}

async function cmdRestart(ctx: InstallContext): Promise<never> {
  applyStateEnv(ctx.stateDir);
  const port = process.env.TAILREX_PORT ?? "7298";
  const localUrl = `http://127.0.0.1:${port}`;
  if (!restartLaunchAgent())
    fail(`LaunchAgent ${LAUNCHD_LABEL} is not installed (run: tailrex setup)`);
  if (!(await waitForServer(localUrl))) {
    fail(
      `the server didn't respond after restart. See ${join(ctx.stateDir, "server.log")}`,
    );
  }
  ok(`restarted ${LAUNCHD_LABEL} (${localUrl})`);
  process.exit(0);
}

async function cmdUpdate(ctx: InstallContext): Promise<never> {
  if (ctx.installMode !== "homebrew") {
    warn("tailrex was installed from source.");
    console.log(
      "Run `git pull && bun run setup` in your repository, or install via Homebrew.",
    );
    process.exit(1);
  }
  if (Bun.which("brew") === null) fail("Homebrew is not installed.");
  console.log("Upgrading tailrex via Homebrew…");
  if (
    !runSync(["brew", "upgrade", "akameco/tap/tailrex"]).ok &&
    !runSync(["brew", "upgrade", "tailrex"]).ok
  ) {
    fail("brew upgrade failed");
  }
  ok("Homebrew upgrade complete");
  if (isLaunchAgentLoaded()) {
    await cmdRestart(ctx);
  }
  process.exit(0);
}

async function cmdDoctor(ctx: InstallContext): Promise<never> {
  applyStateEnv(ctx.stateDir);
  const port = process.env.TAILREX_PORT ?? "7298";
  const httpsPort = process.env.TAILREX_HTTPS_PORT ?? "7443";
  const localUrl = `http://127.0.0.1:${port}`;

  console.log(bold("tailrex doctor\n"));
  let problems = 0;
  const check = (passed: boolean, goodText: string, badText: string) => {
    if (passed) ok(goodText);
    else {
      bad(badText);
      problems++;
    }
  };

  check(
    process.platform === "darwin",
    "macOS",
    `unsupported platform: ${process.platform}`,
  );
  ok(
    `install: ${ctx.installMode} (${ctx.appDir}, v${ctx.buildInfo.version} ${ctx.buildInfo.commit})`,
  );

  const sock = rexSocketPath();
  check(
    existsSync(sock),
    `Rex socket found at ${sock}`,
    `Rex socket missing at ${sock}`,
  );

  const serverJs = join(ctx.appDir, "server.js");
  const distIndex = join(ctx.appDir, "dist/index.html");
  const wasmPath = join(ctx.appDir, "dist/rexvt.wasm");
  check(
    existsSync(serverJs),
    `server bundle ready at ${serverJs}`,
    `server.js missing at ${serverJs}`,
  );
  check(
    existsSync(distIndex),
    `dist/ bundle is ready at ${join(ctx.appDir, "dist")}`,
    `dist/index.html missing in ${ctx.appDir}`,
  );
  const wasmValid =
    existsSync(wasmPath) &&
    hasWasmMagic(await Bun.file(wasmPath).slice(0, WASM_MAGIC.length).bytes());
  check(
    wasmValid,
    `rexvt.wasm ready at ${wasmPath}`,
    `rexvt.wasm missing or invalid at ${wasmPath}`,
  );

  ok(`state dir: ${ctx.stateDir}`);
  const envPath = envFilePath(ctx.stateDir);
  if (existsSync(envPath)) ok(`saved env found at ${envPath}`);

  if (isLaunchAgentLoaded()) ok(`LaunchAgent ${LAUNCHD_LABEL} is loaded`);
  else warn(`LaunchAgent ${LAUNCHD_LABEL} is not loaded (run: tailrex setup)`);

  try {
    const res = await fetch(`${localUrl}/api/health`, {
      signal: AbortSignal.timeout(2000),
    });
    if (res.ok) {
      const health = (await res.json()) as {
        ok?: boolean;
        rex?: boolean;
        authReady?: boolean;
        preview?: boolean;
        version?: string;
        commit?: string;
      };
      ok(
        `server responding at ${localUrl} (rex: ${Boolean(health.rex)}, authReady: ${Boolean(health.authReady)}, preview: ${Boolean(health.preview)}, version: ${health.version ?? "unknown"})`,
      );
      if (!health.rex) {
        bad("server is not connected to Rex");
        problems++;
      }
      if (health.authReady === false) {
        bad(
          "allowed Tailscale logins are empty; check Tailscale login or TAILREX_ALLOWED_LOGINS",
        );
        problems++;
      }
      if (health.version && health.version !== ctx.buildInfo.version) {
        warn(
          `running server is v${health.version}, installed is v${ctx.buildInfo.version} (run: tailrex restart)`,
        );
      }
    } else {
      bad(`server at ${localUrl}/api/health returned ${res.status}`);
      problems++;
    }
  } catch {
    bad(`server not reachable at ${localUrl}`);
    problems++;
  }

  const tailscale = findTailscaleCli();
  if (!tailscale) {
    bad("Tailscale CLI not found");
    problems++;
  } else {
    const dnsName = tailscaleSelfDnsName(tailscale);
    check(
      Boolean(dnsName),
      `Tailscale logged in (${tailnetUrl(tailscale, httpsPort)})`,
      "Tailscale is installed but not logged in",
    );
    if (dnsName) {
      const previewPort = process.env.TAILREX_PREVIEW_PORT ?? "7299";
      const previewHttpsPort = process.env.TAILREX_PREVIEW_HTTPS_PORT ?? "7444";
      const previewLocalUrl = `http://127.0.0.1:${previewPort}`;
      const diagnosis = diagnoseTailscaleServe(
        readTailscaleServeStatusSync(tailscale),
        { httpsPort, localUrl, previewHttpsPort, previewLocalUrl },
      );
      if (diagnosis.main === "published") {
        ok(
          `tailscale serve publishing ${tailnetUrl(tailscale, httpsPort)} → ${localUrl}`,
        );
      } else if (diagnosis.main === "occupied") {
        bad(
          `tailscale serve https:${httpsPort} is used by another service (set TAILREX_HTTPS_PORT and run: tailrex setup)`,
        );
        problems++;
      } else {
        bad(
          `tailscale serve is not publishing https:${httpsPort} → ${localUrl} (run: tailrex setup)`,
        );
        problems++;
      }
      if (diagnosis.preview === "published") {
        ok(
          `tailscale serve publishing preview on https:${diagnosis.previewPorts.join(",")} → ${previewLocalUrl}`,
        );
      } else {
        warn(
          "dev-server preview proxy is not published via tailscale serve (run: tailrex setup)",
        );
      }
    }
  }

  process.exit(problems === 0 ? 0 : 1);
}

function cmdQr(ctx: InstallContext): never {
  applyStateEnv(ctx.stateDir);
  const port = process.env.TAILREX_PORT ?? "7298";
  const httpsPort = process.env.TAILREX_HTTPS_PORT ?? "7443";
  const localUrl = `http://127.0.0.1:${port}`;
  const tailscale = findTailscaleCli();
  if (!tailscale) {
    fail(
      "Tailscale isn't installed. Install it from https://tailscale.com/download.",
    );
  }
  const dnsName = tailscaleSelfDnsName(tailscale);
  if (!dnsName) {
    fail(
      "Tailscale isn't logged in. Open Tailscale on this Mac, log in, and run again.",
    );
  }
  const url = `https://${dnsName}:${httpsPort}/`;
  const serveStatus = readTailscaleServeStatusSync(tailscale);
  const published = inspectTailscaleServePorts(
    serveStatus,
    localUrl,
  ).ownedHttpsPorts.has(Number(httpsPort));
  console.log(formatQrOutput(url, { color: isColorEnabled(), published }));
  process.exit(0);
}

function cmdLogs(ctx: InstallContext, args: readonly string[]): never {
  const logPath = join(ctx.stateDir, "server.log");
  if (!existsSync(logPath)) fail(`log file not found at ${logPath}`);
  const follow = args.includes("-f") || args.includes("--follow");
  const lines = flagValue(args, "-n") ?? "100";
  const tailArgs = ["-n", lines, ...(follow ? ["-f"] : []), logPath];
  const proc = Bun.spawnSync(["tail", ...tailArgs], {
    stdout: "inherit",
    stderr: "inherit",
  });
  process.exit(proc.exitCode ?? 0);
}

function cmdUninstall(ctx: InstallContext): never {
  applyStateEnv(ctx.stateDir);
  const httpsPort = process.env.TAILREX_HTTPS_PORT ?? "7443";
  const previewPort = process.env.TAILREX_PREVIEW_PORT ?? "7299";
  const previewHttpsPort = process.env.TAILREX_PREVIEW_HTTPS_PORT ?? "7444";
  const previewHost = process.env.TAILREX_HOST ?? "127.0.0.1";
  uninstallLaunchAgent();
  const tailscale = findTailscaleCli();
  if (tailscale) {
    runSync([tailscale, "serve", `--https=${httpsPort}`, "off"], true);
    const inspection = inspectTailscaleServePorts(
      readTailscaleServeStatusSync(tailscale),
      `http://${previewHost}:${previewPort}`,
    );
    const previewPortsToClose = new Set<number>(inspection.ownedHttpsPorts);
    const configuredPreviewHttps = Number(previewHttpsPort);
    if (
      Number.isInteger(configuredPreviewHttps) &&
      configuredPreviewHttps > 0
    ) {
      previewPortsToClose.add(configuredPreviewHttps);
    }
    for (const p of previewPortsToClose) {
      unpublishTailscaleServeHttpsSync(tailscale, p);
    }
  }

  if (ctx.installMode === "source") {
    const managedAppDir = join(ctx.stateDir, "app");
    const managedBin = join(ctx.stateDir, "bin", "tailrex");
    if (
      resolve(ctx.appDir) === resolve(managedAppDir) &&
      existsSync(managedAppDir)
    ) {
      rmSync(managedAppDir, { recursive: true, force: true });
    }
    if (existsSync(managedBin)) rmSync(managedBin, { force: true });
  }

  ok(
    `stopped. Settings, keys, and logs in ${ctx.stateDir} are kept; delete the folder to forget them.`,
  );
  if (ctx.installMode === "homebrew") {
    console.log(
      "To uninstall the Homebrew package too: brew uninstall tailrex",
    );
  }
  process.exit(0);
}

function printHelp(ctx: InstallContext) {
  console.log(`tailrex ${ctx.buildInfo.version} (${ctx.buildInfo.commit})

Usage:
  tailrex setup [--no-serve] [--no-qr]  Register LaunchAgent and publish on Tailscale
  tailrex qr                            Show Tailnet URL and QR code
  tailrex update                        Upgrade via Homebrew and restart the server
  tailrex doctor                        Check Rex, bundle, LaunchAgent, server, and Tailscale
  tailrex restart                       Restart the LaunchAgent server
  tailrex logs [-f] [-n 100]            Show server logs
  tailrex uninstall                     Stop LaunchAgent and turn off tailscale serve
  tailrex --version                     Print version`);
}

export async function runCli(
  argv: readonly string[],
  contextOverrides: { appDir?: string; stateDir?: string } = {},
): Promise<void> {
  const ctx = resolveInstallContext(contextOverrides);
  const [command = "", ...rest] = argv;

  if (command === "--version" || command === "-v" || command === "version") {
    console.log(`tailrex ${ctx.buildInfo.version} (${ctx.buildInfo.commit})`);
    return;
  }
  if (
    !command ||
    command === "--help" ||
    command === "-h" ||
    command === "help"
  ) {
    printHelp(ctx);
    return;
  }
  if (command === "setup") return await cmdSetup(ctx, rest);
  if (command === "qr") return cmdQr(ctx);
  if (command === "update") return await cmdUpdate(ctx);
  if (command === "doctor") return await cmdDoctor(ctx);
  if (command === "restart") return await cmdRestart(ctx);
  if (command === "logs") return cmdLogs(ctx, rest);
  if (command === "uninstall") return cmdUninstall(ctx);

  bad(`unknown command: ${command}`);
  printHelp(ctx);
  process.exit(1);
}

if (import.meta.main) {
  await runCli(process.argv.slice(2));
}
