import { describe, expect, test } from "bun:test";
import { boxGlyphRects, boxGlyphShape } from "../web/src/box-glyphs";
import { headline, DONE_STAYS_NEWS_MS } from "../web/src/core/headline";
import { InputQueue, type PendingInput } from "../web/src/core/input-queue";
import {
  MAX_WHEEL_STEPS,
  clickReport,
  dragReport,
  scrollAction,
  type TerminalModes,
} from "../web/src/core/mouse-report";
import { blockName, windowName } from "../web/src/core/names";
import {
  MAC_USE_MARGIN_MS,
  PRESENCE_ACTIVE_MS,
  PRESENCE_AWAY_MS,
  PRESENCE_ERROR_MS,
  PRESENCE_IDLE_MS,
  macUsedSincePhone,
  nextPresenceCheckMs,
} from "../web/src/core/presence";
import { isSharedText } from "../web/src/core/share";
import { pastedPaths, shellQuote } from "../web/src/core/shell";
import {
  bytesRead,
  readNewestText,
  type BlockMethod,
} from "../web/src/core/tail";
import {
  panWithin,
  pinchFrame,
  settledZoom,
  startPinch,
} from "../web/src/core/zoom";
import type { WindowView } from "../web/src/store";

describe("shellQuote", () => {
  test("leaves plain paths alone", () =>
    expect(shellQuote("/Users/me/Downloads/a-b_c.png")).toBe(
      "/Users/me/Downloads/a-b_c.png",
    ));
  test("quotes spaces and single quotes", () =>
    expect(shellQuote("it's a file.txt")).toBe(`'it'\\''s a file.txt'`));
  test("pastes paths separated by spaces with a trailing space", () =>
    expect(pastedPaths(["a", "b c"])).toBe(`a 'b c' `));
});

describe("readNewestText", () => {
  const encoded = new TextEncoder().encode("line1\n日本語の行\nlast line\n");

  function fakeBlock(partBytes: number): BlockMethod {
    return async (method, args) => {
      if (method === "format")
        return { id: "blob", total: encoded.length, content: "" };
      const offset = Number(args.offset);
      const part = encoded.subarray(offset, offset + partBytes);
      return {
        data: new TextDecoder().decode(part),
        eof: offset + part.length >= encoded.length,
      };
    };
  }

  test("counts bytes replaced with U+FFFD at a cut inside a character", () => {
    expect(bytesRead("��a", true)).toBe(3);
    expect(bytesRead("�", false)).toBe(3);
  });

  test("drops the partial first line when it starts inside the output", async () => {
    const limit = encoded.length - 4;
    const { text, cut } = await readNewestText(fakeBlock(1 << 20), limit);
    expect(cut).toBe(true);
    expect(text).toBe("日本語の行\nlast line\n");
  });

  test("returns the short result as is", async () => {
    const short: BlockMethod = async () => ({ content: "hello" });
    expect(await readNewestText(short)).toEqual({ text: "hello", cut: false });
  });
});

