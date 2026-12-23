import { describe, expect, test } from "bun:test";
import {
  FS_OPEN_FOLLOW_WINDOW_MS,
  createPendingFsOpen,
  isFsOpenTrigger,
  resolvePendingFsOpen,
} from "../web/src/core/fs-open-focus";
import type { WindowView } from "../web/src/core/model";

const keyInput = (key: string, mods = "") => ({
  kind: "key" as const,
  key: { key, mods, text: "", unshifted_codepoint: 0 },
});

function makeWindow(
  blockIds: string[],
  focusedBlockId?: string,
  windowId = "w1",
): WindowView {
  return {
    window_id: windowId,
    focused_block_id: focusedBlockId,
    layers: [
      {
        layer_id: "l1",
        kind: "tiled",
        blocks: blockIds.map((block_id) => ({ block_id })),
      },
    ],
  };
}

describe("isFsOpenTrigger", () => {
  test("matches plain enter keys and newline text", () => {
    expect(isFsOpenTrigger(keyInput("enter"))).toBe(true);
    expect(isFsOpenTrigger(keyInput("numpad_enter"))).toBe(true);
    expect(isFsOpenTrigger({ kind: "text", text: "\r" })).toBe(true);
    expect(isFsOpenTrigger({ kind: "text", text: "\n" })).toBe(true);
  });

  test("ignores modified enter, navigation, letters, and paste", () => {
    expect(isFsOpenTrigger(keyInput("enter", "shift"))).toBe(false);
    expect(isFsOpenTrigger(keyInput("enter", "ctrl"))).toBe(false);
    expect(isFsOpenTrigger(keyInput("numpad_enter", "alt"))).toBe(false);
    expect(isFsOpenTrigger(keyInput("arrow_down"))).toBe(false);
    expect(isFsOpenTrigger({ kind: "text", text: "a" })).toBe(false);
    expect(isFsOpenTrigger({ kind: "text", text: "a\n" })).toBe(false);
    expect(isFsOpenTrigger({ kind: "paste", text: "\n" })).toBe(false);
  });
});

describe("resolvePendingFsOpen", () => {
  const current = { sessionId: "s1", windowId: "w1", blockId: "fs1" };

  test("returns null target when nothing is pending", () => {
    expect(
      resolvePendingFsOpen(null, {
        current,
        window: makeWindow(["fs1", "v1"], "v1"),
        now: 1000,
      }),
    ).toEqual({ nextPending: null, targetBlockId: null });
  });

  test("resolves to a newly created block and consumes pending state", () => {
    const pending = createPendingFsOpen({
      ...current,
      openerBlockId: current.blockId,
      window: makeWindow(["fs1"], "fs1"),
      now: 1000,
    });
    expect(
      resolvePendingFsOpen(pending, {
        current,
        window: makeWindow(["fs1", "v1"], "v1"),
        now: 1200,
      }),
    ).toEqual({ nextPending: null, targetBlockId: "v1" });
  });

  test("prefers window.focused_block_id when multiple new blocks appear", () => {
    const pending = createPendingFsOpen({
      ...current,
      openerBlockId: current.blockId,
      window: makeWindow(["fs1"], "fs1"),
      now: 1000,
    });
    expect(
      resolvePendingFsOpen(pending, {
        current,
        window: makeWindow(["fs1", "v1", "v2"], "v2"),
        now: 1200,
      }),
    ).toEqual({ nextPending: null, targetBlockId: "v2" });
  });

  test("detects a newly created block even when another block was initially focused", () => {
    const pending = createPendingFsOpen({
      ...current,
      openerBlockId: current.blockId,
      window: makeWindow(["fs1", "shell1"], "shell1"),
      now: 1000,
    });
    expect(
      resolvePendingFsOpen(pending, {
        current,
        window: makeWindow(["fs1", "shell1", "v1"], "shell1"),
        now: 1200,
      }),
    ).toEqual({ nextPending: null, targetBlockId: "v1" });
  });

  test("falls back to focus change when an existing block is reused", () => {
    const pending = createPendingFsOpen({
      ...current,
      openerBlockId: current.blockId,
      window: makeWindow(["fs1", "v1"], "fs1"),
      now: 1000,
    });
    expect(
      resolvePendingFsOpen(pending, {
        current,
        window: makeWindow(["fs1", "v1"], "v1"),
        now: 1200,
      }),
    ).toEqual({ nextPending: null, targetBlockId: "v1" });
  });

  test("keeps pending state across intermediate events with no new block or focus change", () => {
    const pending = createPendingFsOpen({
      ...current,
      openerBlockId: current.blockId,
      window: makeWindow(["fs1", "v1"], "fs1"),
      now: 1000,
    });
    expect(
      resolvePendingFsOpen(pending, {
        current,
        window: makeWindow(["fs1", "v1"], "fs1"),
        now: 1200,
      }),
    ).toEqual({ nextPending: pending, targetBlockId: null });
  });

  test("clears pending state when expired", () => {
    const pending = createPendingFsOpen({
      ...current,
      openerBlockId: current.blockId,
      window: makeWindow(["fs1"], "fs1"),
      now: 1000,
    });
    expect(
      resolvePendingFsOpen(pending, {
        current,
        window: makeWindow(["fs1", "v1"], "v1"),
        now: 1000 + FS_OPEN_FOLLOW_WINDOW_MS + 1,
      }),
    ).toEqual({ nextPending: null, targetBlockId: null });
  });

  test("clears pending state when current moved to another session, window, or block", () => {
    const pending = createPendingFsOpen({
      ...current,
      openerBlockId: current.blockId,
      window: makeWindow(["fs1"], "fs1"),
      now: 1000,
    });
    const nextWindow = makeWindow(["fs1", "v1"], "v1");
    expect(
      resolvePendingFsOpen(pending, {
        current: { ...current, sessionId: "s2" },
        window: nextWindow,
        now: 1100,
      }),
    ).toEqual({ nextPending: null, targetBlockId: null });
    expect(
      resolvePendingFsOpen(pending, {
        current: { ...current, windowId: "w2" },
        window: makeWindow(["fs1", "v1"], "v1", "w2"),
        now: 1100,
      }),
    ).toEqual({ nextPending: null, targetBlockId: null });
    expect(
      resolvePendingFsOpen(pending, {
        current: { ...current, blockId: "other" },
        window: nextWindow,
        now: 1100,
      }),
    ).toEqual({ nextPending: null, targetBlockId: null });
  });
});
