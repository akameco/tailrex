import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startNotifier, type Notifier } from "../server/notify";
import { rexSocketPath, rexSocketUrl } from "../server/rexsocket";
import {
  RexControl,
  type AttachedSession,
  type BlockMethodResult,
  type SessionCreated,
} from "../web/src/rex";

const sock = rexSocketPath();
const rexIsRunning = existsSync(sock);
const sockLinkDir = rexIsRunning
  ? mkdtempSync(join(tmpdir(), "tailrex-notify-sock-"))
  : "";
const url = rexIsRunning ? rexSocketUrl(sock, sockLinkDir) : (p: string) => p;
const sleep = (ms: number) => Bun.sleep(ms);

const NOTIFIER_BASELINE_MS = 5_500;
const UNREACHABLE_PUSH_SERVICE = {
  endpoint: "https://127.0.0.1:9/push",
  keys: {
    p256dh:
      "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
    auth: "tBHItJI5svbpez7KI4CCXg",
  },
};
const CTRL_C = "\x03";

let rex: RexControl;
let notifier: Notifier;
let sessionId = "";
let blockId = "";
type SentPush = {
  blockId?: string;
  token?: string;
  title?: string;
  body?: string;
  actions?: { action: string }[];
};
const sent: SentPush[] = [];

async function write(data: string) {
  await rex.call("block.method", {
    session_id: sessionId,
    block_id: blockId,
    method: "write",
    args: { data },
  });
}

async function screen(): Promise<string> {
  const res = await rex.call<BlockMethodResult>("block.method", {
    session_id: sessionId,
    block_id: blockId,
    method: "format",
    args: { format: "text" },
  });
  return String(res.content ?? "");
}

const reportStatusCommand = (fields: string) =>
  `printf '\\e]7501;${fields}\\e\\\\'`;
const encodeStatusText = (text: string) => Buffer.from(text).toString("base64");
const echoKeystrokesCommand = "stty -icanon; command cat -v";

async function until<T>(
  fn: () => T | undefined | Promise<T | undefined>,
  ms = 8000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timed out");
    await sleep(100);
  }
}

const promptPush = () =>
  until(() =>
    sent.find(
      (p): p is SentPush & { token: string } =>
        p.blockId === blockId && Boolean(p.token),
    ),
  );

beforeAll(async () => {
  if (!rexIsRunning) return;
  process.env.TAILREX_PUSH_MAC_IDLE_SECS = "0";
  rex = new RexControl(url("/api/control"), {
    name: "tailrex-test",
    version: "0",
    platform: "other",
  });
  await rex.connect();
  const created = await rex.call<SessionCreated>("session.create", {
    label: "tailrex-notify-test",
    initial_windows: [
      {
        window_label: "t",
        layout: { block: { flavor: "com.superlogical.terminal.shell" } },
      },
    ],
  });
  sessionId = created.session_id;
  const view = await rex.call<AttachedSession>("session.attach", {
    session_id: sessionId,
  });
  blockId =
    view.view?.windows?.[0]?.focused_block_id ??
    view.windows?.[0]?.focused_block_id ??
    "";
  await sleep(800);
  await write(`clear; ${echoKeystrokesCommand}\n`);

  const stateDir = mkdtempSync(join(tmpdir(), "tailrex-notify-"));
  notifier = await startNotifier({
    stateDir,
    controlUrl: url("/api/control"),
    onPayload: (payload) => sent.push(payload as SentPush),
  });
  await notifier.subscribe(UNREACHABLE_PUSH_SERVICE);
  await sleep(NOTIFIER_BASELINE_MS);
}, 20000);

afterAll(async () => {
  if (sockLinkDir) rmSync(sockLinkDir, { recursive: true, force: true });
  if (!rexIsRunning) return;
  if (sessionId)
    await rex
      .call("session.destroy", { session_id: sessionId })
      .catch(() => {});
  rex.close();
});

test.skipIf(!rexIsRunning)(
  "a permission prompt can be answered from the notification",
  async () => {
    await write(CTRL_C);
    await write(`${reportStatusCommand("state=working:app=claude-code")}\n`);
    await sleep(1200);
    await write(
      `${reportStatusCommand(`state=blocked:kind=permission:app=claude-code:msg=${encodeStatusText("Run ls?")}`)}; ${echoKeystrokesCommand}\n`,
    );

    const push = await promptPush();
    expect(push.actions?.map((a) => a.action)).toEqual(["allow", "deny"]);
    expect(push.title).toContain("許可待ち");
    expect(push.body).toContain("Run ls?");

    expect(await notifier.answerPrompt(push.token, "allow")).toEqual({
      ok: true,
    });
    await until(async () =>
      (await screen()).includes("1") ? true : undefined,
    );
    expect(await screen()).toMatch(/cat -v\n1/);

    expect(await notifier.answerPrompt(push.token, "allow")).toEqual({
      ok: false,
      reason: "unknown",
    });
  },
  30000,
);

test.skipIf(!rexIsRunning)(
  "an answer is not sent once the prompt is gone",
  async () => {
    sent.length = 0;
    await write(CTRL_C);
    await write(`${reportStatusCommand("state=working:app=claude-code")}\n`);
    await sleep(1200);
    await write(
      `${reportStatusCommand(`state=blocked:kind=permission:app=claude-code:msg=${encodeStatusText("Edit file?")}`)}\n`,
    );
    const push = await promptPush();
    expect(push.body).toContain("Edit file?");
    await write(`${reportStatusCommand("state=working:app=claude-code")}\n`);
    await sleep(800);
    expect(await notifier.answerPrompt(push.token, "allow")).toEqual({
      ok: false,
      reason: "changed",
    });
  },
  30000,
);

test.skipIf(!rexIsRunning)(
  "a done notification without msg includes window label and terminal snippet",
  async () => {
    sent.length = 0;
    await write(CTRL_C);
    await write("export PS1=''\n");
    await write(`${reportStatusCommand("state=working:app=claude-code")}\n`);
    await sleep(1200);
    await write(
      `clear; printf 'デプロイが完了しました\\n'; ${reportStatusCommand("state=done:app=claude-code")}\n`,
    );

    const push = await until(() =>
      sent.find(
        (p) => p.blockId === blockId && String(p.title).includes("完了"),
      ),
    );
    expect(push.title).toBe("tailrex-notify-test / t: 完了");
    expect(push.body).toContain("Claude Code");
    expect(push.body).toContain("デプロイが完了しました");
  },
  30000,
);
