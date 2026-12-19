import { describe, expect, test } from "bun:test";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { agentPlist, escapeXml } from "../scripts/launchd";
import { checkAccess, isSameOrigin, parseLogins } from "../server/access";
import {
  PendingPrompts,
  answersFor,
  langOf,
  parseHidIdleSeconds,
  promptNotification,
  reasonToNotify,
  startNotifier,
  type PromptNotice,
} from "../server/notify";
import { extractTerminalSnippet } from "../server/notify-content";
import { readJson } from "../server/http";
import {
  parseEndpoint,
  parsePromptAnswer,
  parseSubscription,
} from "../server/push-requests";
import { clientCloseCode, firstProtocol } from "../server/relay";
import { rexSocketUrl } from "../server/rexsocket";
import { parsePort, resolveDistDir } from "../server/server";
import {
  contentTypeOf,
  parseFrameOrigins,
  securityHeaders,
  serveDirectory,
  servedPath,
} from "../server/static";
import { firstFreePath, shellSafeFileName } from "../server/upload";

const tempDir = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

describe("access", () => {
  const allowed = parseLogins(" Alice@example.com, ,bob@example.com ");
  const requester = (
    overrides: Partial<Parameters<typeof checkAccess>[0]>,
  ) => ({
    tailscaleLogin: null,
    forwardedFor: null,
    address: "127.0.0.1",
    ...overrides,
  });

  test("allowed logins are trimmed, lowercased and non-empty", () => {
    expect([...allowed]).toEqual(["alice@example.com", "bob@example.com"]);
  });

  test("tailscale serve requests need an allowed login on loopback", () => {
    expect(
      checkAccess(requester({ tailscaleLogin: "ALICE@example.com" }), allowed),
    ).toEqual({
      ok: true,
      who: "ALICE@example.com",
    });
    expect(
      checkAccess(requester({ tailscaleLogin: "eve@example.com" }), allowed),
    ).toEqual({
      ok: false,
      why: "login eve@example.com is not allowed",
    });
    expect(
      checkAccess(
        requester({
          tailscaleLogin: "ALICE@example.com",
          address: "100.64.0.5",
        }),
        allowed,
      ),
    ).toEqual({
      ok: false,
      why: "not a loopback request",
    });
  });

  test("without a login only direct loopback connections are allowed", () => {
    for (const address of ["127.0.0.1", "::1", "::ffff:127.0.0.1"])
      expect(checkAccess(requester({ address }), allowed).ok).toBe(true);
    expect(checkAccess(requester({ address: "192.168.1.2" }), allowed).ok).toBe(
      false,
    );
    expect(
      checkAccess(requester({ forwardedFor: "100.64.0.1" }), allowed).ok,
    ).toBe(false);
    expect(checkAccess(requester({ address: undefined }), allowed).ok).toBe(
      false,
    );
  });

  test("only requests from this server's own origin count as same-origin", () => {
    const request = (
      origin: string | null,
      extraHeaders: Record<string, string> = {},
    ) =>
      new Request("http://127.0.0.1:7298/api/upload", {
        headers: {
          host: "127.0.0.1:7298",
          ...(origin ? { origin } : {}),
          ...extraHeaders,
        },
      });
    expect(isSameOrigin(request("http://127.0.0.1:7298"))).toBe(true);
    expect(
      isSameOrigin(
        request("https://127.0.0.1:7298", { "x-forwarded-proto": "https" }),
      ),
    ).toBe(true);
    expect(
      isSameOrigin(
        request("http://127.0.0.1:7298", { "x-forwarded-proto": "https" }),
      ),
    ).toBe(false);
    expect(isSameOrigin(request("ftp://127.0.0.1:7298"))).toBe(false);
    expect(isSameOrigin(request("https://evil.example"))).toBe(false);
    expect(isSameOrigin(request("null"))).toBe(false);
    expect(isSameOrigin(request(null))).toBe(false);
  });
});

