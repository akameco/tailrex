import { describe, expect, test } from "bun:test";
import { lstatSync, mkdtempSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkAccess, isSameOrigin, parseLogins } from "../server/access";
import {
  PendingPrompts,
  answersFor,
  langOf,
  parseHidIdleSeconds,
  promptNotification,
  reasonToNotify,
  type PromptNotice,
} from "../server/notify";
import { parseEndpoint, parsePromptAnswer, parseSubscription } from "../server/push-requests";
import { clientCloseCode, firstProtocol } from "../server/relay";
import { rexSocketUrl } from "../server/rexsocket";
import { contentTypeOf, framingHeaders, parseFrameOrigins, serveDirectory, servedPath } from "../server/static";
import { firstFreePath, shellSafeFileName } from "../server/upload";

const tempDir = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

describe("access", () => {
  const allowed = parseLogins(" Alice@example.com, ,bob@example.com ");
  const requester = (overrides: Partial<Parameters<typeof checkAccess>[0]>) => ({
    tailscaleLogin: null,
    forwardedFor: null,
    address: "127.0.0.1",
    ...overrides,
  });

  test("allowed logins are trimmed, lowercased and non-empty", () => {
    expect([...allowed]).toEqual(["alice@example.com", "bob@example.com"]);
  });

  test("tailscale serve requests need an allowed login", () => {
    expect(checkAccess(requester({ tailscaleLogin: "ALICE@example.com" }), allowed)).toEqual({ ok: true, who: "ALICE@example.com" });
    expect(checkAccess(requester({ tailscaleLogin: "eve@example.com" }), allowed)).toEqual({ ok: false, why: "login eve@example.com is not allowed" });
  });

  test("without a login only direct loopback connections are allowed", () => {
    for (const address of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) expect(checkAccess(requester({ address }), allowed).ok).toBe(true);
    expect(checkAccess(requester({ address: "192.168.1.2" }), allowed).ok).toBe(false);
    expect(checkAccess(requester({ forwardedFor: "100.64.0.1" }), allowed).ok).toBe(false);
    expect(checkAccess(requester({ address: undefined }), allowed).ok).toBe(false);
  });

  test("only requests from this server's own origin count as same-origin", () => {
    const request = (origin: string | null) =>
      new Request("http://127.0.0.1:7298/api/upload", { headers: { host: "127.0.0.1:7298", ...(origin ? { origin } : {}) } });
    expect(isSameOrigin(request("http://127.0.0.1:7298"))).toBe(true);
    expect(isSameOrigin(request("https://evil.example"))).toBe(false);
    expect(isSameOrigin(request("null"))).toBe(false);
    expect(isSameOrigin(request(null))).toBe(false);
  });
});