describe("mouse reports", () => {
  const cell = { col: 2, row: 4 };
  const modes = (on: Partial<TerminalModes>): TerminalModes => ({
    mouse: false,
    drags: false,
    sgr: false,
    alternateScreen: false,
    ...on,
  });
  test("SGR click is a press and a release", () => {
    expect(clickReport(modes({ mouse: true, sgr: true }), cell)).toBe(
      "\x1b[<0;3;5M\x1b[<0;3;5m",
    );
  });
  test("X10 click encodes coordinates as characters", () => {
    expect(clickReport(modes({ mouse: true }), cell)).toBe(
      "\x1b[M #%\x1b[M##%",
    );
  });
  test("no report without mouse mode or past X10's range", () => {
    expect(clickReport(modes({ sgr: true }), cell)).toBeNull();
    expect(
      clickReport(modes({ mouse: true }), { col: 300, row: 1 }),
    ).toBeNull();
  });
  test("wheel goes to the program, to arrows, or to the scrollback", () => {
    expect(
      scrollAction(
        modes({ mouse: true, sgr: true, alternateScreen: true }),
        -2,
        cell,
      ),
    ).toEqual({
      kind: "report",
      text: "\x1b[<64;3;5M".repeat(2),
    });
    expect(scrollAction(modes({ alternateScreen: true }), 50, cell)).toEqual({
      kind: "arrows",
      key: "arrow_down",
      count: MAX_WHEEL_STEPS,
    });
    expect(scrollAction(modes({}), -3, cell)).toEqual({
      kind: "scrollback",
      lines: -3,
    });
  });
  test("SGR drag is a press, motions with the button held, and a release", () => {
    const sgrDrags = modes({ mouse: true, drags: true, sgr: true });
    expect(dragReport(sgrDrags, "press", cell)).toBe("\x1b[<0;3;5M");
    expect(dragReport(sgrDrags, "move", { col: 7, row: 4 })).toBe(
      "\x1b[<32;8;5M",
    );
    expect(dragReport(sgrDrags, "release", { col: 7, row: 4 })).toBe(
      "\x1b[<0;8;5m",
    );
  });
  test("X10 drag releases with button 3", () => {
    const x10Drags = modes({ mouse: true, drags: true });
    expect(dragReport(x10Drags, "move", cell)).toBe("\x1b[M@#%");
    expect(dragReport(x10Drags, "release", cell)).toBe("\x1b[M##%");
  });
  test("no drag report when the program only reads clicks", () => {
    expect(
      dragReport(modes({ mouse: true, sgr: true }), "press", cell),
    ).toBeNull();
  });
});

describe("headline", () => {
  const now = Date.parse("2026-12-15T12:00:00Z");
  const recent = new Date(now - 60_000).toISOString();
  const stale = new Date(now - DONE_STAYS_NEWS_MS - 1).toISOString();

  test("blocked beats error beats done", () => {
    const panes = [
      { pane: "a", status: { status: "done", updatedAt: recent } },
      { pane: "b", status: { status: "blocked" } },
      { pane: "c", status: { status: "error" } },
    ];
    expect(headline(panes, now)?.pane).toBe("b");
  });
  test("done is old news after an hour or while something works", () => {
    expect(
      headline(
        [{ pane: "a", status: { status: "done", updatedAt: stale } }],
        now,
      ),
    ).toBeNull();
    expect(
      headline(
        [
          { pane: "a", status: { status: "done", updatedAt: recent } },
          { pane: "b", status: { status: "working" } },
        ],
        now,
      ),
    ).toBeNull();
  });
});

describe("names", () => {
  const window: WindowView = {
    window_id: "w",
    label: "Window 0123abcd",
    focused_block_id: "b2",
    layers: [
      {
        layer_id: "l",
        kind: "tiled",
        blocks: [{ block_id: "b1" }, { block_id: "b2" }],
      },
    ],
  };
  const titles = new Map([["b2", "vim"]]);
  test("a generated label gives way to the focused pane's title", () =>
    expect(windowName(window, "Tab 1", (id) => titles.get(id))).toBe("vim"));
  test("a chosen label wins", () =>
    expect(
      windowName({ ...window, label: "server" }, "Tab 1", () => "vim"),
    ).toBe("server"));
  test("blocks without a title fall back", () =>
    expect(blockName(() => undefined, "b1")).toBe("shell"));
});

describe("pinch zoom", () => {
  test("keeps the point under the fingers in place", () => {
    const pinch = startPinch(
      1,
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 100, y: 50 },
    );
    const frame = pinchFrame(pinch, 2, { x: 100, y: 50 });
    expect(frame).toEqual({
      zoom: 2,
      previewScale: 2,
      pan: { x: -100, y: -50 },
    });
  });
  test("clamps zoom and snaps back near 1", () => {
    const pinch = startPinch(4, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 });
    expect(pinchFrame(pinch, 3, { x: 0, y: 0 }).zoom).toBe(5);
    expect(settledZoom(1.04)).toBe(1);
    expect(settledZoom(1.5)).toBe(1.5);
  });
  test("pans within the box and hands back the vertical rest", () => {
    const box = { left: 0, top: 0, right: 100, bottom: 100 };
    const { pan, unusedY } = panWithin(
      box,
      { width: 200, height: 200 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: -500, y: 30 },
    );
    expect(pan).toEqual({ x: -100, y: 0 });
    expect(unusedY).toBe(30);
  });
});

