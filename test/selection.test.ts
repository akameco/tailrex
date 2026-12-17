import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { extractLink } from "../web/src/core/url";
import { VtTerminal, expandSelection, lineAt, linkAt, loadVtModule, orderSelection, selectionText, urlAt, wholeScreenSelection, wordAt } from "../web/src/vt";

const wasmPath = join(import.meta.dir, "../vt/zig-out/bin/rexvt.wasm");

async function term(cols: number, rows: number, text: string) {
  const mod = await loadVtModule(async () => (await Bun.file(wasmPath).arrayBuffer()) as ArrayBuffer);
  const vt = await VtTerminal.create(mod);
  vt.initBlank(cols, rows);
  vt.write(new TextEncoder().encode(text));
  return vt.render()!;
}

test.skipIf(!existsSync(wasmPath))("joins soft-wrapped rows and keeps hard newlines", async () => {
  // 10 columns: the URL wraps onto the next row; "next" is a new line.
  const f = await term(10, 4, "https://example.com/abc\r\nnext");
  const all = selectionText(f, { startCol: 0, startRow: 0, endCol: 9, endRow: 3 });
  expect(all).toBe("https://example.com/abc\nnext");
});

test.skipIf(!existsSync(wasmPath))("selects part of a line, wide characters once", async () => {
  const f = await term(20, 2, "abc 日本語 xyz");
  // 日本語 takes columns 4-9 (two cells each).
  expect(selectionText(f, orderSelection({ col: 9, row: 0 }, { col: 4, row: 0 }))).toBe("日本語");
});

test.skipIf(!existsSync(wasmPath))("wordAt follows a URL across soft wraps", async () => {
  const f = await term(10, 4, "go https://example.com/abc now");
  // Press on the second row, inside the URL.
  expect(selectionText(f, wordAt(f, 3, 1))).toBe("https://example.com/abc");
});

test.skipIf(!existsSync(wasmPath))("wordAt picks the run of non-blank cells", async () => {
  const f = await term(30, 2, "cd ~/dev/rex-web && ls");
  const w = wordAt(f, 6, 0);
  expect(selectionText(f, w)).toBe("~/dev/rex-web");
});

test.skipIf(!existsSync(wasmPath))("wordAt selects wide characters even when tapping the trailing cell", async () => {
  const f = await term(30, 2, "go 日本語 now");
  const selection = wordAt(f, 6, 0);
  expect(selection).toEqual({ startCol: 3, startRow: 0, endCol: 8, endRow: 0 });
  expect(selectionText(f, selection)).toBe("日本語");
});

test.skipIf(!existsSync(wasmPath))("urlAt detects wrapped URLs and trims surrounding wrappers", async () => {
  const f = await term(12, 4, "url=(https://example.com/abc)!");
  const hit = urlAt(f, 2, 1);
  expect(hit?.url).toBe("https://example.com/abc");
  expect(hit ? selectionText(f, hit.selection) : "").toBe("https://example.com/abc");
  expect(urlAt(f, 0, 0)).toBeNull();
});

test.skipIf(!existsSync(wasmPath))("lineAt selects a whole soft-wrapped logical line without adjacent lines", async () => {
  const f = await term(10, 4, "first line wraps\r\nsecond");
  const first = lineAt(f, 1);
  expect(selectionText(f, first)).toBe("first line wraps");
  const second = lineAt(f, 2);
  expect(selectionText(f, second)).toBe("second");
});

test.skipIf(!existsSync(wasmPath))("wholeScreenSelection omits trailing blank rows", async () => {
  const f = await term(20, 6, "top\r\nmiddle\r\n");
  const whole = wholeScreenSelection(f);
  expect(whole).toEqual({ startCol: 0, startRow: 0, endCol: 5, endRow: 1 });
  expect(whole ? selectionText(f, whole) : "").toBe("top\nmiddle");

  const empty = await term(10, 4, "");
  expect(wholeScreenSelection(empty)).toBeNull();
});

test.skipIf(!existsSync(wasmPath))("linkAt detects wrapped file paths with line numbers and prefers URLs", async () => {
  const f = await term(16, 4, "err web/src/core/url.ts:12\r\nhttps://x.test/a.png");
  const fileHit = linkAt(f, 2, 1);
  expect(fileHit?.link).toEqual({ kind: "file", path: "web/src/core/url.ts", line: 12, column: null });
  expect(fileHit ? selectionText(f, fileHit.selection) : "").toBe("web/src/core/url.ts:12");

  const urlHit = linkAt(f, 4, 2);
  expect(urlHit?.link).toEqual({ kind: "url", url: "https://x.test/a.png" });
});

test.skipIf(!existsSync(wasmPath))("linkAt joins TUI hard-wrapped underlined or indented paths across lines", async () => {
  const f = await term(
    36,
    5,
    "  \x1b[4mdev/github.com/akameco/rex-\x1b[24m\r\n  \x1b[4mweb/web/icon-512.\x1b[24m\r\n  \x1b[4mpng\x1b[24m\r\n/tmp/a.png\r\n/tmp/b.png",
  );
  for (const pos of [
    { col: 4, row: 0 },
    { col: 8, row: 1 },
    { col: 3, row: 2 },
  ]) {
    const hit = linkAt(f, pos.col, pos.row);
    expect(hit?.link).toEqual({ kind: "file", path: "dev/github.com/akameco/rex-web/web/icon-512.png", line: null, column: null });
    expect(hit ? extractLink(selectionText(f, hit.selection)) : null).toEqual({
      kind: "file",
      path: "dev/github.com/akameco/rex-web/web/icon-512.png",
      line: null,
      column: null,
    });
  }

  const standaloneTop = linkAt(f, 2, 3);
  const standaloneBottom = linkAt(f, 2, 4);
  expect(standaloneTop?.link).toEqual({ kind: "file", path: "/tmp/a.png", line: null, column: null });
  expect(standaloneBottom?.link).toEqual({ kind: "file", path: "/tmp/b.png", line: null, column: null });
});

test("expandSelection keeps the initial anchor range and extends in either direction", () => {
  const anchor = { startCol: 4, startRow: 1, endCol: 8, endRow: 1 };
  expect(expandSelection(anchor, { col: 6, row: 1 })).toEqual(anchor);
  expect(expandSelection(anchor, { col: 12, row: 1 })).toEqual({ startCol: 4, startRow: 1, endCol: 12, endRow: 1 });
  expect(expandSelection(anchor, { col: 2, row: 2 })).toEqual({ startCol: 4, startRow: 1, endCol: 2, endRow: 2 });
  expect(expandSelection(anchor, { col: 1, row: 1 })).toEqual({ startCol: 1, startRow: 1, endCol: 8, endRow: 1 });
  expect(expandSelection(anchor, { col: 9, row: 0 })).toEqual({ startCol: 9, startRow: 0, endCol: 8, endRow: 1 });

  const single = { startCol: 5, startRow: 1, endCol: 5, endRow: 1 };
  expect(expandSelection(single, { col: 5, row: 1 })).toEqual(single);
  expect(expandSelection(single, { col: 2, row: 1 })).toEqual({ startCol: 2, startRow: 1, endCol: 5, endRow: 1 });
  expect(expandSelection(single, { col: 9, row: 1 })).toEqual({ startCol: 5, startRow: 1, endCol: 9, endRow: 1 });
});
