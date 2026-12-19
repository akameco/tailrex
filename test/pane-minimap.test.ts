import { describe, expect, test } from "bun:test";
import {
  MINIMAP_GAP,
  MINIMAP_HEIGHT,
  MINIMAP_WIDTH,
  computeMinimapRects,
  extractWindowMinimapCells,
} from "../web/src/core/pane-minimap";
import { orderedBlocks, type WindowView } from "../web/src/store";

describe("orderedBlocks with split.before/after", () => {
  test("follows nested Rex split.before and split.after layout order", () => {
    const window: WindowView = {
      window_id: "w1",
      layers: [
        {
          layer_id: "l1",
          kind: "tiled",
          layout: {
            rect: [0, 0, 1, 1],
            split: {
              split_id: "s1",
              direction: "horizontal",
              ratio: 0.6666666666666666,
              before: {
                rect: [0, 0, 0.6666666666666666, 1],
                split: {
                  split_id: "s2",
                  direction: "horizontal",
                  ratio: 0.5,
                  before: {
                    rect: [0, 0, 0.3333333333333333, 1],
                    block_id: "b1",
                  },
                  after: {
                    rect: [0.3333333333333333, 0, 0.3333333333333333, 1],
                    block_id: "b2",
                  },
                },
              },
              after: {
                rect: [0.6666666666666666, 0, 0.3333333333333334, 1],
                block_id: "b3",
              },
            },
          },
          blocks: [{ block_id: "b3" }, { block_id: "b1" }, { block_id: "b2" }],
        },
      ],
    };

    expect(orderedBlocks(window).map((b) => b.block_id)).toEqual([
      "b1",
      "b2",
      "b3",
    ]);
  });
});

describe("extractWindowMinimapCells", () => {
  test("returns empty array when window is missing or has a single pane", () => {
    expect(extractWindowMinimapCells(undefined)).toEqual([]);
    const single: WindowView = {
      window_id: "w1",
      layers: [
        {
          layer_id: "l1",
          kind: "tiled",
          layout: { rect: [0, 0, 1, 1], block_id: "b1" },
          blocks: [{ block_id: "b1" }],
        },
      ],
    };
    expect(extractWindowMinimapCells(single)).toEqual([]);
  });

  test("extracts top-left/top-right + bottom composite layout coordinates", () => {
    const window: WindowView = {
      window_id: "w1",
      layers: [
        {
          layer_id: "l1",
          kind: "tiled",
          layout: {
            rect: [0, 0, 1, 1],
            split: {
              direction: "vertical",
              ratio: 0.7,
              before: {
                rect: [0, 0, 1, 0.7],
                split: {
                  direction: "horizontal",
                  ratio: 0.5,
                  before: { rect: [0, 0, 0.5, 0.7], block_id: "top-left" },
                  after: { rect: [0.5, 0, 0.5, 0.7], block_id: "top-right" },
                },
              },
              after: { rect: [0, 0.7, 1, 0.3], block_id: "bottom" },
            },
          },
          blocks: [
            { block_id: "top-left" },
            { block_id: "top-right" },
            { block_id: "bottom" },
          ],
        },
      ],
    };

    expect(extractWindowMinimapCells(window)).toEqual([
      { blockId: "top-left", x: 0, y: 0, w: 0.5, h: 0.7 },
      { blockId: "top-right", x: 0.5, y: 0, w: 0.5, h: 0.7 },
      { blockId: "bottom", x: 0, y: 0.7, w: 1, h: 0.3 },
    ]);
  });

  test("extracts nested 3-column layout coordinates", () => {
    const window: WindowView = {
      window_id: "w1",
      layers: [
        {
          layer_id: "l1",
          kind: "tiled",
          layout: {
            rect: [0, 0, 1, 1],
            split: {
              direction: "horizontal",
              ratio: 0.6,
              before: {
                rect: [0, 0, 0.6, 1],
                split: {
                  direction: "horizontal",
                  ratio: 0.5,
                  before: { rect: [0, 0, 0.3, 1], block_id: "c1" },
                  after: { rect: [0.3, 0, 0.3, 1], block_id: "c2" },
                },
              },
              after: { rect: [0.6, 0, 0.4, 1], block_id: "c3" },
            },
          },
          blocks: [{ block_id: "c1" }, { block_id: "c2" }, { block_id: "c3" }],
        },
      ],
    };

    expect(extractWindowMinimapCells(window)).toEqual([
      { blockId: "c1", x: 0, y: 0, w: 0.3, h: 1 },
      { blockId: "c2", x: 0.3, y: 0, w: 0.3, h: 1 },
      { blockId: "c3", x: 0.6, y: 0, w: 0.4, h: 1 },
    ]);
  });

  test("falls back to split.ratio when node rect is missing", () => {
    const window: WindowView = {
      window_id: "w1",
      layers: [
        {
          layer_id: "l1",
          kind: "tiled",
          layout: {
            split: {
              direction: "vertical",
              ratio: 0.25,
              before: { block_id: "top" },
              after: {
                split: {
                  direction: "horizontal",
                  ratio: 0.4,
                  before: { block_id: "bottom-left" },
                  after: { block_id: "bottom-right" },
                },
              },
            },
          },
          blocks: [
            { block_id: "top" },
            { block_id: "bottom-left" },
            { block_id: "bottom-right" },
          ],
        },
      ],
    };

    const cells = extractWindowMinimapCells(window);
    expect(cells).toHaveLength(3);
    expect(cells[0]).toEqual({ blockId: "top", x: 0, y: 0, w: 1, h: 0.25 });
    expect(cells[1]!.blockId).toBe("bottom-left");
    expect(cells[1]!.x).toBeCloseTo(0);
    expect(cells[1]!.y).toBeCloseTo(0.25);
    expect(cells[1]!.w).toBeCloseTo(0.4);
    expect(cells[1]!.h).toBeCloseTo(0.75);
    expect(cells[2]!.blockId).toBe("bottom-right");
    expect(cells[2]!.x).toBeCloseTo(0.4);
    expect(cells[2]!.y).toBeCloseTo(0.25);
    expect(cells[2]!.w).toBeCloseTo(0.6);
    expect(cells[2]!.h).toBeCloseTo(0.75);
  });

  test("falls back to even horizontal slices when layout is absent", () => {
    const window: WindowView = {
      window_id: "w1",
      layers: [
        {
          layer_id: "l1",
          kind: "tiled",
          blocks: [{ block_id: "b1" }, { block_id: "b2" }],
        },
      ],
    };

    expect(extractWindowMinimapCells(window)).toEqual([
      { blockId: "b1", x: 0, y: 0, w: 0.5, h: 1 },
      { blockId: "b2", x: 0.5, y: 0, w: 0.5, h: 1 },
    ]);
  });

  test("ignores minimized layers", () => {
    const window: WindowView = {
      window_id: "w1",
      layers: [
        {
          layer_id: "l1",
          kind: "tiled",
          layout: {
            rect: [0, 0, 1, 1],
            split: {
              direction: "horizontal",
              ratio: 0.5,
              before: { rect: [0, 0, 0.5, 1], block_id: "b1" },
              after: { rect: [0.5, 0, 0.5, 1], block_id: "b2" },
            },
          },
          blocks: [{ block_id: "b1" }, { block_id: "b2" }],
        },
        {
          layer_id: "l2",
          kind: "floating",
          state: "minimized",
          bounds: [0.1, 0.1, 0.8, 0.8],
          layout: { rect: [0.1, 0.1, 0.8, 0.8], block_id: "b3" },
          blocks: [{ block_id: "b3" }],
        },
      ],
    };

    expect(extractWindowMinimapCells(window).map((c) => c.blockId)).toEqual([
      "b1",
      "b2",
    ]);
  });
});