describe("notifications", () => {
  const status = (s: string) => ({ status: s });

  test("notify when a program starts waiting for the user", () => {
    expect(reasonToNotify(status("working"), status("blocked"))).toBe(
      "blocked",
    );
    expect(reasonToNotify(undefined, status("blocked"))).toBe("blocked");
    expect(reasonToNotify(status("blocked"), status("blocked"))).toBeNull();
    expect(reasonToNotify(status("working"), status("done"))).toBe("done");
    expect(reasonToNotify(undefined, status("done"))).toBeNull();
    expect(reasonToNotify(status("done"), status("working"))).toBeNull();
  });

  test("only Claude Code permission prompts get answer buttons", () => {
    expect(
      answersFor({
        status: "blocked",
        kind: "permission",
        app: "claude-code",
      }).map((a) => [a.action, a.keys]),
    ).toEqual([
      ["allow", "1"],
      ["deny", "\x1b"],
    ]);
    expect(
      answersFor({ status: "blocked", kind: "question", app: "claude-code" }),
    ).toEqual([]);
    expect(
      answersFor({ status: "blocked", kind: "permission", app: "cargo" }),
    ).toEqual([]);
    expect(answersFor({ status: "done", app: "claude-code" })).toEqual([]);
  });

  test("a subscription's language is Japanese unless it asked for English", () => {
    expect(langOf("en")).toBe("en");
    expect(langOf("ja")).toBe("ja");
    expect(langOf("fr")).toBe("ja");
    expect(langOf(undefined)).toBe("ja");
  });

  const notice: PromptNotice = {
    reason: "blocked",
    status: {
      status: "blocked",
      kind: "permission",
      app: "claude-code",
      msg: "Run ls?",
    },
    sessionLabel: "work",
    sessionId: "session:1",
    windowId: "window:1",
    blockId: "block:1",
    token: "t",
    answers: answersFor({
      status: "blocked",
      kind: "permission",
      app: "claude-code",
    }),
  };

  test("notifications are written in the subscriber's language", () => {
    expect(promptNotification("ja", notice)).toMatchObject({
      title: "work: 許可待ち",
      body: "Claude Code — Run ls?",
      tag: "block:1",
      token: "t",
      actions: [
        { action: "allow", title: "許可" },
        { action: "deny", title: "拒否" },
      ],
    });
    expect(promptNotification("en", notice).title).toBe(
      "work: Needs permission",
    );
  });

  test("a finished program is named by its block title when it reports no app", () => {
    const done = promptNotification("en", {
      ...notice,
      reason: "done",
      status: { status: "done" },
      blockTitle: "vim",
      answers: [],
    });
    expect(done).toMatchObject({
      title: "work: Done",
      body: "vim",
      actions: [],
    });
    expect(
      promptNotification("ja", {
        ...notice,
        reason: "blocked",
        status: { status: "blocked", kind: "other" },
      }).body,
    ).toBe("プログラム");
  });

  test("includes meaningful window or block labels in the notification title", () => {
    expect(
      promptNotification("ja", { ...notice, windowLabel: "hg-2820" }).title,
    ).toBe("work / hg-2820: 許可待ち");
    expect(
      promptNotification("ja", {
        ...notice,
        windowLabel: "Window a1b2c3d4",
        blockLabel: "hg-2820-verify",
      }).title,
    ).toBe("work / hg-2820-verify: 許可待ち");
    expect(
      promptNotification("ja", {
        ...notice,
        windowLabel: "Window a1b2c3d4",
        blockLabel: "shell",
      }).title,
    ).toBe("work: 許可待ち");
  });

  test("combines topic, program display name, and snippet without duplication", () => {
    const withTitleAndSnippet = promptNotification("ja", {
      ...notice,
      reason: "done",
      status: { status: "done", app: "claude-code" },
      windowLabel: "hg-2820",
      blockTitle: "✳ HG-2820 レビュー人気アイテム順位バッジの色",
      snippet: "1〜3位の順位バッジを金・銀・銅に変更しました。",
      answers: [],
    });
    expect(withTitleAndSnippet).toMatchObject({
      title: "work / hg-2820: 完了",
      body: "HG-2820 レビュー人気アイテム順位バッジの色 (Claude Code)\n1〜3位の順位バッジを金・銀・銅に変更しました。",
    });

    const statusTitleWins = promptNotification("ja", {
      ...notice,
      reason: "done",
      status: {
        status: "done",
        app: "claude-code",
        title: "テスト修正",
        msg: "すべて通過しました",
      },
      blockTitle: "別のタイトル",
      snippet: "無視される抜粋",
      answers: [],
    });
    expect(statusTitleWins.body).toBe(
      "テスト修正 (Claude Code)\nすべて通過しました",
    );
  });

  test("the Mac's idle time is read from ioreg in seconds", () => {
    expect(parseHidIdleSeconds('    "HIDIdleTime" = 2500000000\n')).toBe(2.5);
    expect(parseHidIdleSeconds("")).toBeNull();
  });
});

