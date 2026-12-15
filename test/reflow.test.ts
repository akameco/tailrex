import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { VtTerminal, frameToText, loadVtModule } from "../web/src/vt";

const wasmPath = join(import.meta.dir, "../vt/zig-out/bin/rexvt.wasm");
const enc = new TextEncoder();

async function vt() {
  const mod = await loadVtModule(async () => (await Bun.file(wasmPath).arrayBuffer()) as ArrayBuffer);
  return VtTerminal.create(mod);
}

test.skipIf(!existsSync(wasmPath))("formatVt reflows into a narrower terminal", async () => {
  const wide = await vt();
  wide.initBlank(40, 4);
  wide.write(enc.encode("short\r\n\x1b[31mthis red line is longer than twelve\x1b[0m\r\n$ "));

  const narrow = await vt();
  narrow.initBlank(12, 6);
  narrow.write(wide.formatVt());
  const text = frameToText(narrow.render()!);
  expect(text).toContain("this red lin\ne is longer\nthan twelve");
  expect(text.startsWith("short\n")).toBe(true);
});

test.skipIf(!existsSync(wasmPath))("the reflowed copy keeps scrollback to scroll through", async () => {
  const wide = await vt();
  wide.initBlank(40, 5);
  for (let i = 0; i < 50; i++) wide.write(enc.encode(`line ${i} ${"x".repeat(30)}\r\n`));

  const narrow = await vt();
  narrow.initBlank(12, 5);
  narrow.write(wide.formatVt());
  expect(narrow.scrollbackRows()).toBeGreaterThan(40);

  // Rebuilding on the same instance starts over.
  narrow.initBlank(12, 5);
  narrow.write(enc.encode("fresh"));
  expect(narrow.scrollbackRows()).toBe(0);
});

test.skipIf(!existsSync(wasmPath))("render buffer reallocation preserves cells and grapheme clusters", async () => {
  const term = await vt();
  term.initBlank(80, 30);
  const family = "👨\u200d👩\u200d👧\u200d👦";
  term.write(enc.encode(`HEAD ${family.repeat(200)} TAIL`));
  const frame = term.render()!;
  expect(frame.cols).toBe(80);
  expect(frame.rows).toBe(30);
  const text = frameToText(frame);
  expect(text).toContain("HEAD");
  expect(text).toContain(family);
  expect(text).toContain("TAIL");
});

test.skipIf(!existsSync(wasmPath))("dispose is idempotent and guards subsequent calls", async () => {
  const term = await vt();
  term.initBlank(10, 4);
  term.dispose();
  term.dispose();
  expect(term.render()).toBeNull();
  expect(term.scrollbackRows()).toBe(0);
  expect(term.formatVt()).toEqual(new Uint8Array(0));
  expect(term.isModeOn(1000)).toBe(false);
});
