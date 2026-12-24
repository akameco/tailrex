import { describe, expect, test } from "bun:test";
import {
  findPromptInputBox,
  findPromptInputBoxDetails,
  isRowInPromptInputBox,
  isTapToImeTool,
  shellInputTopRow,
} from "../web/src/core/input-box";

const RULE = "────────────────────────────────────────────────";

describe("isTapToImeTool", () => {
  test("matches claude and antigravity only", () => {
    expect(isTapToImeTool("claude")).toBe(true);
    expect(isTapToImeTool("antigravity")).toBe(true);

    expect(isTapToImeTool("shell")).toBe(false);
    expect(isTapToImeTool("vim")).toBe(false);
    expect(isTapToImeTool("codex")).toBe(false);
    expect(isTapToImeTool("gemini")).toBe(false);
    expect(isTapToImeTool("process")).toBe(false);
  });
});

describe("shellInputTopRow", () => {
  test("starts above the cursor so a multi-line prompt is included", () => {
    expect(shellInputTopRow({ visible: true, row: 10 }, false)).toBe(8);
  });

  test("stays on screen when the cursor is near the top", () => {
    expect(shellInputTopRow({ visible: true, row: 1 }, false)).toBe(0);
  });

  test("finds no input while the cursor is hidden or a full-screen program runs", () => {
    expect(shellInputTopRow({ visible: false, row: 10 }, false)).toBeNull();
    expect(shellInputTopRow({ visible: true, row: 10 }, true)).toBeNull();
  });
});

