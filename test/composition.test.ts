import { describe, expect, test } from "bun:test";
import {
  computeCompositionLayout,
  extractCompositionFromInput,
  type CompositionCursor,
} from "../web/src/core/composition";
import {
  InputController,
  type InputSink,
  type KeySpec,
} from "../web/src/input";

const SAMPLE_CURSOR: CompositionCursor = {
  left: 48,
  top: 120,
  height: 20,
  fontSize: 14,
  bg: "rgb(22 23 29)",
  fg: "rgb(230 232 239)",
};

describe("computeCompositionLayout", () => {
  test("places preview inline at the cursor on desktop when visible", () => {
    expect(
      computeCompositionLayout({
        touchScreen: false,
        cursor: SAMPLE_CURSOR,
        wrapWidth: 640,
        wrapHeight: 400,
        bottomClearance: 40,
      }),
    ).toEqual({
      mode: "inline",
      left: 48,
      top: 120,
      maxWidth: 584,
      minHeight: 20,
      fontSize: 14,
      bg: SAMPLE_CURSOR.bg,
      fg: SAMPLE_CURSOR.fg,
    });
  });

  test("uses bar mode on touch screens", () => {
    expect(
      computeCompositionLayout({
        touchScreen: true,
        cursor: SAMPLE_CURSOR,
        wrapWidth: 390,
        wrapHeight: 500,
        bottomClearance: 40,
      }),
    ).toEqual({ mode: "bar" });
  });

  test("uses bar mode when cursor is missing", () => {
    expect(
      computeCompositionLayout({
        touchScreen: false,
        cursor: null,
        wrapWidth: 640,
        wrapHeight: 400,
        bottomClearance: 0,
      }),
    ).toEqual({ mode: "bar" });
  });

  test("uses bar mode when cursor is hidden behind bottomClearance or outside viewport", () => {
    expect(
      computeCompositionLayout({
        touchScreen: false,
        cursor: { ...SAMPLE_CURSOR, top: 345, height: 20 },
        wrapWidth: 640,
        wrapHeight: 400,
        bottomClearance: 40,
      }),
    ).toEqual({ mode: "bar" });
    expect(
      computeCompositionLayout({
        touchScreen: false,
        cursor: { ...SAMPLE_CURSOR, top: -1 },
        wrapWidth: 640,
        wrapHeight: 400,
        bottomClearance: 0,
      }),
    ).toEqual({ mode: "bar" });
    expect(
      computeCompositionLayout({
        touchScreen: false,
        cursor: { ...SAMPLE_CURSOR, left: -1 },
        wrapWidth: 640,
        wrapHeight: 400,
        bottomClearance: 0,
      }),
    ).toEqual({ mode: "bar" });
    expect(
      computeCompositionLayout({
        touchScreen: false,
        cursor: { ...SAMPLE_CURSOR, left: 640 },
        wrapWidth: 640,
        wrapHeight: 400,
        bottomClearance: 0,
      }),
    ).toEqual({ mode: "bar" });
  });

  test("clamps inline left near the right edge to keep minimum width", () => {
    expect(
      computeCompositionLayout({
        touchScreen: false,
        cursor: { ...SAMPLE_CURSOR, left: 610 },
        wrapWidth: 640,
        wrapHeight: 400,
        bottomClearance: 0,
      }),
    ).toEqual({
      mode: "inline",
      left: 512,
      top: 120,
      maxWidth: 120,
      minHeight: 20,
      fontSize: 14,
      bg: SAMPLE_CURSOR.bg,
      fg: SAMPLE_CURSOR.fg,
    });
  });

  test("clamps very small font size to 11px", () => {
    const layout = computeCompositionLayout({
      touchScreen: false,
      cursor: { ...SAMPLE_CURSOR, fontSize: 7 },
      wrapWidth: 640,
      wrapHeight: 400,
      bottomClearance: 0,
    });
    expect(layout.mode).toBe("inline");
    if (layout.mode === "inline") {
      expect(layout.fontSize).toBe(11);
    }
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