describe("extractTerminalSnippet", () => {
  test("extracts Claude Code done response while dropping ghost text and status bar", () => {
    const screen = [
      "確認してほしいこと",
      "- #6445 の中身を確認したうえ",
      "  で、マージしてください。",
      "",
      "✻ Crunched for 1m 38s · done 7:11 PM",
      "",
      "───────────────────────────────────────────────────────────",
      "❯ #6445 をマージして",
      "───────────────────────────────────────────────────────────",
      "  front_hairgora/feature_hg-2820 [worktree] - PR: feat: …",
      "  ⏵⏵ auto mode on · PR #6444 · ⧉ HG-2820 レビュー人気ア…",
    ].join("\n");

    const snippet = extractTerminalSnippet(screen, "done");
    expect(snippet).toBe(
      "確認してほしいこと - #6445 の中身を確認したうえで、マージしてください。",
    );
  });

  test("drops Claude Code footer lines after Brewed summary", () => {
    const screen = [
      "● PR #6387 のコンフリクトを解消して push しました。",
      "",
      "✻ Brewed for 11m 45s · done 5:23 PM",
      "  ⎿  Referenced file ../../../tmp/files.json",
      "  ⎿  Skills restored (backlog, linear-guide)",
      "",
      "∷ Compacted while idle, before the prompt cache",
      '  expired · turn off with "idleCompaction": false',
      "─────────────────────────────────────────────",
      "❯ ",
      "─────────────────────────────────────────────",
      "  tailrex (main) | Opus 5.5 | ctx:40% | $7…",
    ].join("\n");

    expect(extractTerminalSnippet(screen, "done")).toBe(
      "PR #6387 のコンフリクトを解消して push しました。",
    );
  });

  test("extracts blocked permission prompt without numbered choices or key hints", () => {
    const screen = [
      "─────────────────────────────────────────────",
      "Bash command",
      "",
      "  git push origin feat/rich-notification-content",
      "",
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. Yes, and don't ask again for git push commands",
      "  3. No",
      "Esc to cancel · Tab to amend",
    ].join("\n");

    expect(extractTerminalSnippet(screen, "blocked")).toBe(
      "Bash command git push origin feat/rich-notification-content Do you want to proceed?",
    );
  });

  test("extracts Antigravity done response above the input box", () => {
    const screen = [
      "次のステップ（必要に応じて）",
      "",
      "• tailrex setup を実行すると既存の設定が移行されます。",
      "",
      "────────────────────────────────────────────────",
      ">",
      "────────────────────────────────────────────────",
      "tailrex (main) | Orchestrator (Neon) [idle] | ct",
    ].join("\n");

    expect(extractTerminalSnippet(screen, "done")).toBe(
      "次のステップ（必要に応じて） • tailrex setup を実行すると既存の設定が移行されます。",
    );
  });

  test("handles plain CLI output and empty screen", () => {
    expect(
      extractTerminalSnippet(
        "Build succeeded\nAll 42 checks passed\n$ ",
        "done",
      ),
    ).toBe("Build succeeded All 42 checks passed");
    expect(extractTerminalSnippet("", "done")).toBeUndefined();
    expect(extractTerminalSnippet("   \n❯ \n", "blocked")).toBeUndefined();
  });
});

