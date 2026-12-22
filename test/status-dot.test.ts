import { describe, expect, test } from "bun:test";
import { dotStatusOf, worstDotStatus } from "../web/src/core/status-dot";

describe("dotStatusOf", () => {
  test("keeps blocked, error, and done statuses", () => {
    expect(dotStatusOf({ status: "blocked" })?.status).toBe("blocked");
    expect(dotStatusOf({ status: "error" })?.status).toBe("error");
    expect(dotStatusOf({ status: "done" })?.status).toBe("done");
  });

  test("returns null for working, idle, and empty statuses", () => {
    expect(dotStatusOf({ status: "working" })).toBeNull();
    expect(dotStatusOf({ status: "idle" })).toBeNull();
    expect(dotStatusOf(null)).toBeNull();
    expect(dotStatusOf(undefined)).toBeNull();
  });
});

describe("worstDotStatus", () => {
  test("prioritizes blocked over error over done and ignores working/idle", () => {
    expect(
      worstDotStatus([
        { status: "working" },
        { status: "done" },
        { status: "idle" },
      ])?.status,
    ).toBe("done");
    expect(
      worstDotStatus([
        { status: "done" },
        { status: "error" },
        { status: "working" },
      ])?.status,
    ).toBe("error");
    expect(
      worstDotStatus([
        { status: "error" },
        { status: "blocked" },
        { status: "done" },
      ])?.status,
    ).toBe("blocked");
  });

  test("returns null when only working, idle, or empty statuses are present", () => {
    expect(
      worstDotStatus([{ status: "working" }, { status: "idle" }, null]),
    ).toBeNull();
    expect(worstDotStatus([])).toBeNull();
  });
});
