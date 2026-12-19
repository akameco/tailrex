import { expect, test } from "bun:test";
import { charToKey, codeToKey } from "../web/src/input";
import {
  ApcFilter,
  RexControl,
  type RexEvent,
  type RexMessage,
} from "../web/src/rex";
import { Store, orderedBlocks, type WindowView } from "../web/src/store";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

function run(nonce: string, chunks: string[]) {
  const events: (string | RexMessage)[] = [];
  const f = new ApcFilter(
    nonce,
    (b) => events.push(dec(b)),
    (m) => events.push(m),
  );
  for (const c of chunks) f.push(enc(c));
  return mergeAdjacentText(events);
}

function mergeAdjacentText(events: (string | RexMessage)[]) {
  const out: (string | RexMessage)[] = [];
  for (const e of events) {
    if (typeof e === "string" && typeof out.at(-1) === "string")
      out[out.length - 1] += e;
    else out.push(e);
  }
  return out;
}

test("ApcFilter splits Rex messages out in stream order", () => {
  const msg = '\x1b_rex1;42;{"type":"resize","cols":80,"rows":24}\x1b\\';
  expect(run("42", [`ab${msg}cd`])).toEqual([
    "ab",
    { type: "resize", cols: 80, rows: 24 },
    "cd",
  ]);
});

test("ApcFilter handles a message split at every byte", () => {
  const s = 'x\x1b_rex1;7;{"type":"child_exited","exit_code":0}\x1b\\y';
  expect(run("7", [...s])).toEqual([
    "x",
    { type: "child_exited", exit_code: 0 },
    "y",
  ]);
});

test("ApcFilter passes look-alikes with the wrong nonce to the terminal", () => {
  const fake = '\x1b_rex1;1;{"type":"resize","cols":1,"rows":1}\x1b\\';
  expect(run("2", [`a${fake}b`])).toEqual([`a${fake}b`]);
});

test("ApcFilter leaves other escape sequences alone", () => {
  expect(run("1", ["\x1b[31mred\x1b[0m\x1b_other\x1b\\"])).toEqual([
    "\x1b[31mred\x1b[0m\x1b_other\x1b\\",
  ]);
});

test("codeToKey maps KeyboardEvent.code to Rex key names", () => {
  expect(codeToKey("KeyA")).toBe("key_a");
  expect(codeToKey("Digit1")).toBe("digit_1");
  expect(codeToKey("ArrowUp")).toBe("arrow_up");
  expect(codeToKey("F12")).toBe("f12");
  expect(codeToKey("BracketLeft")).toBe("bracket_left");
  expect(codeToKey("NumpadEnter")).toBe("numpad_enter");
  expect(codeToKey("")).toBe("unidentified");
});

test("charToKey finds the US-layout key for a character", () => {
  expect(charToKey("c")).toBe("key_c");
  expect(charToKey("C")).toBe("key_c");
  expect(charToKey("[")).toBe("bracket_left");
  expect(charToKey("あ")).toBeNull();
});

test("ApcFilter flushes oversized unterminated APC sequences as plain output", () => {
  const huge = `\x1b_rex1;1;${"a".repeat(262_144)}tail`;
  const events = run("1", [huge]);
  expect(events).toEqual([huge]);
});