describe("notifications", () => {
  const status = (s: string) => ({ status: s });

  test("notify when a program starts waiting for the user", () => {
    expect(reasonToNotify(status("working"), status("blocked"))).toBe("blocked");
    expect(reasonToNotify(undefined, status("blocked"))).toBe("blocked");
    expect(reasonToNotify(status("blocked"), status("blocked"))).toBeNull();
    expect(reasonToNotify(status("working"), status("done"))).toBe("done");
    expect(reasonToNotify(undefined, status("done"))).toBeNull();
    expect(reasonToNotify(status("done"), status("working"))).toBeNull();
  });

  test("only Claude Code permission prompts get answer buttons", () => {
    expect(answersFor({ status: "blocked", kind: "permission", app: "claude-code" }).map((a) => [a.action, a.keys])).toEqual([
      ["allow", "1"],
      ["deny", "\x1b"],
    ]);
    expect(answersFor({ status: "blocked", kind: "question", app: "claude-code" })).toEqual([]);
    expect(answersFor({ status: "blocked", kind: "permission", app: "cargo" })).toEqual([]);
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
    status: { status: "blocked", kind: "permission", app: "claude-code", msg: "Run ls?" },
    sessionLabel: "work",
    sessionId: "session:1",
    windowId: "window:1",
    blockId: "block:1",
    token: "t",
    answers: answersFor({ status: "blocked", kind: "permission", app: "claude-code" }),
  };

  test("notifications are written in the subscriber's language", () => {
    expect(promptNotification("ja", notice)).toMatchObject({
      title: "work: 許可待ち",
      body: "claude-code — Run ls?",
      tag: "block:1",
      token: "t",
      actions: [
        { action: "allow", title: "許可" },
        { action: "deny", title: "拒否" },
      ],
    });
    expect(promptNotification("en", notice).title).toBe("work: Needs permission");
  });

  test("a finished program is named by its block title when it reports no app", () => {
    const done = promptNotification("en", { ...notice, reason: "done", status: { status: "done" }, blockTitle: "vim", answers: [] });
    expect(done).toMatchObject({ title: "work: Done", body: "vim", actions: [] });
    expect(promptNotification("ja", { ...notice, reason: "blocked", status: { status: "blocked", kind: "other" } }).body).toBe("プログラム");
  });

  test("the Mac's idle time is read from ioreg in seconds", () => {
    expect(parseHidIdleSeconds('    "HIDIdleTime" = 2500000000\n')).toBe(2.5);
    expect(parseHidIdleSeconds("")).toBeNull();
  });
});

describe("pending prompts", () => {
  const prompt = { sessionId: "s", blockId: "b", updatedAt: "1", answers: answersFor({ status: "blocked", kind: "permission", app: "claude-code" }) };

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
});

describe("push requests", () => {
  const keys = { p256dh: "p", auth: "a" };

  test("endpoints must be https", () => {
    expect(parseEndpoint({ endpoint: "https://push.example/1" })).toBe("https://push.example/1");
    expect(parseEndpoint({ endpoint: "http://push.example/1" })).toBeNull();
    expect(parseEndpoint(null)).toBeNull();
  });

  test("subscriptions need both keys", () => {
    expect(parseSubscription({ endpoint: "https://p/1", keys, lang: "en", extra: 1 })).toEqual({ endpoint: "https://p/1", keys, lang: "en" });
    expect(parseSubscription({ endpoint: "https://p/1", keys: { p256dh: "p", auth: "" } })).toBeNull();
    expect(parseSubscription({ endpoint: "https://p/1" })).toBeNull();
  });

  test("an answer needs a token and an action", () => {
    expect(parsePromptAnswer({ token: "t", action: "allow" })).toEqual({ token: "t", action: "allow" });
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
    const stateDir = tempDir("rex-web-sock-");
    const socketPath = join(tempDir("rex web "), "server.sock");
    expect(rexSocketUrl(socketPath, stateDir)("/api/control")).toBe(`ws+unix://${stateDir}/rex.sock:/api/control`);
    expect(readlinkSync(join(stateDir, "rex.sock"))).toBe(socketPath);
  });

  test("a stale or dangling link is replaced", () => {
    const stateDir = tempDir("rex-web-sock-");
    symlinkSync(join(stateDir, "gone"), join(stateDir, "rex.sock"));
    const socketPath = join(tempDir("rex web "), "server.sock");
    rexSocketUrl(socketPath, stateDir);
    expect(lstatSync(join(stateDir, "rex.sock")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(stateDir, "rex.sock"))).toBe(socketPath);
  });

  test("a path without spaces is used as is", () => {
    expect(rexSocketUrl("/tmp/rex.sock", "/unused")("/api/data")).toBe("ws+unix:///tmp/rex.sock:/api/data");
  });
});

describe("static files", () => {
  test("directories serve index.html and paths stay inside the served directory", () => {
    expect(servedPath("/")).toBe("/index.html");
    expect(servedPath("/app.js")).toBe("/app.js");
    expect(servedPath("/a/%2e%2e/%2e%2e/etc/passwd")).toBe("/etc/passwd");
    expect(servedPath("/%E0%A4%A")).toBeNull();
  });

  test("content types follow the extension", () => {
    expect(contentTypeOf("/manifest.webmanifest")).toBe("application/manifest+json");
    expect(contentTypeOf("/app.js")).toBe("text/javascript; charset=utf-8");
    expect(contentTypeOf("/README")).toBe("application/octet-stream");
  });

  test("other sites may not frame the app", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rex-web-static-"));
    writeFileSync(join(dir, "index.html"), "<!doctype html>");
    const response = await serveDirectory(dir)(new Request("http://127.0.0.1/"));
    expect(response.headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
    expect(response.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  });

  test("allowed origins may frame the app, and X-Frame-Options is dropped for them", () => {
    expect(framingHeaders(["chrome-extension://abcdefghijklmnop"])).toEqual({ "content-security-policy": "frame-ancestors 'self' chrome-extension://abcdefghijklmnop" });
  });

  test("frame origins that could widen the policy are dropped", () => {
    expect(parseFrameOrigins(" chrome-extension://abc , http://localhost:5173,*,https://x.dev/path,'none',https://a b")).toEqual(["chrome-extension://abc", "http://localhost:5173"]);
    expect(parseFrameOrigins("")).toEqual([]);
  });
});

describe("upload names", () => {
  test("uploaded file names are safe to type unquoted", () => {
    expect(shellSafeFileName("Screenshot 2026-12-15 at 10.00.00.png")).toBe("Screenshot_2026-12-15_at_10.00.00.png");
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