describe("input queue", () => {
  test("joins text typed while a request is on its way, keeping order", async () => {
    const sent: PendingInput[] = [];
    const { promise: firstSent, resolve } = Promise.withResolvers<void>();
    const queue = new InputQueue<string>(
      async (input) => {
        sent.push(input);
        if (sent.length === 1) await firstSent;
      },
      () => "pane",
    );
    queue.push({ kind: "text", text: "a" });
    queue.push({ kind: "text", text: "b" });
    queue.push({ kind: "text", text: "c" });
    queue.push({
      kind: "key",
      key: { key: "enter", mods: "", text: "", unshifted_codepoint: 13 },
    });
    resolve();
    await Bun.sleep(0);
    expect(
      sent.map((input) => (input.kind === "key" ? "⏎" : input.text)),
    ).toEqual(["a", "bc", "⏎"]);
  });
  test("drops input when no pane is open", async () => {
    const sent: PendingInput[] = [];
    const queue = new InputQueue<string>(
      async (input) => void sent.push(input),
      () => null,
    );
    queue.push({ kind: "text", text: "x" });
    await Bun.sleep(0);
    expect(sent).toEqual([]);
  });
});

describe("misc", () => {
  test("the Mac counts as used only after the phone, with a margin", () => {
    const now = 100_000;
    expect(macUsedSincePhone(1, now - 5000, now)).toBe(true);
    expect(macUsedSincePhone(1, now - 1000 - MAC_USE_MARGIN_MS + 1, now)).toBe(
      false,
    );
  });
  test("presence check interval adapts to Mac idle time and failures", () => {
    expect(nextPresenceCheckMs(0)).toBe(PRESENCE_ACTIVE_MS);
    expect(nextPresenceCheckMs(119)).toBe(PRESENCE_ACTIVE_MS);
    expect(nextPresenceCheckMs(120)).toBe(PRESENCE_IDLE_MS);
    expect(nextPresenceCheckMs(599)).toBe(PRESENCE_IDLE_MS);
    expect(nextPresenceCheckMs(600)).toBe(PRESENCE_AWAY_MS);
    expect(nextPresenceCheckMs(null)).toBe(PRESENCE_ERROR_MS);
    expect(nextPresenceCheckMs(10, true)).toBe(PRESENCE_ERROR_MS);
  });
  test("shared text is told apart from shared files", () => {
    expect(isSharedText("https://h/app/shared/text")).toBe(true);
    expect(isSharedText("https://h/app/shared/0")).toBe(false);
  });
  test("box glyphs are drawn as rectangles", () => {
    const box = { x: 0, y: 0, w: 8, h: 16 };
    expect(boxGlyphRects("─", box)).toHaveLength(2);
    expect(boxGlyphRects("━", box)).toHaveLength(2);
    expect(boxGlyphRects("╋", box)).toHaveLength(4);
    expect(boxGlyphRects("═", box)).toHaveLength(4);
    expect(boxGlyphRects("╬", box)).toHaveLength(8);
    expect(boxGlyphRects("▁", box)).toEqual([[0, 14, 8, 2]]);
    expect(boxGlyphRects("▏", box)).toEqual([[0, 0, 1, 16]]);
    expect(boxGlyphShape("░", box)).toEqual({
      rects: [[0, 0, 8, 16]],
      alpha: 0.25,
    });
    expect(boxGlyphShape("▒", box)).toEqual({
      rects: [[0, 0, 8, 16]],
      alpha: 0.5,
    });
    expect(boxGlyphShape("▓", box)).toEqual({
      rects: [[0, 0, 8, 16]],
      alpha: 0.75,
    });
    expect(boxGlyphRects("█", box)).toEqual([[0, 0, 8, 16]]);
    expect(boxGlyphRects("a", box)).toBeNull();
  });
});
