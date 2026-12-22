import { describe, expect, test } from "bun:test";
import {
  extractCompositionFromInput,
  graphemeCellSpan,
  layoutCompositionCells,
  resolveCompositionAnchor,
  splitGraphemes,
} from "../web/src/core/composition";
import {
  InputController,
  type InputSink,
  type KeySpec,
} from "../web/src/input";
import {
  ATTR,
  CELL_WORDS,
  CellWord,
  HAS_COLOR,
  HEADER_WORDS,
  TEXT_POOL,
  WIDE,
  type Frame,
} from "../web/src/vt";

const DEFAULT_BG = 0x16171d;
const DEFAULT_FG = 0xe6e8ef;
const MUTED_FG = 0x888888;
const BAND_BG = 0x353640;

type CellSpec = {
  text?: string;
  fg?: number;
  bg?: number;
  attrs?: number;
};

function makeFrame(
  cols: number,
  rows: number,
  opts: {
    cursor?: Partial<Frame["cursor"]>;
    bg?: number;
    fg?: number;
  } = {},
) {
  const words = new Uint32Array(HEADER_WORDS + cols * rows * CELL_WORDS);
  const frame: Frame = {
    cols,
    rows,
    words,
    cursor: {
      visible: false,
      blinking: false,
      x: 0,
      y: 0,
      style: 0,
      color: null,
      ...opts.cursor,
    },
    bg: opts.bg ?? DEFAULT_BG,
    fg: opts.fg ?? DEFAULT_FG,
    atBottom: true,
  };

  function setCell(col: number, row: number, spec: CellSpec) {
    if (col < 0 || col >= cols || row < 0 || row >= rows) return;
    const base = HEADER_WORDS + (row * cols + col) * CELL_WORDS;
    const ch = spec.text ?? "";
    words[base + CellWord.text] = ch ? (ch.codePointAt(0) ?? 0) : 0;
    words[base + CellWord.foreground] =
      spec.fg !== undefined ? HAS_COLOR | spec.fg : 0;
    words[base + CellWord.background] =
      spec.bg !== undefined ? HAS_COLOR | spec.bg : 0;
    words[base + CellWord.attrs] = spec.attrs ?? 0;
  }

  function writeLine(
    row: number,
    text: string,
    spec: Omit<CellSpec, "text"> = {},
  ) {
    let col = 0;
    for (const ch of text) {
      const span = graphemeCellSpan(ch);
      if (col + span > cols) break;
      const baseAttrs = spec.attrs ?? 0;
      const attrs = span === 2 ? baseAttrs | (WIDE.wide << 16) : baseAttrs;
      setCell(col, row, { text: ch, fg: spec.fg, bg: spec.bg, attrs });
      if (span === 2) {
        setCell(col + 1, row, {
          text: "",
          fg: spec.fg,
          bg: spec.bg,
          attrs: baseAttrs | (WIDE.spacerTail << 16),
        });
      }
      col += span;
    }
  }

  function fillRowBg(row: number, bg: number) {
    for (let col = 0; col < cols; col++) {
      const base = HEADER_WORDS + (row * cols + col) * CELL_WORDS;
      words[base + CellWord.background] = HAS_COLOR | bg;
    }
  }

  function markInverse(col: number, row: number) {
    const base = HEADER_WORDS + (row * cols + col) * CELL_WORDS;
    words[base + CellWord.attrs] =
      (words[base + CellWord.attrs] ?? 0) | ATTR.inverse;
  }

  void TEXT_POOL;
  return { frame, setCell, writeLine, fillRowBg, markInverse };
}

describe("splitGraphemes and graphemeCellSpan", () => {
  test("splits ASCII, Japanese, fullwidth, and emoji graphemes with cell spans", () => {
    expect(splitGraphemes("ほa補Ａ🎉")).toEqual(["ほ", "a", "補", "Ａ", "🎉"]);
    expect(graphemeCellSpan("h")).toBe(1);
    expect(graphemeCellSpan("k")).toBe(1);
    expect(graphemeCellSpan("ほ")).toBe(2);
    expect(graphemeCellSpan("補")).toBe(2);
    expect(graphemeCellSpan("Ａ")).toBe(2);
    expect(graphemeCellSpan("🎉")).toBe(2);
  });
});

