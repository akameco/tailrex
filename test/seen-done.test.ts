import { describe, expect, test } from "bun:test";
import {
  SEEN_DONE_LIMIT,
  applySeenMark,
  marksOf,
  seenMapOf,
} from "../web/src/core/seen-done";

const T1 = "2026-12-18T01:00:00Z";
const T2 = "2026-12-18T02:00:00Z";
const stamp = (minute: number) =>
  new Date(Date.UTC(2026, 11, 18, 0, minute)).toISOString();

describe("local seen marks", () => {
  test("a newer completion replaces an older one, never the reverse", () => {
    const seen = new Map<string, string>();
    expect(applySeenMark(seen, { blockId: "a", updatedAt: T1 })).toBe(true);
    expect(applySeenMark(seen, { blockId: "a", updatedAt: T1 })).toBe(false);
    expect(applySeenMark(seen, { blockId: "a", updatedAt: T2 })).toBe(true);
    expect(applySeenMark(seen, { blockId: "a", updatedAt: T1 })).toBe(false);
    expect(seen.get("a")).toBe(T2);
  });

  test("past the limit, the oldest dated mark is dropped regardless of arrival order", () => {
    const seen = new Map<string, string>();
    applySeenMark(seen, {
      blockId: "newest",
      updatedAt: stamp(SEEN_DONE_LIMIT + 5),
    });
    applySeenMark(seen, { blockId: "oldest", updatedAt: stamp(0) });
    for (let i = 1; i < SEEN_DONE_LIMIT; i++)
      applySeenMark(seen, { blockId: `b${i}`, updatedAt: stamp(i) });

    expect(seen.size).toBe(SEEN_DONE_LIMIT);
    expect(seen.has("oldest")).toBe(false);
    expect(seen.has("newest")).toBe(true);

    // An ancient mark past the limit self-evicts instead of displacing newer marks.
    expect(
      applySeenMark(seen, {
        blockId: "ancient",
        updatedAt: "2020-01-01T00:00:00Z",
      }),
    ).toBe(false);
    expect(seen.has("ancient")).toBe(false);
    expect(seen.has("b1")).toBe(true);
  });

  test("undated marks are kept past the limit and all-undated maps still stay bounded", () => {
    const seen = new Map<string, string>();
    for (let i = 0; i < SEEN_DONE_LIMIT; i++)
      applySeenMark(seen, { blockId: `b${i}`, updatedAt: stamp(i) });
    expect(applySeenMark(seen, { blockId: "undated", updatedAt: "" })).toBe(
      true,
    );
    expect(seen.has("undated")).toBe(true);
    expect(seen.has("b0")).toBe(false);
    expect(seen.size).toBe(SEEN_DONE_LIMIT);

    const allUndated = new Map<string, string>();
    for (let i = 0; i <= SEEN_DONE_LIMIT + 5; i++)
      applySeenMark(allUndated, { blockId: `u${i}`, updatedAt: "" });
    expect(allUndated.size).toBe(SEEN_DONE_LIMIT);
    expect(marksOf(allUndated)).toHaveLength(SEEN_DONE_LIMIT);
  });

  test("stored marks are validated and capped when loaded", () => {
    const stored = Object.fromEntries(
      Array.from({ length: SEEN_DONE_LIMIT + 50 }, (_, i) => [`b${i}`, T1]),
    );
    expect(
      seenMapOf({
        ...stored,
        "": T1,
        ["x".repeat(200)]: T1,
        bad: 1,
        long: "y".repeat(100),
      }).size,
    ).toBe(SEEN_DONE_LIMIT);
    expect([...seenMapOf({ a: T1, bad: 1, "": T1 })]).toEqual([["a", T1]]);
    expect(seenMapOf(null).size).toBe(0);
    expect(seenMapOf([T1]).size).toBe(0);
  });
});
