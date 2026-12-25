import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodePng, encodeRgbaPng } from "../scripts/build";
import {
  checkZigVersion,
  computeVtHash,
  isVtUpToDate,
} from "../scripts/build-vt";
import {
  checkTailnetHttpsReachable,
  detectInstallMode,
  diagnoseTailscaleServe,
  formatQrOutput,
  formatSetupDoneMessage,
  formatTailscaleServeFailure,
  migrateLegacyState,
} from "../scripts/cli";
import { renderBrewWrapper, renderFormula } from "../scripts/formula";
import {
  agentPlist,
  parsePlistEnv,
  parsePlistWorkDir,
  resolveStableBunPath,
} from "../scripts/launchd";
import {
  assertReleaseVersionMatchesPackage,
  bottleFilename,
  parseReleaseArgs,
  planPublishSteps,
  writeBottleTarGz,
  writeTarGz,
} from "../scripts/release";
import { createLoginRefresher } from "../server/access";
import {
  applyStateEnv,
  envFilePath,
  formatEnvFile,
  mergeEnvFile,
  parseEnvFile,
  readEnvFile,
  resolveStateDir,
} from "../server/config";
import {
  TAILSCALE_APP_CLI,
  dnsNameFromStatus,
  findTailscaleCli,
  loginFromStatus,
} from "../server/tailscale";
import { watchInstallLink } from "../server/upgrade-watch";

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("server/config", () => {
  test("resolves stateDir from TAILREX_STATE_DIR or defaults to ~/.tailrex", () => {
    expect(resolveStateDir({}, "/Users/tester")).toBe("/Users/tester/.tailrex");
    expect(
      resolveStateDir(
        { TAILREX_STATE_DIR: "  /tmp/custom-state  " },
        "/Users/tester",
      ),
    ).toBe("/tmp/custom-state");
  });

  test("parses and formats env files including quotes and comments", () => {
    const parsed = parseEnvFile(`
# comment
TAILREX_PORT=7298
export TAILREX_ALLOWED_LOGINS="alice@example.com, bob@example.com"
TAILREX_FRAME_ORIGINS='chrome-extension://abc'
INVALID LINE
`);
    expect(parsed).toEqual({
      TAILREX_PORT: "7298",
      TAILREX_ALLOWED_LOGINS: "alice@example.com, bob@example.com",
      TAILREX_FRAME_ORIGINS: "chrome-extension://abc",
    });

    const formatted = formatEnvFile(parsed);
    expect(parseEnvFile(formatted)).toEqual(parsed);
    expect(() => formatEnvFile({ TAILREX_PORT: "123\n456" })).toThrow();
  });

  test("mergeEnvFile persists 0600 env file, excludes internal vars, and respects process env precedence", () => {
    const stateDir = join(makeTempDir("tailrex-cfg-"), "state");
    mergeEnvFile(stateDir, {
      TAILREX_PORT: "7300",
      TAILREX_ALLOWED_LOGINS: "alice@example.com",
      TAILREX_STATE_DIR: "/ignored",
      TAILREX_AUTO_RESTART: "1",
      OTHER_VAR: "ignored",
    });

    const envPath = envFilePath(stateDir);
    expect(statSync(envPath).mode & 0o777).toBe(0o600);
    expect(readEnvFile(stateDir)).toEqual({
      TAILREX_ALLOWED_LOGINS: "alice@example.com",
      TAILREX_PORT: "7300",
    });

    mergeEnvFile(stateDir, {
      TAILREX_PORT: "",
      TAILREX_PUSH_MAC_IDLE_SECS: "30",
    });
    expect(readEnvFile(stateDir)).toEqual({
      TAILREX_ALLOWED_LOGINS: "alice@example.com",
      TAILREX_PUSH_MAC_IDLE_SECS: "30",
    });

    const targetEnv: Record<string, string | undefined> = {
      TAILREX_ALLOWED_LOGINS: "override@example.com",
    };
    applyStateEnv(stateDir, targetEnv);
    expect(targetEnv).toEqual({
      TAILREX_ALLOWED_LOGINS: "override@example.com",
      TAILREX_PUSH_MAC_IDLE_SECS: "30",
    });
  });
});