describe("pending prompts", () => {
  const prompt = {
    sessionId: "s",
    blockId: "b",
    updatedAt: "1",
    answers: answersFor({
      status: "blocked",
      kind: "permission",
      app: "claude-code",
    }),
  };

  test("a token answers once", () => {
    const prompts = new PendingPrompts();
    const token = prompts.offer(prompt);
    {
      using claim = prompts.claim(token, "allow");
      expect(claim?.answer.keys).toBe("1");
      claim?.settle();
    }
    expect(prompts.claim(token, "allow")).toBeNull();
  });

  test("an unsettled claim gives the token back", () => {
    const prompts = new PendingPrompts();
    const token = prompts.offer(prompt);
    {
      using claim = prompts.claim(token, "deny");
      expect(claim?.answer.keys).toBe("\x1b");
      expect(prompts.claim(token, "deny")).toBeNull();
    }
    expect(prompts.claim(token, "deny")).not.toBeNull();
  });

  test("unknown actions and expired tokens are refused", () => {
    let now = 0;
    const prompts = new PendingPrompts(() => now);
    const token = prompts.offer(prompt);
    expect(prompts.claim(token, "maybe")).toBeNull();
    now = 30 * 60_000 + 1;
    expect(prompts.claim(token, "allow")).toBeNull();
  });

  test("evicts oldest tokens past the pending limit", () => {
    const prompts = new PendingPrompts();
    const first = prompts.offer(prompt);
    for (let i = 0; i < 256; i++) prompts.offer(prompt);
    expect(prompts.claim(first, "allow")).toBeNull();
  });
});

describe("subscription persistence", () => {
  test("recovers from corrupt subscription files and serializes concurrent writes", async () => {
    const stateDir = tempDir("tailrex-sub-");
    writeFileSync(join(stateDir, "push-subscriptions.json"), "{corrupt json");
    const dummySocket = () => ({ close() {} }) as unknown as WebSocket;
    const notifier = await startNotifier({
      stateDir,
      controlUrl: "ws://127.0.0.1:1/control",
      makeSocket: dummySocket,
    });
    const keys = {
      p256dh:
        "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
      auth: "tBHItJI5svbpez7KI4CCXg",
    };
    await Promise.all([
      notifier.subscribe({
        endpoint: "https://push.example/1",
        keys,
        lang: "ja",
      }),
      notifier.subscribe({
        endpoint: "https://push.example/2",
        keys,
        lang: "en",
      }),
    ]);
    notifier.close();
    const saved = JSON.parse(
      readFileSync(join(stateDir, "push-subscriptions.json"), "utf8"),
    ) as { endpoint: string }[];
    expect(saved.map((entry) => entry.endpoint)).toEqual([
      "https://push.example/1",
      "https://push.example/2",
    ]);
  });
});

describe("push requests", () => {
  const keys = {
    p256dh:
      "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
    auth: "tBHItJI5svbpez7KI4CCXg",
  };

  test("endpoints must be valid https URLs", () => {
    expect(parseEndpoint({ endpoint: "https://push.example/1" })).toBe(
      "https://push.example/1",
    );
    expect(parseEndpoint({ endpoint: "http://push.example/1" })).toBeNull();
    expect(parseEndpoint({ endpoint: "https://" })).toBeNull();
    expect(parseEndpoint(null)).toBeNull();
  });

  test("subscriptions need valid P-256 public key and auth secret", () => {
    expect(
      parseSubscription({
        endpoint: "https://p/1",
        keys,
        lang: "en",
        extra: 1,
      }),
    ).toEqual({
      endpoint: "https://p/1",
      keys,
      lang: "en",
    });
    expect(
      parseSubscription({
        endpoint: "https://p/1",
        keys: { p256dh: keys.p256dh, auth: "short" },
      }),
    ).toBeNull();
    expect(
      parseSubscription({
        endpoint: "https://p/1",
        keys: { p256dh: "short", auth: keys.auth },
      }),
    ).toBeNull();
    expect(parseSubscription({ endpoint: "https://p/1" })).toBeNull();
  });

  test("an answer needs non-empty token and action", () => {
    expect(parsePromptAnswer({ token: "t", action: "allow" })).toEqual({
      token: "t",
      action: "allow",
    });
    expect(parsePromptAnswer({ token: "", action: "allow" })).toBeNull();
    expect(parsePromptAnswer({ token: "t", action: "" })).toBeNull();
    expect(parsePromptAnswer({ token: "t" })).toBeNull();
    expect(parsePromptAnswer("nope")).toBeNull();
  });
});

