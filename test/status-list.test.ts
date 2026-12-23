import { describe, expect, test } from "bun:test";
import { isReporterRunning } from "../web/src/core/model";
import { pickIdle } from "../web/src/store";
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
      pane("d", "unknown"),
    ]);
    expect(groups.map((group) => group.status)).toEqual([
      "blocked",
      "working",
      "done",
    ]);
  });

  test("lists idle panes with the done ones, as Rex does", () => {
    const groups = groupByStatus([
      { ...pane("idle", "idle", "2026-12-15T11:00:00Z"), seen: true },
      pane("done", "done", "2026-12-15T09:00:00Z"),
    ]);
    expect(groups.map((group) => group.status)).toEqual(["done"]);
    expect(groups[0]!.panes.map((p) => p.blockId)).toEqual(["done", "idle"]);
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

describe("idle programs", () => {
  const agent = { pid: 10, name: "claude" };
  const shell = { pid: 1, name: "zsh" };
  const idle = pickIdle([{ state: "idle", app: "claude-code", owner: agent }])!;

  test("a pane is idle only when none of its records is active", () => {
    expect(idle).toMatchObject({ status: "idle", ownerPid: 10 });
    expect(pickIdle([{ state: "idle" }, { state: "working" }])).toBeNull();
    expect(pickIdle([])).toBeNull();
  });

  test("the reporter is running while the pane still has its process", () => {
    expect(isReporterRunning(idle, { foreground: agent })).toBe(true);
    expect(
      isReporterRunning(idle, {
        foreground: { pid: 11, name: "git" },
        ancestors: [agent, shell],
      }),
    ).toBe(true);
  });

  test("a record left behind by an exited program is not running", () => {
    expect(isReporterRunning(idle, { foreground: shell })).toBe(false);
    expect(isReporterRunning(idle, undefined)).toBe(false);
  });

  test("a record without a known owner counts as running", () =>
    expect(isReporterRunning({ status: "idle" }, undefined)).toBe(true));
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
