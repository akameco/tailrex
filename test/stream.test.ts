import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rexSocketPath, rexSocketUrl } from "../server/rexsocket";
import {
  RexControl,
  type AttachedSession,
  type BlocksCreated,
  type DataTicket,
  type SessionCreated,
} from "../web/src/rex";
import { TermStream } from "../web/src/termstream";
import { frameToText, loadVtModule, VtTerminal } from "../web/src/vt";

const sock = rexSocketPath();
const wasmPath = join(import.meta.dir, "../vt/zig-out/bin/rexvt.wasm");
const enabled = existsSync(sock) && existsSync(wasmPath);
const sockLinkDir = enabled
  ? mkdtempSync(join(tmpdir(), "tailrex-stream-sock-"))
  : "";
const url = enabled ? rexSocketUrl(sock, sockLinkDir) : (p: string) => p;

let rex: RexControl;
let sessionId = "";
let blockId = "";

const sleep = (ms: number) => Bun.sleep(ms);

const writeToShell = (data: string) =>
  rex.call("block.method", {
    session_id: sessionId,
    block_id: blockId,
    method: "write",
    args: { data },
  });

async function rexScreenText(): Promise<string> {
  const res = await rex.call<{ content?: string }>("block.method", {
    session_id: sessionId,
    block_id: blockId,
    method: "format",
    args: { format: "text" },
  });
  return res.content ?? "";
}

beforeAll(async () => {
  if (!enabled) return;
  rex = new RexControl(url("/api/control"), {
    name: "tailrex-test",
    version: "0",
    platform: "other",
  });
  await rex.connect();
  const created = await rex.call<SessionCreated>("session.create", {
    label: "tailrex-test",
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
  expect(blockId).toStartWith("block:");
  await sleep(800);
  await writeToShell("printf '\\033[1;31mRED\\033[0m 日本語 ok\\n'\n");
  await sleep(800);
});

afterAll(async () => {
  if (sockLinkDir) rmSync(sockLinkDir, { recursive: true, force: true });
  if (!enabled) return;
  if (sessionId)
    await rex
      .call("session.destroy", { session_id: sessionId })
      .catch(() => {});
  rex.close();
});

test.skipIf(!enabled)(
  "restores a live terminal from its snapshot",
  async () => {
    const mod = await loadVtModule(
      async () => (await Bun.file(wasmPath).arrayBuffer()) as ArrayBuffer,
    );
    const vt = await VtTerminal.create(mod);
    const { ticket } = await rex.call<DataTicket>("data.connect", {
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

    await writeToShell("echo live-$((40+2))\n");
    await sleep(800);
    const outputAfterSnapshot = frameToText(vt.render()!);
    expect(outputAfterSnapshot).toContain("live-42");

    const rexScreen = await rexScreenText();
    expect(rexScreen).toContain("live-42");
    const lastRexLine = rexScreen.trimEnd().split("\n").filter(Boolean).at(-2);
    if (lastRexLine)
      expect(frameToText(vt.render()!)).toContain(lastRexLine.trim());
    ts.close();
    vt.dispose();
  },
  15000,
);

test.skipIf(!enabled)(
  "set_theme updates a new block's default colors and emits a theme APC",
  async () => {
    const mod = await loadVtModule(
      async () => (await Bun.file(wasmPath).arrayBuffer()) as ArrayBuffer,
    );
    const created = await rex.call<BlocksCreated>("session.new_window", {
      session_id: sessionId,
      layout: { block: { flavor: "com.superlogical.terminal.shell" } },
    });
    const newBlockId: string = created.block_ids?.[0] ?? created.block_id;
    expect(newBlockId).toStartWith("block:");

    const vt = await VtTerminal.create(mod);
    const { ticket } = await rex.call<DataTicket>("data.connect", {
      session_id: sessionId,
      block_id: newBlockId,
      data_ref_id: "terminal",
      subprotocol: "rex.data.terminal.v1",
    });

    let ready = false;
    const messages: unknown[] = [];
    const ts = new TermStream(url("/api/data"), vt, {
      onReady: () => (ready = true),
      onChange: () => {},
      onMessage: (message) => messages.push(message),
      onEnd: () => {},
    });
    ts.open(ticket);
    for (let i = 0; i < 50 && !ready; i++) await sleep(100);
    expect(ready).toBe(true);
    await sleep(150);

    if (rex.negotiatedApiRevision <= 31) {
      expect(vt.hasDefaultColors()).toBe(false);
    } else {
      expect(vt.render()?.bg).not.toBe(0x1a1b26);
    }

    await rex.call("block.method", {
      session_id: sessionId,
      block_id: newBlockId,
      method: "set_theme",
      args: {
        background: "#1a1b26",
        foreground: "#c0caf5",
        cursor: "#7aa2f7",
        palette: ["1=#f7768e"],
        scheme: "dark",
      },
    });

    for (
      let i = 0;
      i < 30 &&
      (!messages.some((m) => (m as { type?: string }).type === "theme") ||
        vt.render()?.bg !== 0x1a1b26);
      i++
    )
      await sleep(50);
    expect(vt.hasDefaultColors()).toBe(true);
    const frame = vt.render()!;
    expect(frame.bg).toBe(0x1a1b26);
    expect(frame.fg).toBe(0xc0caf5);
    expect(
      messages.some((m) => (m as { type?: string }).type === "theme"),
    ).toBe(true);

    ts.close();
    vt.dispose();
    await rex
      .call("block.close", { session_id: sessionId, block_id: newBlockId })
      .catch(() => {});
  },
  15000,
);