describe("resolveCompositionAnchor", () => {
  test("prefers visible hardware cursor (e.g. zsh)", () => {
    const { frame, writeLine } = makeFrame(40, 5, {
      cursor: { visible: true, x: 5, y: 2 },
    });
    writeLine(2, "$ ls ");
    expect(resolveCompositionAnchor(frame)).toEqual({
      col: 5,
      row: 2,
      leftBound: 0,
      rightBound: 40,
      bg: DEFAULT_BG,
      fg: DEFAULT_FG,
      clearPlaceholderEndRow: null,
      placeholderFg: null,
    });
  });

  test("detects empty Claude Code prompt with faint /clear placeholder", () => {
    const rule = "─".repeat(40);
    const { frame, writeLine } = makeFrame(40, 6);
    writeLine(0, "● Done.");
    writeLine(1, rule, { fg: MUTED_FG });
    writeLine(2, "❯\u00a0");
    const col = 2;
    for (let i = 0; i < "/clear".length; i++) {
      const ch = "/clear"[i]!;
      const base = HEADER_WORDS + (2 * 40 + (col + i)) * CELL_WORDS;
      frame.words[base + CellWord.text] = ch.codePointAt(0)!;
      frame.words[base + CellWord.attrs] = ATTR.faint;
    }
    writeLine(3, rule, { fg: MUTED_FG });
    writeLine(4, "  rex-web (main) | Opus");

    const anchor = resolveCompositionAnchor(frame);
    expect(anchor).toMatchObject({
      col: 2,
      row: 2,
      leftBound: 0,
      rightBound: 40,
      bg: DEFAULT_BG,
      fg: DEFAULT_FG,
      clearPlaceholderEndRow: 2,
    });
  });

  test("places composition right after typed text in Claude Code input box", () => {
    const rule = "─".repeat(40);
    const { frame, writeLine } = makeFrame(40, 5);
    writeLine(1, rule, { fg: MUTED_FG });
    writeLine(2, "❯ テスト");
    writeLine(3, rule, { fg: MUTED_FG });
    writeLine(4, "  status");

    const anchor = resolveCompositionAnchor(frame);
    expect(anchor).toMatchObject({
      col: 8,
      row: 2,
      clearPlaceholderEndRow: null,
    });
  });

  test("uses single inverse cell as pseudo-cursor inside Claude Code input box", () => {
    const rule = "─".repeat(40);
    const { frame, writeLine, markInverse } = makeFrame(40, 5);
    writeLine(1, rule, { fg: MUTED_FG });
    writeLine(2, "❯ hello world");
    markInverse(4, 2);
    writeLine(3, rule, { fg: MUTED_FG });
    writeLine(4, "  status");

    const anchor = resolveCompositionAnchor(frame);
    expect(anchor).toMatchObject({
      col: 4,
      row: 2,
      clearPlaceholderEndRow: null,
    });
  });

  test("detects empty Antigravity prompt with rule-colored placeholder", () => {
    const rule = "─".repeat(40);
    const { frame, writeLine } = makeFrame(40, 5);
    writeLine(0, rule, { fg: MUTED_FG });
    writeLine(1, "> ");
    const placeholder = "Auto mode: edits auto-approved";
    for (let i = 0; i < placeholder.length; i++) {
      const base = HEADER_WORDS + (1 * 40 + (2 + i)) * CELL_WORDS;
      frame.words[base + CellWord.text] = placeholder.codePointAt(i)!;
      frame.words[base + CellWord.foreground] = HAS_COLOR | MUTED_FG;
    }
    writeLine(2, rule, { fg: MUTED_FG });
    writeLine(3, "video | Orchestrator");

    const anchor = resolveCompositionAnchor(frame);
    expect(anchor).toMatchObject({
      col: 2,
      row: 1,
      clearPlaceholderEndRow: 1,
      placeholderFg: MUTED_FG,
    });
  });

  test("detects Codex CLI background band input box and inherits band background", () => {
    const { frame, writeLine, fillRowBg } = makeFrame(40, 5);
    fillRowBg(0, BAND_BG);
    fillRowBg(1, BAND_BG);
    writeLine(1, "› ", { bg: BAND_BG });
    const placeholder = "Ask Codex to do anything";
    for (let i = 0; i < placeholder.length; i++) {
      const base = HEADER_WORDS + (1 * 40 + (2 + i)) * CELL_WORDS;
      frame.words[base + CellWord.text] = placeholder.codePointAt(i)!;
      frame.words[base + CellWord.background] = HAS_COLOR | BAND_BG;
      frame.words[base + CellWord.attrs] = ATTR.faint;
    }
    fillRowBg(2, BAND_BG);
    writeLine(3, "GPT-5.6 | ~/dev");

    const anchor = resolveCompositionAnchor(frame);
    expect(anchor).toMatchObject({
      col: 2,
      row: 1,
      bg: BAND_BG,
      fg: DEFAULT_FG,
      clearPlaceholderEndRow: 2,
    });
  });

  test("falls back to input box detection when allowHardwareCursor is false", () => {
    const rule = "─".repeat(40);
    const { frame, writeLine } = makeFrame(40, 5, {
      cursor: { visible: true, x: 0, y: 0 },
    });
    writeLine(1, rule, { fg: MUTED_FG });
    writeLine(2, "❯ ok");
    writeLine(3, rule, { fg: MUTED_FG });

    const anchor = resolveCompositionAnchor(frame, {
      allowHardwareCursor: false,
    });
    expect(anchor).toMatchObject({
      col: 4,
      row: 2,
    });
  });

  test("returns null when cursor is hidden and no input box exists", () => {
    const { frame, writeLine } = makeFrame(40, 5, {
      cursor: { visible: false },
    });
    writeLine(0, "plain output");
    expect(resolveCompositionAnchor(frame)).toBeNull();
  });
});