describe("relay", () => {
  test("close codes that can't be sent become a resumable drop", () => {
    expect(clientCloseCode(1005)).toBe(4006);
    expect(clientCloseCode(1006)).toBe(4006);
    expect(clientCloseCode(1000)).toBe(1000);
    expect(clientCloseCode(4001)).toBe(4001);
  });

  test("the first offered subprotocol is used", () => {
    expect(firstProtocol("rex.control.v1, other")).toBe("rex.control.v1");
    expect(firstProtocol(null)).toBe("");
  });
});

describe("rex socket", () => {
  test("a socket path with spaces is reached through a link", () => {
    const stateDir = tempDir("tailrex-sock-");
    const socketPath = join(tempDir("rex web "), "server.sock");
    expect(rexSocketUrl(socketPath, stateDir)("/api/control")).toBe(
      `ws+unix://${stateDir}/rex.sock:/api/control`,
    );
    expect(readlinkSync(join(stateDir, "rex.sock"))).toBe(socketPath);
  });

  test("a stale or dangling link is replaced", () => {
    const stateDir = tempDir("tailrex-sock-");
    symlinkSync(join(stateDir, "gone"), join(stateDir, "rex.sock"));
    const socketPath = join(tempDir("rex web "), "server.sock");
    rexSocketUrl(socketPath, stateDir);
    expect(lstatSync(join(stateDir, "rex.sock")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(stateDir, "rex.sock"))).toBe(socketPath);
  });

  test("a path without spaces is used as is", () => {
    expect(rexSocketUrl("/tmp/rex.sock", "/unused")("/api/data")).toBe(
      "ws+unix:///tmp/rex.sock:/api/data",
    );
  });
});

