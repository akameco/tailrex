import { expect, test } from "bun:test";
import { charToKey, codeToKey } from "../web/src/input";
import { ApcFilter, type RexEvent, type RexMessage } from "../web/src/rex";
import { Store } from "../web/src/store";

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
    if (typeof e === "string" && typeof out.at(-1) === "string") out[out.length - 1] += e;
    else out.push(e);
  }
  return out;
}

test("ApcFilter splits Rex messages out in stream order", () => {
  const msg = '\x1b_rex1;42;{"type":"resize","cols":80,"rows":24}\x1b\\';
  expect(run("42", [`ab${msg}cd`])).toEqual(["ab", { type: "resize", cols: 80, rows: 24 }, "cd"]);
});

test("ApcFilter handles a message split at every byte", () => {
  const s = 'x\x1b_rex1;7;{"type":"child_exited","exit_code":0}\x1b\\y';
  expect(run("7", [...s])).toEqual(["x", { type: "child_exited", exit_code: 0 }, "y"]);
});

test("ApcFilter passes look-alikes with the wrong nonce to the terminal", () => {
  const fake = '\x1b_rex1;1;{"type":"resize","cols":1,"rows":1}\x1b\\';
  expect(run("2", [`a${fake}b`])).toEqual([`a${fake}b`]);
});

test("ApcFilter leaves other escape sequences alone", () => {
  expect(run("1", ["\x1b[31mred\x1b[0m\x1b_other\x1b\\"])).toEqual(["\x1b[31mred\x1b[0m\x1b_other\x1b\\"]);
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
      if (method === "session.view") return { revision: 1, session_id: "s1", label: "s1", windows: [] };
      return {};
    },
  };
  const store = new Store(fakeRex as never);
  store.status.set("b1", { status: "blocked" });
  store.titles.set("b1", "claude");
  for (const listener of listeners) {
    listener({ type: "session_event", payload: { session_id: "s1", event: { type: "block_closed", payload: { block_id: "b1" } } } });
  }
  expect(store.status.has("b1")).toBe(false);
  expect(store.titles.has("b1")).toBe(false);
});
