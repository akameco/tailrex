import { describe, expect, test } from "bun:test";
import {
  computeDockTailRows,
  computeSheetPosition,
  computeVerticalScrollTop,
  pickBlockId,
  pickPaneStackTools,
  pickTabStackTools,
} from "../web/src/core/dock";

describe("computeSheetPosition", () => {
  test("anchors left-aligned sheet within main bounds", () => {
    expect(
      computeSheetPosition({
        anchorRect: { left: 10, right: 64, top: 680 },
        boundsRect: { left: 0, right: 390, top: 48 },
        align: "left",
        preferredMaxWidth: 292,
      }),
    ).toEqual({ left: 10, top: 672, maxWidth: 292, maxHeight: 616 });
  });

  test("anchors right-aligned sheet cleanly even when sidebar offsets main bounds", () => {
    expect(
      computeSheetPosition({
        anchorRect: { left: 1120, right: 1210, top: 760 },
        boundsRect: { left: 290, right: 1220, top: 44 },
        align: "right",
        preferredMaxWidth: 296,
      }),
    ).toEqual({ left: 1210, top: 752, maxWidth: 296, maxHeight: 700 });
  });

  test("clamps left/right and maxWidth on narrow viewports", () => {
    expect(
      computeSheetPosition({
        anchorRect: { left: 2, right: 40, top: 300 },
        boundsRect: { left: 0, right: 240, top: 0 },
        align: "left",
        preferredMaxWidth: 292,
      }),
    ).toEqual({ left: 10, top: 292, maxWidth: 220, maxHeight: 284 });

    expect(
      computeSheetPosition({
        anchorRect: { left: 180, right: 238, top: 150 },
        boundsRect: { left: 0, right: 240, top: 0 },
        align: "right",
        preferredMaxWidth: 296,
      }),
    ).toEqual({ left: 230, top: 142, maxWidth: 220, maxHeight: 160 });
  });
});

describe("computeVerticalScrollTop", () => {
  test("returns 0 when content fits inside container", () => {
    expect(
      computeVerticalScrollTop({
        itemTop: 60,
        itemHeight: 42,
        containerScrollTop: 20,
        containerClientHeight: 240,
        containerScrollHeight: 180,
        padding: 6,
      }),
    ).toBe(0);
  });

  test("keeps current scrollTop when item is already visible with padding", () => {
    expect(
      computeVerticalScrollTop({
        itemTop: 80,
        itemHeight: 42,
        containerScrollTop: 50,
        containerClientHeight: 150,
        containerScrollHeight: 400,
        padding: 6,
      }),
    ).toBe(50);
  });

  test("scrolls up or down to reveal clipped items and clamps to bounds", () => {
    expect(
      computeVerticalScrollTop({
        itemTop: 24,
        itemHeight: 42,
        containerScrollTop: 100,
        containerClientHeight: 150,
        containerScrollHeight: 400,
        padding: 6,
      }),
    ).toBe(18);

    expect(
      computeVerticalScrollTop({
        itemTop: 310,
        itemHeight: 42,
        containerScrollTop: 50,
        containerClientHeight: 150,
        containerScrollHeight: 400,
        padding: 6,
      }),
    ).toBe(208);

    expect(
      computeVerticalScrollTop({
        itemTop: 2,
        itemHeight: 42,
        containerScrollTop: 40,
        containerClientHeight: 150,
        containerScrollHeight: 400,
        padding: 6,
      }),
    ).toBe(0);
  });
});