describe("server/tailscale", () => {
  test("finds tailscale on PATH first, then falls back to Tailscale.app", () => {
    expect(
      findTailscaleCli({
        which: () => "/opt/homebrew/bin/tailscale",
        exists: () => false,
      }),
    ).toBe("/opt/homebrew/bin/tailscale");
    expect(
      findTailscaleCli({
        which: () => null,
        exists: (path) => path === TAILSCALE_APP_CLI,
      }),
    ).toBe(TAILSCALE_APP_CLI);
    expect(
      findTailscaleCli({ which: () => null, exists: () => false }),
    ).toBeNull();
  });

  test("extracts login and DNSName from Tailscale status", () => {
    const status = {
      Self: { UserID: 42, DNSName: "macbook.tailnet.ts.net." },
      User: { "42": { LoginName: "alice@example.com" } },
    };
    expect(loginFromStatus(status)).toBe("alice@example.com");
    expect(dnsNameFromStatus(status)).toBe("macbook.tailnet.ts.net");
    expect(loginFromStatus(null)).toBeNull();
  });
});

describe("server/access createLoginRefresher", () => {
  test("recovers allowed logins when Tailscale becomes ready later and coalesces concurrent refreshes", async () => {
    const allowed = new Set<string>();
    let calls = 0;
    const refresher = createLoginRefresher(allowed, {
      intervalMs: 0,
      fetchLogin: async () => {
        calls++;
        await Bun.sleep(10);
        return calls === 1 ? null : "Alice@Example.com";
      },
    });

    expect(await refresher.refreshNow()).toBe(false);
    expect(allowed.size).toBe(0);

    const [first, second] = await Promise.all([
      refresher.refreshNow(),
      refresher.refreshNow(),
    ]);
    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(calls).toBe(2);
    expect([...allowed]).toEqual(["alice@example.com"]);
    refresher.stop();
  });
});

describe("server/upgrade-watch", () => {
  test("fires once when app symlink switches to a new version with server.js", () => {
    const base = makeTempDir("tailrex-watch-");
    const v1 = join(base, "Cellar/0.1.0");
    const v2 = join(base, "Cellar/0.1.1");
    const link = join(base, "opt/tailrex");
    mkdirSync(v1, { recursive: true });
    mkdirSync(v2, { recursive: true });
    mkdirSync(join(base, "opt"), { recursive: true });
    writeFileSync(join(v1, "server.js"), "// v1");
    writeFileSync(join(v2, "server.js"), "// v2");
    symlinkSync(v1, link);

    const changes: string[] = [];
    const watcher = watchInstallLink(link, (next) => changes.push(next), {
      intervalMs: 0,
    });
    expect(watcher.check()).toBe(false);

    unlinkSync(link);
    symlinkSync(v2, link);
    expect(watcher.check()).toBe(true);
    expect(changes).toHaveLength(1);
    expect(changes[0]!.endsWith("/Cellar/0.1.1")).toBe(true);

    expect(watcher.check()).toBe(false);
    expect(changes).toHaveLength(1);
    watcher.stop();
  });
});