describe("findPromptInputBox", () => {
  test("detects Claude Code empty and filled input boxes with footer and trailing blank rows", () => {
    const empty = [
      "● Done.",
      RULE,
      "❯ ",
      RULE,
      "  rex-web (main) | Opus 5.5 | ctx:17%",
      "  ⏵⏵ auto mode on",
      "",
      "",
    ];
    expect(findPromptInputBox(empty)).toEqual({ topRow: 1, bottomRow: 3 });
    expect(isRowInPromptInputBox(empty, 0)).toBe(false);
    expect(isRowInPromptInputBox(empty, 1)).toBe(true);
    expect(isRowInPromptInputBox(empty, 2)).toBe(true);
    expect(isRowInPromptInputBox(empty, 3)).toBe(true);
    expect(isRowInPromptInputBox(empty, 4)).toBe(false);

    const filled = [
      "応答テキスト",
      RULE,
      "❯ 入力中のテキスト",
      RULE,
      "  ⏵⏵ bypass permissions on · 1 file",
    ];
    expect(findPromptInputBox(filled)).toEqual({ topRow: 1, bottomRow: 3 });
  });

  test("detects Antigravity input box with status bar and trailing blank rows", () => {
    const lines = [
      "出力",
      RULE,
      ">",
      RULE,
      "rex-web (main) | Orchestrator (Neon) [idle] | ctx:17%",
      "",
    ];
    expect(findPromptInputBox(lines)).toEqual({ topRow: 1, bottomRow: 3 });
    expect(isRowInPromptInputBox(lines, 2)).toBe(true);
    expect(isRowInPromptInputBox(lines, 4)).toBe(false);
  });

  test("detects multiline input with blank lines, numbered items, and attachment headers", () => {
    const wrappedWithBlank = [
      "output",
      RULE,
      "❯ 最初の段落",
      "",
      "  2つ目の段落",
      RULE,
      "  status",
    ];
    expect(findPromptInputBox(wrappedWithBlank)).toEqual({
      topRow: 1,
      bottomRow: 5,
    });

    const numberedListInput = [
      RULE,
      "❯ 次の2点を直して",
      "  1. テスト追加",
      "  2. fmt を実行",
      RULE,
      "  status",
    ];
    expect(findPromptInputBox(numberedListInput)).toEqual({
      topRow: 0,
      bottomRow: 4,
    });

    const withAttachmentHeader = [
      RULE,
      "  [Image #1]",
      "❯ この画面を直して",
      RULE,
      "  status",
    ];
    expect(findPromptInputBox(withAttachmentHeader)).toEqual({
      topRow: 0,
      bottomRow: 3,
    });
  });

  test("detects Claude Code bash and memory prompt prefixes", () => {
    expect(findPromptInputBox([RULE, "! ls -la", RULE, "  status"])).toEqual({
      topRow: 0,
      bottomRow: 2,
    });
    expect(
      findPromptInputBox([RULE, "# 常に日本語で回答", RULE, "  status"]),
    ).toEqual({ topRow: 0, bottomRow: 2 });
  });

  test("detects rounded/square bordered boxes and labeled rules", () => {
    const rounded = [
      "output",
      "╭────────────────────────╮",
      "│ ❯ hello                │",
      "╰────────────────────────╯",
      "  footer",
    ];
    expect(findPromptInputBox(rounded)).toEqual({ topRow: 1, bottomRow: 3 });

    const square = [
      "┌────────────────────────┐",
      "│ > hello                │",
      "└────────────────────────┘",
    ];
    expect(findPromptInputBox(square)).toEqual({ topRow: 0, bottomRow: 2 });

    const labeled = [
      "─── input ───────────────",
      "❯ hello",
      "─────────────────────────",
    ];
    expect(findPromptInputBox(labeled)).toEqual({ topRow: 0, bottomRow: 2 });
  });

  test("handles reflowed consecutive rule lines and narrow widths", () => {
    const wrappedRules = [
      "output",
      "────────",
      "────────",
      "❯ hi",
      "────────",
      "────────",
      "status",
    ];
    expect(findPromptInputBox(wrappedRules, { cols: 8 })).toEqual({
      topRow: 1,
      bottomRow: 5,
    });

    const narrow = ["──────", ">", "──────", "ctx"];
    expect(findPromptInputBox(narrow, { cols: 8 })).toEqual({
      topRow: 0,
      bottomRow: 2,
    });
  });

  test("detects scrolled input when prompt symbol is above view but cursor is inside box", () => {
    const lines = [RULE, "続きの行 1", "続きの行 2", RULE, "  status"];
    expect(findPromptInputBox(lines)).toBeNull();
    expect(
      findPromptInputBox(lines, { cursor: { visible: false, row: 2 } }),
    ).toBeNull();
    expect(
      findPromptInputBox(lines, { cursor: { visible: true, row: 2 } }),
    ).toEqual({ topRow: 0, bottomRow: 3 });
  });

  test("rejects choice menus, stale boxes, plain output, tables, and empty boxes", () => {
    const permissionNoBottomRule = [
      RULE,
      "Bash command",
      "  git push",
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. No",
      "Esc to cancel",
    ];
    expect(findPromptInputBox(permissionNoBottomRule)).toBeNull();

    const permissionWithBottomRule = [
      RULE,
      "❯ 1. Yes",
      "  2. No",
      RULE,
      "Esc to cancel",
    ];
    expect(findPromptInputBox(permissionWithBottomRule)).toBeNull();

    const permissionWithQuestionThenPromptedChoice = [
      RULE,
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. No",
      RULE,
      "Esc to cancel",
    ];
    expect(
      findPromptInputBox(permissionWithQuestionThenPromptedChoice),
    ).toBeNull();

    const staleBox = [
      RULE,
      "❯ old prompt",
      RULE,
      ...Array.from({ length: 10 }, (_, i) => `output line ${i}`),
    ];
    expect(findPromptInputBox(staleBox)).toBeNull();

    const markdownTable = [
      "┌─────────┬─────────┐",
      "│ > value │ other   │",
      "└─────────┴─────────┘",
    ];
    expect(findPromptInputBox(markdownTable)).toBeNull();

    const emptyBetweenRules = [RULE, "   ", RULE, "  status"];
    expect(findPromptInputBox(emptyBetweenRules)).toBeNull();

    expect(findPromptInputBox([])).toBeNull();
    expect(findPromptInputBox(["   ", ""])).toBeNull();
  });

  test("findPromptInputBoxDetails returns outer and inner content row ranges", () => {
    const lines = ["output", RULE, "❯ 1行目", "  2行目", RULE, "  status"];
    expect(findPromptInputBoxDetails(lines)).toEqual({
      topRow: 1,
      bottomRow: 4,
      contentTopRow: 2,
      contentBottomRow: 3,
    });
    expect(findPromptInputBox(lines)).toEqual({ topRow: 1, bottomRow: 4 });
  });
});