describe("pickTabStackTools", () => {
  test("returns empty for empty windows or non-positive max", () => {
    expect(pickTabStackTools([], undefined, 3)).toEqual([]);
    expect(
      pickTabStackTools([{ windowId: "w1", tool: "claude" }], "w1", 0),
    ).toEqual([]);
  });

  test("places active tab first and prefers distinct tools up to max", () => {
    const windows = [
      { windowId: "w1", tool: "shell" },
      { windowId: "w2", tool: "claude" },
      { windowId: "w3", tool: "claude" },
      { windowId: "w4", tool: "vim" },
      { windowId: "w5", tool: "git" },
    ];
    expect(pickTabStackTools(windows, "w3", 3)).toEqual([
      "claude",
      "shell",
      "vim",
    ]);
    expect(pickTabStackTools(windows, "w4", 2)).toEqual(["vim", "shell"]);
  });

  test("fills remaining slots with duplicate tools when distinct tools are exhausted", () => {
    expect(
      pickTabStackTools([{ windowId: "w1", tool: "claude" }], "w1", 3),
    ).toEqual(["claude"]);
    expect(
      pickTabStackTools(
        [
          { windowId: "w1", tool: "claude" },
          { windowId: "w2", tool: "claude" },
          { windowId: "w3", tool: "claude" },
          { windowId: "w4", tool: "claude" },
        ],
        "w2",
        3,
      ),
    ).toEqual(["claude", "claude", "claude"]);
  });
});

describe("pickPaneStackTools", () => {
  test("places focused pane first and prefers distinct pane tools", () => {
    expect(pickPaneStackTools([], undefined, 3)).toEqual([]);
    expect(
      pickPaneStackTools(
        [
          { blockId: "b1", tool: "shell" },
          { blockId: "b2", tool: "claude" },
          { blockId: "b3", tool: "claude" },
          { blockId: "b4", tool: "vim" },
        ],
        "b3",
        3,
      ),
    ).toEqual(["claude", "shell", "vim"]);
    expect(
      pickPaneStackTools(
        [
          { blockId: "b1", tool: "claude" },
          { blockId: "b2", tool: "claude" },
        ],
        "b1",
        3,
      ),
    ).toEqual(["claude", "claude"]);
  });
});

describe("pickBlockId", () => {
  test("prefers explicit, then current, then remembered over server focused and first", () => {
    const blockIds = ["b1", "b2", "b3"];
    expect(
      pickBlockId({
        blockIds,
        explicitBlockId: "b3",
        currentBlockId: "b2",
        rememberedBlockId: "b1",
        focusedBlockId: "b1",
      }),
    ).toBe("b3");
    expect(
      pickBlockId({
        blockIds,
        currentBlockId: "b2",
        rememberedBlockId: "b3",
        focusedBlockId: "b1",
      }),
    ).toBe("b2");
    expect(
      pickBlockId({
        blockIds,
        rememberedBlockId: "b3",
        focusedBlockId: "b1",
      }),
    ).toBe("b3");
  });

  test("falls back when remembered pane is missing and handles empty blocks", () => {
    expect(
      pickBlockId({
        blockIds: ["b1", "b2"],
        rememberedBlockId: "closed",
        focusedBlockId: "b2",
      }),
    ).toBe("b2");
    expect(
      pickBlockId({
        blockIds: ["b1", "b2"],
        rememberedBlockId: "closed",
        focusedBlockId: "also-closed",
      }),
    ).toBe("b1");
    expect(
      pickBlockId({ blockIds: [], explicitBlockId: "b1" }),
    ).toBeUndefined();
  });
});

describe("computeDockTailRows", () => {
  test("returns 0 when clearance, cellHeight, or boxHeight is non-positive", () => {
    expect(
      computeDockTailRows({ boxHeight: 400, clearancePx: 0, cellHeight: 16 }),
    ).toBe(0);
    expect(
      computeDockTailRows({ boxHeight: 400, clearancePx: 44, cellHeight: 0 }),
    ).toBe(0);
    expect(
      computeDockTailRows({ boxHeight: 0, clearancePx: 44, cellHeight: 16 }),
    ).toBe(0);
  });

  test("computes exact tail rows and rounds partial overflow up", () => {
    expect(
      computeDockTailRows({ boxHeight: 400, clearancePx: 48, cellHeight: 16 }),
    ).toBe(3);
    expect(
      computeDockTailRows({ boxHeight: 400, clearancePx: 44, cellHeight: 16 }),
    ).toBe(3);
    expect(
      computeDockTailRows({ boxHeight: 401, clearancePx: 44, cellHeight: 16 }),
    ).toBe(4);
  });
});