describe("scripts/launchd", () => {
  test("resolveStableBunPath prefers TAILREX_BUN_BIN, then brew opt_bin, then PATH", () => {
    expect(
      resolveStableBunPath({
        env: { TAILREX_BUN_BIN: "/custom/bun" },
        exists: (p) => p === "/custom/bun",
        which: () => "/which/bun",
      }),
    ).toBe("/custom/bun");

    expect(
      resolveStableBunPath({
        env: {},
        appDir: "/opt/homebrew/opt/tailrex/libexec",
        exists: (p) => p === "/opt/homebrew/opt/bun/bin/bun",
        which: () => "/Users/x/.local/share/mise/installs/bun/latest/bin/bun",
      }),
    ).toBe("/opt/homebrew/opt/bun/bin/bun");

    expect(
      resolveStableBunPath({
        env: {},
        appDir: "/Users/x/.tailrex/app",
        exists: () => false,
        which: () => "/Users/x/.local/share/mise/installs/bun/latest/bin/bun",
        execPath: "/Users/x/.local/share/mise/installs/bun/1.4.5/bin/bun",
      }),
    ).toBe("/Users/x/.local/share/mise/installs/bun/latest/bin/bun");
  });

  test("agentPlist writes auto-restart metadata and parses back env and workDir", () => {
    const plist = agentPlist({
      execPath: "/opt/homebrew/opt/bun/bin/bun",
      serverEntry: "/opt/homebrew/opt/tailrex/libexec/server.js",
      appDir: "/opt/homebrew/opt/tailrex/libexec",
      stateDir: "/Users/tester/.tailrex",
      env: { TAILREX_PORT: "7298", TAILREX_ALLOWED_LOGINS: "a&b@example.com" },
    });
    expect(plist).toContain(
      "<string>/opt/homebrew/opt/tailrex/libexec/server.js</string>",
    );
    expect(plist).toContain(
      "<key>TAILREX_AUTO_RESTART</key><string>1</string>",
    );
    expect(plist).toContain(
      "<key>TAILREX_APP_DIR</key><string>/opt/homebrew/opt/tailrex/libexec</string>",
    );
    expect(plist).toContain("<key>ThrottleInterval</key><integer>5</integer>");

    expect(parsePlistWorkDir(plist)).toBe("/Users/tester/.tailrex");
    expect(parsePlistEnv(plist)).toMatchObject({
      TAILREX_PORT: "7298",
      TAILREX_ALLOWED_LOGINS: "a&b@example.com",
      TAILREX_AUTO_RESTART: "1",
      TAILREX_STATE_DIR: "/Users/tester/.tailrex",
    });
  });
});

describe("scripts/build-vt", () => {
  test("checkZigVersion enforces minimum 0.17.0", () => {
    expect(checkZigVersion("0.17.0")).toBe(true);
    expect(checkZigVersion("0.17.1")).toBe(true);
    expect(checkZigVersion("0.18.0-dev.12+abc")).toBe(true);
    expect(checkZigVersion("0.16.9")).toBe(false);
    expect(checkZigVersion("0.14.1")).toBe(false);
    expect(checkZigVersion("unknown")).toBe(false);
  });

  test("computeVtHash and isVtUpToDate detect source edits", async () => {
    const vtDir = makeTempDir("tailrex-vt-");
    mkdirSync(join(vtDir, "src"), { recursive: true });
    mkdirSync(join(vtDir, "zig-out/bin"), { recursive: true });
    writeFileSync(join(vtDir, "build.zig"), "// build");
    writeFileSync(join(vtDir, "build.zig.zon"), "// zon");
    writeFileSync(join(vtDir, "src/rexvt.c"), "int x = 1;");
    writeFileSync(
      join(vtDir, "zig-out/bin/rexvt.wasm"),
      new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
    );

    const hash1 = await computeVtHash(vtDir);
    writeFileSync(join(vtDir, "zig-out/bin/rexvt.wasm.sha256"), `${hash1}\n`);
    expect(await isVtUpToDate(vtDir)).toBe(true);

    writeFileSync(join(vtDir, "src/rexvt.c"), "int x = 2;");
    expect(await isVtUpToDate(vtDir)).toBe(false);
  });
});

