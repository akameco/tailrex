import { describe, expect, test } from "bun:test";
import {
  groupByStatus,
  timeAgo,
  type ListedPane,
} from "../web/src/core/status-list";

const pane = (
  blockId: string,
  status: string,
  updatedAt?: string,
): ListedPane => ({
  sessionId: "s",
  sessionLabel: "session",
  windowId: "w",
  blockId,
  title: blockId,
  status: { status, updatedAt },
});

describe("groupByStatus", () => {
  test("orders groups by urgency and drops states it does not list", () => {
    const groups = groupByStatus([
      pane("a", "done"),
      pane("b", "working"),
      pane("c", "blocked"),
      pane("d", "idle"),
    ]);
    expect(groups.map((group) => group.status)).toEqual([
      "blocked",
      "working",
      "done",
    ]);
  });

  test("puts the most recently updated pane first", () => {
    const [done] = groupByStatus([
      pane("old", "done", "2026-12-15T09:00:00Z"),
      pane("new", "done", "2026-12-15T11:00:00Z"),
      pane("unknown", "done"),
    ]);
    expect(done!.panes.map((p) => p.blockId)).toEqual([
      "new",
      "old",
      "unknown",
    ]);
  });

  test("lists seen done panes after the unseen ones", () => {
    const seen = (blockId: string, updatedAt: string) => ({
      ...pane(blockId, "done", updatedAt),
      seen: true,
    });
    const [done] = groupByStatus([
      seen("seen-new", "2026-12-15T12:00:00Z"),
      pane("unseen-old", "done", "2026-12-15T09:00:00Z"),
      seen("seen-old", "2026-12-15T08:00:00Z"),
      pane("unseen-new", "done", "2026-12-15T11:00:00Z"),
    ]);
    expect(done!.panes.map((p) => p.blockId)).toEqual([
      "unseen-new",
      "unseen-old",
      "seen-new",
      "seen-old",
    ]);
  });
});

describe("timeAgo", () => {
  const now = Date.parse("2026-12-15T12:00:00Z");
  test.each([
    ["2026-12-15T11:59:30Z", "now"],
    ["2026-12-15T11:51:00Z", "9m"],
    ["2026-12-14T16:00:00Z", "20h"],
    ["2026-12-13T12:00:00Z", "2d"],
  ])("%s is shown as %s", (iso, label) =>
    expect(timeAgo(iso, now, "now")).toBe(label),
  );

  test("an unknown time shows nothing", () =>
    expect(timeAgo(undefined, now, "now")).toBe(""));
});