test("Store removes status and title when a block closes", async () => {
  const listeners = new Set<(event: RexEvent) => void>();
  const fakeRex = {
    onEvent(listener: (event: RexEvent) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async call(method: string) {
      if (method === "session.view")
        return { revision: 1, session_id: "s1", label: "s1", windows: [] };
      return {};
    },
  };
  const store = new Store(fakeRex as never);
  store.status.set("b1", { status: "blocked" });
  store.titles.set("b1", "claude");
  store.ports.set("b1", {
    status: "ok",
    ports: [{ port: 5173, address: "127.0.0.1", protocol: "tcp" }],
    processes: [],
  });
  for (const listener of listeners) {
    listener({
      type: "session_event",
      payload: {
        session_id: "s1",
        event: { type: "block_closed", payload: { block_id: "b1" } },
      },
    });
  }
  expect(store.status.has("b1")).toBe(false);
  expect(store.titles.has("b1")).toBe(false);
  expect(store.ports.has("b1")).toBe(false);
});

test("Store loads initial ports, updates on ports_changed, and refreshes ports on demand", async () => {
  const listeners = new Set<(event: RexEvent) => void>();
  let portCalls = 0;
  const fakeRex = {
    onEvent(listener: (event: RexEvent) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async call(method: string, params?: { method?: string }) {
      if (method === "session.attach_all")
        return { sessions: [{ session_id: "s1", label: "work" }] };
      if (method === "session.view") {
        return {
          revision: 1,
          session_id: "s1",
          label: "work",
          windows: [
            {
              window_id: "w1",
              layers: [
                { layer_id: "l1", kind: "tile", blocks: [{ block_id: "b1" }] },
              ],
            },
          ],
        };
      }
      if (method === "block.method") {
        if (params?.method === "program_status") return { records: [] };
        if (params?.method === "process")
          return { foreground: null, child: null, ancestors: null };
        if (params?.method === "title") return { title: "dev" };
        if (params?.method === "ports") {
          portCalls += 1;
          return {
            status: "ok",
            ports: [
              {
                port: portCalls === 1 ? 5173 : 3000,
                address: "127.0.0.1",
                protocol: "tcp",
                pid: 42,
              },
            ],
            processes: [{ pid: 42, name: "node" }],
          };
        }
      }
      return {};
    },
  };

  const store = new Store(fakeRex as never);
  await store.load();
  await Bun.sleep(120);

  expect(store.ports.get("b1")?.ports.map((p) => p.port)).toEqual([5173]);

  for (const listener of listeners) {
    listener({
      type: "session_event",
      payload: {
        session_id: "s1",
        event: {
          type: "block_event",
          payload: {
            name: "ports_changed",
            block_id: "b1",
            payload: {
              status: "ok",
              ports: [{ port: 4173, address: "::1", protocol: "tcp", pid: 43 }],
              processes: [{ pid: 43, name: "vite" }],
            },
          },
        },
      },
    });
  }
  expect(store.ports.get("b1")?.ports.map((p) => p.port)).toEqual([4173]);

  await store.refreshPortsForSession("s1");
  expect(store.ports.get("b1")?.ports.map((p) => p.port)).toEqual([3000]);
  store.dispose();
});

test("ApcFilter zero-copy plain pass-through and large chunked oversized APC flush", () => {
  const outputs: Uint8Array[] = [];
  const messages: RexMessage[] = [];
  const filter = new ApcFilter(
    "42",
    (bytes) => outputs.push(bytes),
    (msg) => messages.push(msg),
  );

  const plain = enc("plain output without escape");
  filter.push(plain);
  expect(outputs).toHaveLength(1);
  expect(outputs[0]).toBe(plain);

  // Over 256 KiB of unterminated APC split across many chunks should flush safely without RangeError
  outputs.length = 0;
  filter.push(enc("\x1b_rex1;42;"));
  const chunk = enc("a".repeat(8192));
  for (let i = 0; i < 34; i++) filter.push(chunk);
  const flushedLen = outputs.reduce((sum, b) => sum + b.length, 0);
  expect(flushedLen).toBeGreaterThan(256 * 1024);
  expect(messages).toHaveLength(0);
});

test("RexControl.close rejects in-flight requests", async () => {
  type FakeSocket = {
    readyState: number;
    send(data: string): void;
    close(): void;
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
  };
  let fakeWs: FakeSocket | null = null;
  const control = new RexControl(
    "ws://localhost/api/control",
    { name: "test", version: "0", platform: "web" },
    () => {
      fakeWs = {
        readyState: 1,
        send(data: string) {
          const parsed = JSON.parse(data);
          if (parsed.type === "hello") {
            fakeWs?.onmessage?.({
              data: JSON.stringify({
                type: "welcome",
                client: { id: "c1", resumed: false },
              }),
            });
          }
        },
        close() {},
      };
      queueMicrotask(() => fakeWs?.onopen?.());
      return fakeWs as unknown as WebSocket;
    },
  );
  await control.connect();
  const pending = control.call("session.list");
  control.close();
  await expect(pending).rejects.toThrow("connection closed");
});

test("orderedBlocks memoizes layout array per WindowView object", () => {
  const win: WindowView = {
    window_id: "w1",
    layers: [
      {
        layer_id: "l1",
        kind: "tile",
        blocks: [{ block_id: "b1" }, { block_id: "b2" }],
      },
    ],
  };
  const first = orderedBlocks(win);
  const second = orderedBlocks(win);
  expect(first).toBe(second);
  expect(first.map((b) => b.block_id)).toEqual(["b1", "b2"]);
});
