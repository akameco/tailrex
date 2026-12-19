import { describe, expect, test } from "bun:test";
import { dropIndex, moveItem, shiftDirection } from "../web/src/core/reorder";

const MIDS = [20, 60, 100, 140];

describe("dropIndex", () => {
  test("stays in place until the center passes a neighbor's middle", () => {
    expect(dropIndex(MIDS, 1, 60)).toBe(1);
    expect(dropIndex(MIDS, 1, 99)).toBe(1);
    expect(dropIndex(MIDS, 1, 21)).toBe(1);
  });

  test("moves down and up past neighbors", () => {
    expect(dropIndex(MIDS, 1, 101)).toBe(2);
    expect(dropIndex(MIDS, 1, 500)).toBe(3);
    expect(dropIndex(MIDS, 2, 19)).toBe(0);
    expect(dropIndex(MIDS, 3, 61)).toBe(2);
  });
});

describe("shiftDirection", () => {
  test("rows between the origin and the target make room", () => {
    expect([0, 1, 2, 3].map((i) => shiftDirection(i, 0, 2))).toEqual([
      0, -1, -1, 0,
    ]);
    expect([0, 1, 2, 3].map((i) => shiftDirection(i, 3, 1))).toEqual([
      0, 1, 1, 0,
    ]);
    expect([0, 1, 2, 3].map((i) => shiftDirection(i, 2, 2))).toEqual([
      0, 0, 0, 0,
    ]);
  });
});

describe("moveItem", () => {
  test("moves an item without mutating the source", () => {
    const items = ["a", "b", "c", "d"];
    expect(moveItem(items, 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(items, 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(moveItem(items, 1, 1)).toEqual(items);
    expect(items).toEqual(["a", "b", "c", "d"]);
  });
});