describe("scripts/cli & scripts/formula", () => {
  test("migrateLegacyState copies keys/subscriptions without overwriting and saves plist env", () => {
    const base = makeTempDir("tailrex-migrate-");
    const legacyRepo = join(base, "repo");
    const legacyState = join(legacyRepo, ".tailrex");
    const newState = join(base, "home/.tailrex");
    mkdirSync(legacyState, { recursive: true });
    mkdirSync(newState, { recursive: true });

    writeFileSync(
      join(legacyState, "vapid.json"),
      '{"publicKey":"old","privateKey":"old"}',
    );
    writeFileSync(
      join(legacyState, "push-subscriptions.json"),
      '[{"endpoint":"https://x"}]',
    );
    writeFileSync(
      join(newState, "vapid.json"),
      '{"publicKey":"keep","privateKey":"keep"}',
    );

    const plistXml = agentPlist({
      workDir: legacyRepo,
      env: {
        TAILREX_PORT: "7400",
        TAILREX_FRAME_ORIGINS: "https://ext.example",
      },
    });

    const res = migrateLegacyState({
      stateDir: newState,
      existingPlistXml: plistXml,
      currentEnv: { TAILREX_PORT: "7500" },
    });

    expect(res.copiedFiles).toEqual(["push-subscriptions.json"]);
    expect(readFileSync(join(newState, "vapid.json"), "utf8")).toContain(
      '"keep"',
    );
    expect(
      readFileSync(join(newState, "push-subscriptions.json"), "utf8"),
    ).toContain("https://x");
    expect(
      statSync(join(newState, "push-subscriptions.json")).mode & 0o777,
    ).toBe(0o600);
    expect(readEnvFile(newState)).toEqual({
      TAILREX_FRAME_ORIGINS: "https://ext.example",
      TAILREX_PORT: "7500",
    });
  });

  test("detectInstallMode distinguishes homebrew cellar/opt from source installs", () => {
    expect(detectInstallMode("/opt/homebrew/opt/tailrex/libexec")).toBe(
      "homebrew",
    );
    expect(detectInstallMode("/usr/local/Cellar/tailrex/0.1.0/libexec")).toBe(
      "homebrew",
    );
    expect(detectInstallMode("/Users/tester/.tailrex/app")).toBe("source");
  });

  test("formatSetupDoneMessage shows QR when enabled and falls back cleanly", () => {
    const url = "https://macbook-pro.tail12345.ts.net:7443/";
    const withQr = formatSetupDoneMessage(url, { showQr: true, color: true });
    expect(withQr).toContain("Scan the QR code or open");
    expect(withQr).toContain("Safari (iOS) or Chrome (Android)");
    expect(withQr).toContain("Add to Home Screen");
    expect(withQr).toContain(url);
    expect(withQr).toMatch(/[█▀▄]/);

    const withoutQr = formatSetupDoneMessage(url, { showQr: false });
    expect(withoutQr).toContain(
      `Open \x1b[1m${url}\x1b[0m in Safari (iOS) or Chrome (Android)`,
    );
    expect(withoutQr).not.toContain("Scan the QR code");
    expect(withoutQr).not.toMatch(/[█▀▄]/);

    const tooLong = `https://${"a".repeat(300)}.ts.net:7443/`;
    const fallback = formatSetupDoneMessage(tooLong, {
      showQr: true,
      color: false,
    });
    expect(fallback).toContain(
      `Open \x1b[1m${tooLong}\x1b[0m in Safari (iOS) or Chrome (Android)`,
    );
    expect(fallback).not.toContain("Scan the QR code");
  });

  test("formatTailscaleServeFailure extracts detail without version warnings and adds hints", () => {
    const httpsMsg = formatTailscaleServeFailure({
      tailscale: "tailscale",
      httpsPort: "7443",
      localUrl: "http://127.0.0.1:7298",
      output:
        'Warning: client version "1.106.7" != tailscaled server version "1.106.6"\nHTTPS is not enabled on your tailnet',
    });
    expect(httpsMsg).not.toContain("Warning: client version");
    expect(httpsMsg).toContain("HTTPS is not enabled on your tailnet");
    expect(httpsMsg).toContain("https://login.tailscale.com/admin/dns");
    expect(httpsMsg).toContain(
      "Try: tailscale serve --bg --https=7443 http://127.0.0.1:7298",
    );

    const conflictMsg = formatTailscaleServeFailure({
      tailscale: "tailscale",
      httpsPort: "7443",
      localUrl: "http://127.0.0.1:7298",
      output: "port 7443 is already in use",
      envVar: "TAILREX_HTTPS_PORT",
    });
    expect(conflictMsg).toContain("TAILREX_HTTPS_PORT");
    expect(conflictMsg).toContain("port 7443 is already in use");

    const genericMsg = formatTailscaleServeFailure({
      tailscale: "tailscale",
      httpsPort: "7443",
      localUrl: "http://127.0.0.1:7298",
      output: "unexpected serve error",
    });
    expect(genericMsg).toContain("unexpected serve error");
    expect(genericMsg).toContain(
      "Try: tailscale serve --bg --https=7443 http://127.0.0.1:7298",
    );
  });

  test("diagnoseTailscaleServe reports published, occupied, and missing states", () => {
    const opts = {
      httpsPort: "7443",
      localUrl: "http://127.0.0.1:7298",
      previewHttpsPort: "7444",
      previewLocalUrl: "http://127.0.0.1:7299",
    };

    expect(
      diagnoseTailscaleServe(
        {
          TCP: { "7443": { HTTPS: true }, "7444": { HTTPS: true } },
          Web: {
            "mac.ts.net:7443": {
              Handlers: { "/": { Proxy: "http://127.0.0.1:7298" } },
            },
            "mac.ts.net:7444": {
              Handlers: { "/": { Proxy: "http://127.0.0.1:7299" } },
            },
          },
        },
        opts,
      ),
    ).toEqual({
      main: "published",
      preview: "published",
      previewPorts: [7444],
    });

    expect(
      diagnoseTailscaleServe(
        {
          TCP: { "7443": { HTTPS: true } },
          Web: {
            "mac.ts.net:7443": {
              Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } },
            },
          },
        },
        opts,
      ),
    ).toEqual({
      main: "occupied",
      preview: "missing",
      previewPorts: [],
    });

    expect(diagnoseTailscaleServe(null, opts)).toEqual({
      main: "missing",
      preview: "missing",
      previewPorts: [],
    });
  });

  test("formatQrOutput prints URL, QR, optional unpublished note, and falls back on long URL", () => {
    const url = "https://macbook-pro.tail12345.ts.net:7443/";
    const published = formatQrOutput(url, { color: false, published: true });
    expect(published).toContain(url);
    expect(published).toMatch(/[█▀▄]/);
    expect(published).not.toContain("not currently publishing");

    const unpublished = formatQrOutput(url, { color: false, published: false });
    expect(unpublished).toContain("not currently publishing");

    const tooLong = `https://${"a".repeat(300)}.ts.net:7443/`;
    const fallback = formatQrOutput(tooLong, { color: false, published: true });
    expect(fallback).toContain(tooLong);
    expect(fallback).not.toMatch(/[█▀▄]/);
  });

  test("checkTailnetHttpsReachable accepts 200 and 403, retries failures, and never throws", async () => {
    const url = "https://macbook-pro.tail12345.ts.net:7443/";
    expect(
      await checkTailnetHttpsReachable(url, {
        fetchFn: async () => new Response("ok", { status: 200 }),
        attempts: 1,
        retryDelayMs: 0,
      }),
    ).toEqual({ ok: true, status: 200 });

    expect(
      await checkTailnetHttpsReachable(url, {
        fetchFn: async () => new Response("forbidden", { status: 403 }),
        attempts: 1,
        retryDelayMs: 0,
      }),
    ).toEqual({ ok: true, status: 403 });

    let calls = 0;
    expect(
      await checkTailnetHttpsReachable(url, {
        fetchFn: async () => {
          calls++;
          if (calls === 1) throw new Error("tls handshake failed");
          return new Response("ok", { status: 200 });
        },
        attempts: 3,
        retryDelayMs: 0,
      }),
    ).toEqual({ ok: true, status: 200 });
    expect(calls).toBe(2);

    expect(
      await checkTailnetHttpsReachable(url, {
        fetchFn: async () => {
          throw new Error("connection refused");
        },
        attempts: 2,
        retryDelayMs: 0,
      }),
    ).toEqual({ ok: false, error: "connection refused" });
  });

  test("renderFormula outputs a valid Homebrew formula with wrapper, bottle, and test", () => {
    const rb = renderFormula({
      version: "0.3.1",
      url: "https://github.com/akameco/tailrex/releases/download/v0.3.1/tailrex-v0.3.1.tar.gz",
      sha256: "deadbeef",
      bottle: {
        rootUrl: "https://github.com/akameco/tailrex/releases/download/v0.3.1",
        sha256: "cafebabe",
      },
    });
    expect(rb).toContain("class Tailrex < Formula");
    expect(rb).toContain('depends_on "bun"');
    expect(rb).toContain("bottle do");
    expect(rb).toContain(
      'root_url "https://github.com/akameco/tailrex/releases/download/v0.3.1"',
    );
    expect(rb).toContain(
      'sha256 cellar: :any_skip_relocation, all: "cafebabe"',
    );
    expect(rb).toContain("(bin/\"tailrex\").write <<~'SH'");
    expect(rb).toContain('export TAILREX_INSTALL_DIR="$INSTALL_DIR"');
    expect(rb).toContain('export TAILREX_BUN_BIN="$BUN_BIN"');
    expect(rb).toContain(
      'assert_match version.to_s, shell_output("#{bin}/tailrex --version")',
    );

    const wrapper = renderBrewWrapper();
    expect(wrapper).toContain("opt/tailrex/libexec");
    expect(wrapper).toContain('exec "$BUN_BIN" "$INSTALL_DIR/cli.js" "$@"');

    const localRb = renderFormula({
      version: "0.3.1",
      url: "file:///tmp/tailrex-v0.3.1.tar.gz",
      sha256: "deadbeef",
    });
    expect(localRb).toContain('url "file:///tmp/tailrex-v0.3.1.tar.gz"');
    expect(localRb).not.toContain("bottle do");
  });
});