describe("computeMinimapRects", () => {
  const cells = [
    { blockId: "top-left", x: 0, y: 0, w: 0.5, h: 0.7 },
    { blockId: "top-right", x: 0.5, y: 0, w: 0.5, h: 0.7 },
    { blockId: "bottom", x: 0, y: 0.7, w: 1, h: 0.3 },
  ];

  test("insets only inner boundaries by gap / 2 while keeping outer edges flush", () => {
    const rects = computeMinimapRects(cells, { activeBlockId: "top-left" });
    const halfGap = MINIMAP_GAP / 2;

    expect(rects[0]).toEqual({
      blockId: "top-left",
      x: 0,
      y: 0,
      w: Math.round((MINIMAP_WIDTH * 0.5 - halfGap) * 100) / 100,
      h: Math.round((MINIMAP_HEIGHT * 0.7 - halfGap) * 100) / 100,
      rx: 2.5,
      activeOpacity: 1,
    });
    expect(rects[1]).toEqual({
      blockId: "top-right",
      x: Math.round((MINIMAP_WIDTH * 0.5 + halfGap) * 100) / 100,
      y: 0,
      w: Math.round((MINIMAP_WIDTH * 0.5 - halfGap) * 100) / 100,
      h: Math.round((MINIMAP_HEIGHT * 0.7 - halfGap) * 100) / 100,
      rx: 2.5,
      activeOpacity: 0,
    });
    expect(rects[2]).toEqual({
      blockId: "bottom",
      x: 0,
      y: Math.round((MINIMAP_HEIGHT * 0.7 + halfGap) * 100) / 100,
      w: MINIMAP_WIDTH,
      h: Math.round((MINIMAP_HEIGHT * 0.3 - halfGap) * 100) / 100,
      rx: 2.5,
      activeOpacity: 0,
    });
  });

  test("interpolates activeOpacity during pane swipe", () => {
    const rects = computeMinimapRects(cells, {
      swipe: {
        fromBlockId: "top-left",
        toBlockId: "top-right",
        progress: 0.35,
      },
    });
    expect(rects.map((r) => [r.blockId, r.activeOpacity])).toEqual([
      ["top-left", 0.65],
      ["top-right", 0.35],
      ["bottom", 0],
    ]);
  });

  test("keeps activeOpacity at 1 on edge rubber-band swipe when toBlockId is null", () => {
    const rects = computeMinimapRects(cells, {
      swipe: { fromBlockId: "top-left", toBlockId: null, progress: 0 },
    });
    expect(rects.map((r) => [r.blockId, r.activeOpacity])).toEqual([
      ["top-left", 1],
      ["top-right", 0],
      ["bottom", 0],
    ]);
  });
});