describe("layoutCompositionCells", () => {
  const baseAnchor = {
    col: 2,
    row: 1,
    leftBound: 2,
    rightBound: 10,
    bg: DEFAULT_BG,
    fg: DEFAULT_FG,
    clearPlaceholderEndRow: null,
    placeholderFg: null,
  };

  test("lays out mixed ASCII and wide characters and places caret after them", () => {
    const plan = layoutCompositionCells("aほか", baseAnchor, 5);
    expect(plan.glyphs).toEqual([
      { text: "a", col: 2, row: 1, span: 1 },
      { text: "ほ", col: 3, row: 1, span: 2 },
      { text: "か", col: 5, row: 1, span: 2 },
    ]);
    expect(plan.rowSpans).toEqual([{ row: 1, startCol: 2, endCol: 7 }]);
    expect(plan.caretCol).toBe(7);
    expect(plan.caretRow).toBe(1);
    expect(plan.startRow).toBe(1);
    expect(plan.endRow).toBe(1);
  });

  test("wraps to leftBound on the next row when exceeding rightBound", () => {
    const plan = layoutCompositionCells("ほかんてすと", baseAnchor, 5);
    expect(plan.glyphs).toEqual([
      { text: "ほ", col: 2, row: 1, span: 2 },
      { text: "か", col: 4, row: 1, span: 2 },
      { text: "ん", col: 6, row: 1, span: 2 },
      { text: "て", col: 8, row: 1, span: 2 },
      { text: "す", col: 2, row: 2, span: 2 },
      { text: "と", col: 4, row: 2, span: 2 },
    ]);
    expect(plan.rowSpans).toEqual([
      { row: 1, startCol: 2, endCol: 10 },
      { row: 2, startCol: 2, endCol: 6 },
    ]);
    expect(plan.caretCol).toBe(6);
    expect(plan.caretRow).toBe(2);
    expect(plan.endRow).toBe(2);
  });

  test("clips when wrapping would exceed the bottom row", () => {
    const plan = layoutCompositionCells("ほかんてすと", baseAnchor, 2);
    expect(plan.glyphs).toHaveLength(4);
    expect(plan.caretRow).toBe(1);
    expect(plan.caretCol).toBe(10);
  });
});

describe("extractCompositionFromInput", () => {
  test("reads insertCompositionText data directly", () => {
    expect(
      extractCompositionFromInput({
        inputType: "insertCompositionText",
        data: "ほか",
        fieldValue: " ほか",
        sentinel: " ",
      }),
    ).toBe("ほか");
  });

  test("strips sentinel on deleteCompositionText", () => {
    expect(
      extractCompositionFromInput({
        inputType: "deleteCompositionText",
        data: null,
        fieldValue: " ほ",
        sentinel: " ",
      }),
    ).toBe("ほ");
    expect(
      extractCompositionFromInput({
        inputType: "deleteCompositionText",
        data: "ignored",
        fieldValue: " ",
        sentinel: " ",
      }),
    ).toBe("");
  });

  test("falls back to stripped fieldValue when data is null", () => {
    expect(
      extractCompositionFromInput({
        inputType: "",
        data: null,
        fieldValue: " ほかん",
        sentinel: " ",
      }),
    ).toBe("ほかん");
  });
});