describe("scripts/release", () => {
  test("parseReleaseArgs parses publish, dry-run, and override flags", () => {
    expect(parseReleaseArgs([])).toEqual({
      version: undefined,
      outDir: undefined,
      repoSlug: "akameco/tailrex",
      tapRepo: "akameco/homebrew-tap",
      localFormula: false,
      publish: false,
      dryRun: false,
      skipCheck: false,
      skipTap: false,
      allowDirty: false,
    });

    expect(
      parseReleaseArgs([
        "--publish",
        "--dry-run",
        "--local-formula",
        "--skip-check",
        "--skip-tap",
        "--allow-dirty",
        "--version",
        "1.2.3",
        "--out",
        "dist-rel",
        "--repo",
        "me/tailrex",
        "--tap",
        "me/homebrew-tap",
      ]),
    ).toEqual({
      version: "1.2.3",
      outDir: "dist-rel",
      repoSlug: "me/tailrex",
      tapRepo: "me/homebrew-tap",
      localFormula: true,
      publish: true,
      dryRun: true,
      skipCheck: true,
      skipTap: true,
      allowDirty: true,
    });
  });

  test("a release version that differs from package.json is rejected", () => {
    const root = mkdtempSync(join(tmpdir(), "tailrex-release-version-"));
    try {
      writeFileSync(join(root, "package.json"), '{"version":"0.3.1"}');
      for (const matching of [undefined, "0.3.1", "v0.3.1"])
        expect(() =>
          assertReleaseVersionMatchesPackage(root, matching),
        ).not.toThrow();
      expect(() => assertReleaseVersionMatchesPackage(root, "0.4.0")).toThrow(
        "release version 0.4.0 does not match package.json 0.3.1",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("planPublishSteps includes git tag, gh release, and optional tap update", () => {
    const withTap = planPublishSteps({
      tag: "v0.3.1",
      version: "0.3.1",
      tarballPath: "/tmp/tailrex-v0.3.1.tar.gz",
      bottlePath: "/tmp/tailrex-0.3.1.all.bottle.tar.gz",
      checksumsPath: "/tmp/SHA256SUMS.txt",
      formulaPath: "/tmp/tailrex.rb",
      repoSlug: "akameco/tailrex",
      tapRepo: "akameco/homebrew-tap",
      skipTap: false,
    });
    expect(withTap.map((s) => s.id)).toEqual([
      "git-tag",
      "git-push-tag",
      "gh-release",
      "tap-clone",
      "tap-push",
    ]);
    expect(withTap[2]!.cmd).toContain("/tmp/tailrex-0.3.1.all.bottle.tar.gz");
    expect(withTap[2]!.cmd).toContain("akameco/tailrex");
    expect(withTap[3]!.cmd).toContain("akameco/homebrew-tap");

    const withoutTap = planPublishSteps({
      tag: "v0.3.1",
      version: "0.3.1",
      tarballPath: "/tmp/tailrex-v0.3.1.tar.gz",
      checksumsPath: "/tmp/SHA256SUMS.txt",
      formulaPath: "/tmp/tailrex.rb",
      repoSlug: "akameco/tailrex",
      tapRepo: "akameco/homebrew-tap",
      skipTap: true,
    });
    expect(withoutTap.map((s) => s.id)).toEqual([
      "git-tag",
      "git-push-tag",
      "gh-release",
    ]);
  });

  test("writeBottleTarGz builds a relocatable :all bottle with executable wrapper and receipt", async () => {
    const bundleDir = makeTempDir("tailrex-bundle-");
    mkdirSync(join(bundleDir, "dist"), { recursive: true });
    writeFileSync(join(bundleDir, "cli.js"), "console.log('cli');\n");
    writeFileSync(join(bundleDir, "server.js"), "console.log('srv');\n");
    writeFileSync(join(bundleDir, "dist", "index.html"), "<!doctype html>\n");
    const bottlePath = join(
      makeTempDir("tailrex-bottle-out-"),
      bottleFilename("0.3.1"),
    );

    await writeBottleTarGz({
      bundleDir,
      version: "0.3.1",
      bottlePath,
      builtAt: "2026-12-23T06:00:00Z",
    });

    const listed = Bun.spawnSync(["tar", "-tvzf", bottlePath], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(listed.exitCode).toBe(0);
    const lines = listed.stdout.toString().trim().split("\n");
    const wrapperLine = lines.find((line) =>
      line.endsWith("tailrex/0.3.1/bin/tailrex"),
    );
    expect(wrapperLine).toBeDefined();
    expect(wrapperLine!.startsWith("-rwxr-xr-x")).toBe(true);
    expect(
      lines.some((line) => line.endsWith("tailrex/0.3.1/libexec/cli.js")),
    ).toBe(true);
    expect(
      lines.some((line) =>
        line.endsWith("tailrex/0.3.1/libexec/dist/index.html"),
      ),
    ).toBe(true);

    const receiptRaw = Bun.spawnSync(
      ["tar", "-xOzf", bottlePath, "tailrex/0.3.1/INSTALL_RECEIPT.json"],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(receiptRaw.exitCode).toBe(0);
    const receipt = JSON.parse(receiptRaw.stdout.toString()) as {
      arch: string;
      built_as_bottle: boolean;
      source: { versions: { stable: string }; tap: string };
    };
    expect(receipt.arch).toBe("all");
    expect(receipt.built_as_bottle).toBe(true);
    expect(receipt.source.versions.stable).toBe("0.3.1");
    expect(receipt.source.tap).toBe("akameco/tap");
  });

  test("writeTarGz packages nested files into a standard gzip tarball via Bun.Archive", async () => {
    const stageDir = makeTempDir("tailrex-stage-");
    mkdirSync(join(stageDir, "dist", "fonts"), { recursive: true });
    writeFileSync(join(stageDir, "server.js"), "console.log('ok');\n");
    writeFileSync(join(stageDir, "dist", "fonts", "font.woff2"), "wOF2");
    const tarball = join(makeTempDir("tailrex-tar-"), "bundle.tar.gz");

    await writeTarGz(stageDir, tarball);

    const files = await new Bun.Archive(
      await Bun.file(tarball).bytes(),
    ).files();
    expect([...files.keys()].sort()).toEqual([
      "dist/fonts/font.woff2",
      "server.js",
    ]);
    expect(await files.get("server.js")!.text()).toBe("console.log('ok');\n");

    const listed = Bun.spawnSync(["tar", "-tzf", tarball], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout.toString().trim().split("\n").sort()).toEqual([
      "dist/fonts/font.woff2",
      "server.js",
    ]);
  });
});

describe("scripts/build Bun.Image", () => {
  test("resizes RGBA PNG while preserving alpha channel and exact dimensions", async () => {
    const rgba = new Uint8Array(16 * 16 * 4);
    for (let i = 0; i < 16 * 16; i++) {
      rgba[i * 4] = 255;
      rgba[i * 4 + 1] = 255;
      rgba[i * 4 + 2] = 255;
      rgba[i * 4 + 3] = i % 2 === 0 ? 255 : 0;
    }
    const sourcePng = encodeRgbaPng(16, 16, rgba);
    const resized = await new Bun.Image(sourcePng).resize(8, 8).png().bytes();
    const decoded = decodePng(resized);
    expect(decoded.width).toBe(8);
    expect(decoded.height).toBe(8);
    expect(decoded.colorType).toBe(6);
  });
});
