// Integration test against the local Rex server: open a terminal's data
// stream, restore it with libghostty-vt (wasm), and compare the screen
// with what Rex itself reports. Skips when no Rex server is running.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { rexSocketPath, rexSocketUrl } from "../server/rexsocket";
import { RexControl } from "../web/src/rex";
import { TermStream } from "../web/src/termstream";
import { frameToText, loadVtModule, VtTerminal } from "../web/src/vt";

const sock = rexSocketPath();
const wasmPath = join(import.meta.dir, "../vt/zig-out/bin/rexvt.wasm");
const enabled = existsSync(sock) && existsSync(wasmPath);
const url = enabled ? rexSocketUrl(sock, join(import.meta.dir, "../.rex-web")) : (p: string) => p;

let rex: RexControl;
let sessionId = "";
let blockId = "";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  if (!enabled) return;
  rex = new RexControl(url("/api/control"), { name: "rex-web-test", version: "0", platform: "other" });
  await rex.connect();
  const created = await rex.call("session.create", {
    label: "rex-web-test",
    initial_windows: [{ window_label: "t", layout: { block: { flavor: "com.superlogical.terminal.shell" } } }],
  });
  sessionId = created.session_id;
  const view = await rex.call("session.attach", { session_id: sessionId });
  blockId = view.view?.windows?.[0]?.focused_block_id ?? view.windows?.[0]?.focused_block_id;
  expect(blockId).toStartWith("block:");
  await sleep(800);
  await rex.call("block.method", {
    session_id: sessionId,
    block_id: blockId,
    method: "write",
    args: { data: "printf '\\033[1;31mRED\\033[0m 日本語 ok\\n'\n" },
  });
  await sleep(800);
});

afterAll(async () => {
  if (!enabled) return;
  if (sessionId) await rex.call("session.destroy", { session_id: sessionId }).catch(() => {});
  rex.close();
});

test.skipIf(!enabled)("restores a live terminal from its snapshot", async () => {
  const mod = await loadVtModule(async () => (await Bun.file(wasmPath).arrayBuffer()) as ArrayBuffer);
  const vt = await VtTerminal.create(mod);
  const { ticket } = await rex.call("data.connect", {
    session_id: sessionId,
    block_id: blockId,
    data_ref_id: "terminal",
    subprotocol: "rex.data.terminal.v1",
  });
  let ready = false;
  const ts = new TermStream(url("/api/data"), vt, {
    onReady: () => (ready = true),
    onChange: () => {},
    onMessage: () => {},
    onEnd: () => {},
  });
  ts.open(ticket);
  for (let i = 0; i < 50 && !ready; i++) await sleep(100);
  expect(ready).toBe(true);
  await sleep(300);

  const frame = vt.render()!;
  const text = frameToText(frame);
  expect(text).toContain("RED 日本語 ok");

  // Live output after the snapshot reaches the mirror too.
  await rex.call("block.method", {
    session_id: sessionId,
    block_id: blockId,
    method: "write",
    args: { data: "echo live-$((40+2))\n" },
  });
  await sleep(800);
  expect(frameToText(vt.render()!)).toContain("live-42");

  // Same screen as the server's own plain-text rendering.
  const fmt = await rex.call("block.method", {
    session_id: sessionId,
    block_id: blockId,
    method: "format",
    args: { format: "text" },
  });
  const serverText: string = fmt.content ?? "";
  expect(serverText).toContain("live-42");
  const lastServerLine = serverText.trimEnd().split("\n").filter(Boolean).at(-2);
  if (lastServerLine) expect(frameToText(vt.render()!)).toContain(lastServerLine.trim());
  ts.close();
  vt.dispose();
}, 15000);
