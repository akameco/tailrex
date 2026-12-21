import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ReflowView } from "../web/src/reflow-view";
import { VtTerminal, frameToText, loadVtModule } from "../web/src/vt";

const wasmPath = join(import.meta.dir, "../vt/zig-out/bin/rexvt.wasm");
const enc = new TextEncoder();

async function vt() {
  const mod = await loadVtModule(
    async () => (await Bun.file(wasmPath).arrayBuffer()) as ArrayBuffer,
  );
  return VtTerminal.create(mod);
}

test.skipIf(!existsSync(wasmPath))(
  "formatVt reflows into a narrower terminal",
  async () => {
    const wide = await vt();
    wide.initBlank(40, 4);
    wide.write(
      enc.encode(
        "short\r\n\x1b[31mthis red line is longer than twelve\x1b[0m\r\n$ ",
      ),
    );

    const narrow = await vt();
    narrow.initBlank(12, 6);
    narrow.write(wide.formatVt());
    const text = frameToText(narrow.render()!);
    expect(text).toContain("this red lin\ne is longer\nthan twelve");
    expect(text.startsWith("short\n")).toBe(true);
  },
);

test.skipIf(!existsSync(wasmPath))(
  "the reflowed copy keeps scrollback to scroll through",
  async () => {
    const wide = await vt();
    wide.initBlank(40, 5);
    for (let i = 0; i < 50; i++)
      wide.write(enc.encode(`line ${i} ${"x".repeat(30)}\r\n`));

    const narrow = await vt();
    narrow.initBlank(12, 5);
    narrow.write(wide.formatVt());
    expect(narrow.scrollbackRows()).toBeGreaterThan(40);

    // Rebuilding on the same instance starts over.
    narrow.initBlank(12, 5);
    narrow.write(enc.encode("fresh"));
    expect(narrow.scrollbackRows()).toBe(0);
  },
);

test.skipIf(!existsSync(wasmPath))(
  "render buffer reallocation preserves cells and grapheme clusters",
  async () => {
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
  },
);

test.skipIf(!existsSync(wasmPath))(
  "dispose is idempotent and guards subsequent calls",
  async () => {
    const term = await vt();
    term.initBlank(10, 4);
    term.dispose();
    term.dispose();
    expect(term.render()).toBeNull();
    expect(term.scrollbackRows()).toBe(0);
    expect(term.formatVt()).toEqual(new Uint8Array(0));
    expect(term.isModeOn(1000)).toBe(false);
  },
);

test.skipIf(!existsSync(wasmPath))(
  "render double-buffer stays consistent across consecutive calls",
  async () => {
    const term = await vt();
    term.initBlank(20, 4);
    term.write(enc.encode("alpha\r\nbeta"));
    const frameA = term.render()!;
    const textA = frameToText(frameA);
    const frameB = term.render()!;
    const textB = frameToText(frameB);
    expect(textA).toBe(textB);
    expect(textA.startsWith("alpha\nbeta")).toBe(true);
    term.write(enc.encode("\r\ngamma"));
    expect(frameToText(term.render()!)).toContain("gamma");
    term.dispose();
  },
);

test.skipIf(!existsSync(wasmPath))(
  "ReflowView caches formatted output on scroll and cleans up on dispose",
  async () => {
    const mod = await loadVtModule(
      async () => (await Bun.file(wasmPath).arrayBuffer()) as ArrayBuffer,
    );
    const source = await VtTerminal.create(mod);
    source.initBlank(40, 5);
    for (let i = 0; i < 40; i++)
      source.write(enc.encode(`line ${i} ${"x".repeat(25)}\r\n`));

    let formatCalls = 0;
    const origFormat = source.formatVt.bind(source);
    source.formatVt = () => {
      formatCalls += 1;
      return origFormat();
    };

    const view = new ReflowView(mod);
    const frame1 = await view.build(source, { cols: 14, rows: 5 });
    expect(frame1).not.toBeNull();
    expect(formatCalls).toBe(1);

    view.scroll(-3);
    const frame2 = await view.build(source, { cols: 14, rows: 5 });
    expect(frame2).not.toBeNull();
    expect(formatCalls).toBe(1);
    expect(frameToText(frame2!)).not.toBe(frameToText(frame1!));

    view.dispose();
    expect(await view.build(source, { cols: 14, rows: 5 })).toBeNull();
    source.dispose();
  },
);

test.skipIf(!existsSync(wasmPath))(
  "render with maxTailRows appends scrolled-off rows without changing scroll position",
  async () => {
    const term = await vt();
    term.initBlank(20, 4);
    const lines = Array.from({ length: 12 }, (_, i) => `row-${i}`);
    term.write(enc.encode(lines.join("\r\n")));

    const atBottomFrame = term.render(3)!;
    expect(atBottomFrame.atBottom).toBe(true);
    expect(atBottomFrame.rows).toBe(4);
    expect(frameToText(atBottomFrame)).toBe("row-8\nrow-9\nrow-10\nrow-11");

    term.scroll(-1);
    const oneUpA = term.render(3)!;
    const oneUpB = term.render(3)!;
    expect(oneUpA.atBottom).toBe(false);
    expect(oneUpA.rows).toBe(5);
    expect(frameToText(oneUpA)).toBe("row-7\nrow-8\nrow-9\nrow-10\nrow-11");
    expect(frameToText(oneUpB)).toBe(frameToText(oneUpA));

    term.scroll(-4);
    const fiveUp = term.render(3)!;
    expect(fiveUp.atBottom).toBe(false);
    expect(fiveUp.rows).toBe(7);
    expect(frameToText(fiveUp)).toBe(
      "row-3\nrow-4\nrow-5\nrow-6\nrow-7\nrow-8\nrow-9",
    );

    term.scrollToBottom();
    const backAtBottom = term.render(3)!;
    expect(backAtBottom.atBottom).toBe(true);
    expect(backAtBottom.rows).toBe(4);
    expect(frameToText(backAtBottom)).toBe("row-8\nrow-9\nrow-10\nrow-11");
    term.dispose();
  },
);