describe("static files", () => {
  test("directories serve index.html and paths stay inside the served directory", () => {
    expect(servedPath("/")).toBe("/index.html");
    expect(servedPath("/app.js")).toBe("/app.js");
    expect(servedPath("/a/%2e%2e/%2e%2e/etc/passwd")).toBe("/etc/passwd");
    expect(servedPath("/%E0%A4%A")).toBeNull();
    expect(servedPath("/file%00.js")).toBeNull();
    expect(servedPath("/a%5cb")).toBeNull();
  });

  test("content types follow the extension", () => {
    expect(contentTypeOf("/manifest.webmanifest")).toBe(
      "application/manifest+json",
    );
    expect(contentTypeOf("/app.js")).toBe("text/javascript; charset=utf-8");
    expect(contentTypeOf("/README")).toBe("application/octet-stream");
  });

  test("other sites may not frame the app and security headers are applied", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tailrex-static-"));
    writeFileSync(join(dir, "index.html"), "<!doctype html>");
    const handler = serveDirectory(dir);
    const response = await handler(new Request("http://127.0.0.1/"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'self'",
    );
    expect(response.headers.get("content-security-policy")).toContain(
      "default-src 'self'",
    );
    expect(response.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const etag = response.headers.get("etag")!;
    expect(etag).toMatch(/^"\d+-\d+"$/);

    const notModified = await handler(
      new Request("http://127.0.0.1/", { headers: { "if-none-match": etag } }),
    );
    expect(notModified.status).toBe(304);
    expect(await notModified.text()).toBe("");

    const head = await handler(
      new Request("http://127.0.0.1/", { method: "HEAD" }),
    );
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("15");
    expect(await head.text()).toBe("");

    const post = await handler(
      new Request("http://127.0.0.1/", { method: "POST" }),
    );
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET, HEAD");
  });

  test("allowed origins may frame the app, and X-Frame-Options is dropped for them", () => {
    const headers = securityHeaders(["chrome-extension://abcdefghijklmnop"]);
    expect(headers["content-security-policy"]).toContain(
      "frame-ancestors 'self' chrome-extension://abcdefghijklmnop",
    );
    expect(headers["x-frame-options"]).toBeUndefined();
  });

  test("frame origins that could widen the policy are dropped", () => {
    expect(
      parseFrameOrigins(
        " chrome-extension://abc , http://localhost:5173,*,https://x.dev/path,'none',https://a b",
      ),
    ).toEqual(["chrome-extension://abc", "http://localhost:5173"]);
    expect(parseFrameOrigins("")).toEqual([]);
  });

  test("negotiates zstd and gzip compression, Vary, compressed ETags, weak 304, and immutable font caching", async () => {
    const dir = tempDir("tailrex-compress-");
    const appText = "console.log('hello');\n".repeat(80);
    writeFileSync(join(dir, "app.js"), appText);
    mkdirSync(join(dir, "fonts"), { recursive: true });
    writeFileSync(join(dir, "fonts", "mono.woff2"), "wOF2");
    const handler = serveDirectory(dir);

    const zstdRes = await handler(
      new Request("http://127.0.0.1/app.js", {
        headers: { "accept-encoding": "gzip, zstd" },
      }),
    );
    expect(zstdRes.status).toBe(200);
    expect(zstdRes.headers.get("content-encoding")).toBe("zstd");
    expect(zstdRes.headers.get("vary")).toBe("Accept-Encoding");
    const zstdEtag = zstdRes.headers.get("etag")!;
    expect(zstdEtag).toMatch(/^"\d+-\d+-zst"$/);
    const zstdBytes = new Uint8Array(await zstdRes.arrayBuffer());
    expect(
      Buffer.from(Bun.zstdDecompressSync(zstdBytes)).toString("utf8"),
    ).toBe(appText);

    const weak304 = await handler(
      new Request("http://127.0.0.1/app.js", {
        headers: {
          "accept-encoding": "zstd",
          "if-none-match": `W/${zstdEtag}`,
        },
      }),
    );
    expect(weak304.status).toBe(304);

    const gzipRes = await handler(
      new Request("http://127.0.0.1/app.js", {
        headers: { "accept-encoding": "gzip" },
      }),
    );
    expect(gzipRes.status).toBe(200);
    expect(gzipRes.headers.get("content-encoding")).toBe("gzip");
    expect(gzipRes.headers.get("etag")).toMatch(/^"\d+-\d+-gz"$/);

    const fontRes = await handler(
      new Request("http://127.0.0.1/fonts/mono.woff2", {
        headers: { "accept-encoding": "zstd, gzip" },
      }),
    );
    expect(fontRes.status).toBe(200);
    expect(fontRes.headers.get("content-encoding")).toBeNull();
    expect(fontRes.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );

    const concurrent = await Promise.all(
      Array.from({ length: 4 }, () =>
        handler(
          new Request("http://127.0.0.1/app.js", {
            headers: { "accept-encoding": "zstd" },
          }),
        ),
      ),
    );
    for (const res of concurrent) {
      expect(res.status).toBe(200);
      expect(res.headers.get("content-encoding")).toBe("zstd");
      const raw = new Uint8Array(await res.arrayBuffer());
      expect(Buffer.from(Bun.zstdDecompressSync(raw)).toString("utf8")).toBe(
        appText,
      );
    }

    for (const accept of ["gzip, deflate, br", "gzip, deflate, br, zstd"]) {
      const brRes = await handler(
        new Request("http://127.0.0.1/app.js", {
          headers: { "accept-encoding": accept },
        }),
      );
      expect(brRes.status).toBe(200);
      expect(brRes.headers.get("content-encoding")).toBe("br");
      expect(brRes.headers.get("vary")).toBe("Accept-Encoding");
      const brEtag = brRes.headers.get("etag")!;
      expect(brEtag).toMatch(/^"\d+-\d+-br"$/);
      const brBytes = new Uint8Array(await brRes.arrayBuffer());
      expect(Buffer.from(brotliDecompressSync(brBytes)).toString("utf8")).toBe(
        appText,
      );

      const brNotModified = await handler(
        new Request("http://127.0.0.1/app.js", {
          headers: {
            "accept-encoding": accept,
            "if-none-match": `W/${brEtag}`,
          },
        }),
      );
      expect(brNotModified.status).toBe(304);
    }
  });
});

describe("http & server helpers", () => {
  test("readJson enforces streamed byte cap and concatenates multi-chunk JSON", async () => {
    const oversized = new Request("http://127.0.0.1/api/test", {
      method: "POST",
      body: JSON.stringify({ data: "x".repeat(200) }),
    });
    expect(await readJson(oversized, 64)).toBeNull();

    const valid = new Request("http://127.0.0.1/api/test", {
      method: "POST",
      body: JSON.stringify({ ok: true }),
    });
    expect(await readJson(valid, 64)).toEqual({ ok: true });

    const enc = new TextEncoder();
    const chunked = new Request("http://127.0.0.1/api/test", {
      method: "POST",
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(enc.encode('{"multi":'));
          controller.enqueue(enc.encode("[1,2,3]}"));
          controller.close();
        },
      }),
    });
    expect(await readJson(chunked, 128)).toEqual({ multi: [1, 2, 3] });
  });

  test("parsePort reports the failing environment variable name and resolveDistDir respects overrides", () => {
    expect(parsePort("TAILREX_PORT", undefined, 7298)).toBe(7298);
    expect(() => parsePort("TAILREX_PREVIEW_PORT", "70000", 7299)).toThrow(
      "invalid TAILREX_PREVIEW_PORT: 70000",
    );
    expect(
      resolveDistDir("/app/server", { TAILREX_DIST_DIR: " /custom/dist " }),
    ).toBe("/custom/dist");
  });

  test("extractTerminalSnippet strips ANSI, APC, and charset sequences", () => {
    const screen =
      '\x1b_rex1;1;{"type":"ping"}\x1b\\\x1b(B\x1b[32mbuild finished cleanly\x1b[0m';
    expect(extractTerminalSnippet(screen, "done")).toBe(
      "build finished cleanly",
    );
  });
});

