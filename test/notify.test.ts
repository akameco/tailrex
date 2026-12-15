// Integration test against the local Rex server: a program reports a
// Claude Code permission prompt (OSC 7501), the notifier sends a push with
// answer buttons, and answering types "1" into the terminal. Skips when no
// Rex server is running.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startNotifier, type Notifier } from "../server/notify";
import { rexSocketPath, rexSocketUrl } from "../server/rexsocket";
import { RexControl } from "../web/src/rex";

const sock = rexSocketPath();
const enabled = existsSync(sock);
const url = enabled ? rexSocketUrl(sock, join(import.meta.dir, "../.rex-web")) : (p: string) => p;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let rex: RexControl;
let notifier: Notifier;
let sessionId = "";
let blockId = "";
const sent: any[] = [];

async function write(data: string) {
  await rex.call("block.method", { session_id: sessionId, block_id: blockId, method: "write", args: { data } });
}

async function screen(): Promise<string> {
  const res = await rex.call("block.method", { session_id: sessionId, block_id: blockId, method: "format", args: { format: "text" } });
  return String(res.content ?? "");
}

async function until<T>(fn: () => T | undefined, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timed out");
    await sleep(100);
  }
}

beforeAll(async () => {
  if (!enabled) return;
  process.env.REX_WEB_PUSH_MAC_IDLE_SECS = "0";
  rex = new RexControl(url("/api/control"), { name: "rex-web-test", version: "0", platform: "other" });
  await rex.connect();
  const created = await rex.call("session.create", {
    label: "rex-web-notify-test",
    initial_windows: [{ window_label: "t", layout: { block: { flavor: "com.superlogical.terminal.shell" } } }],
  });
  sessionId = created.session_id;
  const view = await rex.call("session.attach", { session_id: sessionId });
  blockId = view.view?.windows?.[0]?.focused_block_id ?? view.windows?.[0]?.focused_block_id;
  await sleep(800);
  // Echo what is typed, so the answer shows up on screen.
  await write("clear; stty -icanon; command cat -v\n");

  const dir = mkdtempSync(join(tmpdir(), "rex-web-notify-"));
  notifier = await startNotifier({ stateDir: dir, controlUrl: url("/api/control"), onSend: (p) => sent.push(p) });
  // Nowhere to deliver; the payload is all the test needs.
  await notifier.subscribe({ endpoint: "https://127.0.0.1:9/push", keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" } });
  await sleep(5500); // the notifier's warm-up
}, 20000);

afterAll(async () => {
  if (!enabled) return;
  if (sessionId) await rex.call("session.destroy", { session_id: sessionId }).catch(() => {});
  rex.close();
});

test.skipIf(!enabled)("a permission prompt can be answered from the notification", async () => {
  // The status comes from the program's output, so print it from the shell.
  await rex.call("block.method", { session_id: sessionId, block_id: blockId, method: "write", args: { data: "\x03" } });
  await write("printf '\\e]7501;state=working:app=claude-code\\e\\\\'\n");
  await sleep(1200);
  await write("printf '\\e]7501;state=blocked:kind=permission:app=claude-code:msg=Run ls?\\e\\\\'; command cat -v\n");

  const push = await until(() => sent.find((p) => p.blockId === blockId && p.token));
  expect(push.actions.map((a: any) => a.action)).toEqual(["allow", "deny"]);
  expect(push.title).toContain("許可待ち");

  expect(await notifier.act(push.token, "allow")).toEqual({ ok: true });
  await until(async () => ((await screen()).includes("1") ? true : undefined) as any);
  expect(await screen()).toMatch(/cat -v\n1/);

  // A token answers once.
  expect(await notifier.act(push.token, "allow")).toEqual({ ok: false, reason: "unknown" });
}, 30000);

test.skipIf(!enabled)("an answer is not sent once the prompt is gone", async () => {
  sent.length = 0;
  await write("\x03");
  await write("printf '\\e]7501;state=working:app=claude-code\\e\\\\'\n");
  await sleep(1200);
  await write("printf '\\e]7501;state=blocked:kind=permission:app=claude-code:msg=Edit file?\\e\\\\'\n");
  const push = await until(() => sent.find((p) => p.blockId === blockId && p.token));
  // The program moves on before the button is pressed.
  await write("printf '\\e]7501;state=working:app=claude-code\\e\\\\'\n");
  await sleep(800);
  expect(await notifier.act(push.token, "allow")).toEqual({ ok: false, reason: "changed" });
}, 30000);

