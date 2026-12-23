import { describe, expect, test } from "bun:test";
import {
  lockSheetDrag,
  sheetOffset,
  shouldDismissSheet,
} from "../web/src/core/sheet-drag";

describe("starting a sheet drag", () => {
  const start = { dx: 0, dy: 12, isScrolledToTop: true, slopPx: 6 };

  test("a downward pull at the top moves the sheet", () => {
    expect(lockSheetDrag(start)).toBe("drag");
  });
  test("a tap that wobbles stays a tap", () => {
    expect(lockSheetDrag({ ...start, dy: 3 })).toBe("wait");
  });
  test("a scrolled list scrolls back instead", () => {
    expect(lockSheetDrag({ ...start, isScrolledToTop: false })).toBe("ignore");
  });
  test("upward and sideways moves are left to the list and the switches", () => {
    expect(lockSheetDrag({ ...start, dy: -12 })).toBe("ignore");
    expect(lockSheetDrag({ ...start, dx: 20 })).toBe("ignore");
  });
});

test("the sheet follows the finger down but never lifts off the bottom", () => {
  expect(sheetOffset(80)).toBe(80);
  expect(sheetOffset(-100)).toBe(0);
});

describe("releasing the sheet", () => {
  const release = { dy: 60, velocityPxPerMs: 0, sheetHeight: 600 };

  test("a short, slow pull springs back", () => {
    expect(shouldDismissSheet(release)).toBe(false);
  });
  test("a long pull or a flick closes it", () => {
    expect(shouldDismissSheet({ ...release, dy: 200 })).toBe(true);
    expect(shouldDismissSheet({ ...release, velocityPxPerMs: 0.8 })).toBe(true);
  });
  test("flicking back up keeps it open even after a long pull", () => {
    expect(
      shouldDismissSheet({ ...release, dy: 300, velocityPxPerMs: -0.8 }),
    ).toBe(false);
  });
});