describe("launchd", () => {
  test("escapes all XML special characters and carries TAILREX_* variables", () => {
    expect(escapeXml(`a&b<c>d"e'f`)).toBe("a&amp;b&lt;c&gt;d&quot;e&apos;f");
    const plist = agentPlist({
      execPath: "/usr/local/bin/bun",
      workDir: "/tmp/rex&web",
      logPath: "/tmp/rex'log",
      env: {
        TAILREX_PORT: "7298",
        TAILREX_ALLOWED_LOGINS: "a<b@example.com",
        OTHER_VAR: "ignored",
      },
    });
    expect(plist).toContain("<key>TAILREX_PORT</key><string>7298</string>");
    expect(plist).toContain(
      "<key>TAILREX_ALLOWED_LOGINS</key><string>a&lt;b@example.com</string>",
    );
    expect(plist).not.toContain("OTHER_VAR");
  });
});

describe("upload names", () => {
  test("uploaded file names are safe to type unquoted", () => {
    expect(shellSafeFileName("Screenshot 2026-12-15 at 10.00.00.png")).toBe(
      "Screenshot_2026-12-15_at_10.00.00.png",
    );
    expect(shellSafeFileName("../../etc/passwd")).toBe("passwd");
    expect(shellSafeFileName("スクショ (1).JPG")).toBe("スクショ_1.JPG");
    expect(shellSafeFileName("$(rm -rf ~);.sh")).toBe("rm_-rf.sh");
    expect(shellSafeFileName("")).toBe("file");
    expect(shellSafeFileName(".bashrc")).toBe("bashrc");
  });

  test("firstFreePath doesn't overwrite", () => {
    const dir = tempDir("rw-");
    writeFileSync(firstFreePath(dir, "a.png"), "x");
    expect(firstFreePath(dir, "a.png")).toBe(`${dir}/a-2.png`);
  });
});
