import { expect, test } from "bun:test";
import { charToKey, codeToKey } from "../web/src/input";
import { ApcFilter, type RexMessage } from "../web/src/rex";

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
  // Join adjacent output so chunking doesn't change the expectation.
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

import { trigger } from "../server/notify";

test("notify when a program starts waiting for the user", () => {
  const st = (status: string) => ({ status });
  expect(trigger(st("working"), st("blocked"))).toBe("blocked");
  expect(trigger(undefined, st("blocked"))).toBe("blocked");
  expect(trigger(st("blocked"), st("blocked"))).toBeNull();
  expect(trigger(st("working"), st("done"))).toBe("done");
  expect(trigger(undefined, st("done"))).toBeNull();
  expect(trigger(st("done"), st("working"))).toBeNull();
});

import { answersFor } from "../server/notify";

test("only Claude Code permission prompts get answer buttons", () => {
  expect(answersFor({ status: "blocked", kind: "permission", app: "claude-code" }).map((a) => [a.action, a.keys])).toEqual([
    ["allow", "1"],
    ["deny", "\x1b"],
  ]);
  expect(answersFor({ status: "blocked", kind: "question", app: "claude-code" })).toEqual([]);
  expect(answersFor({ status: "blocked", kind: "permission", app: "cargo" })).toEqual([]);
  expect(answersFor({ status: "done", app: "claude-code" })).toEqual([]);
});

import { freePath, safeName } from "../server/upload";

test("uploaded file names are safe to type unquoted", () => {
  expect(safeName("Screenshot 2026-12-15 at 10.00.00.png")).toBe("Screenshot_2026-12-15_at_10.00.00.png");
  expect(safeName("../../etc/passwd")).toBe("passwd");
  expect(safeName("スクショ (1).JPG")).toBe("スクショ_1.JPG");
  expect(safeName("$(rm -rf ~);.sh")).toBe("rm_-rf.sh");
  expect(safeName("")).toBe("file");
  expect(safeName(".bashrc")).toBe("bashrc");
});

test("freePath doesn't overwrite", () => {
  const dir = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "rw-"));
  const a = freePath(dir, "a.png");
  require("node:fs").writeFileSync(a, "x");
  expect(freePath(dir, "a.png")).toBe(`${dir}/a-2.png`);
});