function createStubTextarea() {
  const listeners = new Map<string, ((e: Record<string, unknown>) => void)[]>();
  const field = {
    value: " ",
    selectionStart: 1,
    selectionEnd: 1,
    addEventListener(
      type: string,
      listener: (e: Record<string, unknown>) => void,
    ) {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
    setSelectionRange(start: number, end: number) {
      this.selectionStart = start;
      this.selectionEnd = end;
    },
    focus() {},
    blur() {},
    dispatch(type: string, event: Record<string, unknown> = {}) {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
  };
  return field;
}

describe("InputController composition updates", () => {
  function setup() {
    const field = createStubTextarea();
    const sent: (string | KeySpec)[] = [];
    const previews: (string | null)[] = [];
    const sink: InputSink = {
      text: (text) => sent.push(text),
      key: (key) => sent.push(key),
      paste: (text) => sent.push(text),
    };
    const controller = new InputController(
      field as unknown as HTMLTextAreaElement,
      sink,
    );
    controller.onComposition = (text) => previews.push(text);
    return { field, sent, previews, controller };
  }

  test("streams intermediate composition text and deduplicates identical updates", () => {
    const { field, sent, previews } = setup();
    field.dispatch("compositionstart", { data: "" });
    field.dispatch("compositionupdate", { data: "ほ" });
    field.dispatch("compositionupdate", { data: "ほ" });
    field.dispatch("compositionupdate", { data: "ほか" });
    field.dispatch("compositionupdate", { data: "補完" });
    field.dispatch("compositionend", { data: "補完" });

    expect(previews).toEqual(["", "ほ", "ほか", "補完", null]);
    expect(sent).toEqual(["補完"]);
  });

  test("picks up composition text from input events when compositionupdate is skipped", () => {
    const { field, sent, previews } = setup();
    field.dispatch("compositionstart", { data: "" });
    field.value = " ほか";
    field.dispatch("input", {
      inputType: "insertCompositionText",
      data: "ほか",
    });
    field.value = " ほか";
    field.dispatch("input", {
      inputType: "insertCompositionText",
      data: "ほか",
    });
    field.value = " ほ";
    field.dispatch("input", { inputType: "deleteCompositionText", data: null });
    field.dispatch("compositionend", { data: "穂" });

    expect(previews).toEqual(["", "ほか", "ほ", null]);
    expect(sent).toEqual(["穂"]);
  });

  test("clears preview without sending text when composition is cancelled", () => {
    const { field, sent, previews } = setup();
    field.dispatch("compositionstart", { data: "" });
    field.dispatch("compositionupdate", { data: "ほか" });
    field.dispatch("compositionend", { data: "" });

    expect(previews).toEqual(["", "ほか", null]);
    expect(sent).toEqual([]);
  });

  test("commits intermediate text and clears preview on commitComposition", () => {
    const { field, sent, previews, controller } = setup();
    field.dispatch("compositionstart", { data: "" });
    field.dispatch("compositionupdate", { data: "ほか" });
    controller.commitComposition(false);
    field.dispatch("compositionend", { data: "ほか" });

    expect(previews).toEqual(["", "ほか", null]);
    expect(sent).toEqual(["ほか"]);
  });

  test("clears preview if field blurs without compositionend", () => {
    const { field, sent, previews } = setup();
    field.dispatch("compositionstart", { data: "" });
    field.dispatch("compositionupdate", { data: "ほか" });
    field.dispatch("blur");

    expect(previews).toEqual(["", "ほか", null]);
    expect(sent).toEqual([]);
  });
});

describe("composition overlay CSS stacking", () => {
  test("places #composition above .term-pane layers", async () => {
    const css = await Bun.file(
      new URL("../web/style.css", import.meta.url),
    ).text();
    const termPaneMatches = [
      ...css.matchAll(/\.term-pane\b[^{]*\{[^}]*z-index:\s*(\d+)/g),
    ];
    const compositionBlock = css.match(/\n {2}#composition \{([^}]*)\}/);
    expect(termPaneMatches.length).toBeGreaterThan(0);
    expect(compositionBlock).not.toBeNull();
    const compositionZMatch = compositionBlock![1]!.match(/z-index:\s*(\d+)/);
    expect(compositionZMatch).not.toBeNull();
    const compositionZ = Number(compositionZMatch![1]);
    for (const match of termPaneMatches) {
      expect(compositionZ).toBeGreaterThan(Number(match[1]));
    }
  });
});
