import { describe, expect, test } from "bun:test";
import {
  classifyKeyGesture,
  createTrackpadState,
  DEFAULT_TEXT_KEYS,
  FLICK_UP_THRESHOLD_PX,
  PAGE_SWIPE_COMMIT_VELOCITY,
  resolvePageSwipe,
  resolveTextKeys,
  rubberBandOffset,
  stepTrackpad,
  SWIPE_PAGE_THRESHOLD_PX,
  TRACKPAD_ACTIVATION_PX,
  TRACKPAD_STEP_X_PX,
  TRACKPAD_STEP_Y_PX,
} from "../web/src/core/keybar-gesture";

describe("classifyKeyGesture", () => {
  test("treats small movements as tap", () => {
    expect(classifyKeyGesture(0, 0, true)).toBe("tap");
    expect(classifyKeyGesture(8, -10, true)).toBe("tap");
    expect(classifyKeyGesture(SWIPE_PAGE_THRESHOLD_PX - 1, 0, true)).toBe(
      "tap",
    );
    expect(classifyKeyGesture(0, -(FLICK_UP_THRESHOLD_PX - 1), true)).toBe(
      "tap",
    );
  });

  test("detects upward flick only when allowed and dominant", () => {
    expect(classifyKeyGesture(0, -FLICK_UP_THRESHOLD_PX, true)).toBe(
      "flick-up",
    );
    expect(classifyKeyGesture(10, -24, true)).toBe("flick-up");
    expect(classifyKeyGesture(0, -FLICK_UP_THRESHOLD_PX, false)).toBe("tap");
    expect(classifyKeyGesture(0, FLICK_UP_THRESHOLD_PX, true)).toBe("tap");
    expect(classifyKeyGesture(26, -22, true)).toBe("tap");
  });

  test("detects horizontal page swipe across keys", () => {
    expect(classifyKeyGesture(-SWIPE_PAGE_THRESHOLD_PX, 4, true)).toBe(
      "page-swipe",
    );
    expect(classifyKeyGesture(SWIPE_PAGE_THRESHOLD_PX, -6, false)).toBe(
      "page-swipe",
    );
    expect(classifyKeyGesture(30, -25, true)).toBe("tap");
  });
});

describe("trackpad cursor gesture", () => {
  test("stays inactive within dead zone and activates once threshold is reached", () => {
    const start = createTrackpadState(100, 200);
    const small = stepTrackpad(start, 100 + TRACKPAD_ACTIVATION_PX - 2, 200);
    expect(small.state.active).toBe(false);
    expect(small.keys).toEqual([]);
    expect(small.lastDirection).toBeNull();

    const entered = stepTrackpad(
      small.state,
      100 + TRACKPAD_STEP_X_PX + 2,
      201,
    );
    expect(entered.state.active).toBe(true);
    expect(entered.keys).toEqual(["arrow_right"]);
    expect(entered.lastDirection).toBe("arrow_right");
  });

  test("emits multiple steps and carries remainder across moves", () => {
    let state = createTrackpadState(0, 0);
    let step = stepTrackpad(state, -(TRACKPAD_STEP_X_PX * 2 + 5), 1);
    expect(step.keys).toEqual(["arrow_left", "arrow_left"]);
    expect(step.lastDirection).toBe("arrow_left");
    state = step.state;

    // Remaining -5px plus another -12px crosses -16px threshold
    step = stepTrackpad(state, -(TRACKPAD_STEP_X_PX * 2 + 17), 1);
    expect(step.keys).toEqual(["arrow_left"]);
    expect(step.lastDirection).toBe("arrow_left");
  });

  test("emits vertical cursor steps in both directions", () => {
    let state = createTrackpadState(50, 50);
    const up = stepTrackpad(state, 51, 50 - TRACKPAD_STEP_Y_PX);
    expect(up.keys).toEqual(["arrow_up"]);
    expect(up.lastDirection).toBe("arrow_up");
    state = up.state;

    const down = stepTrackpad(state, 51, 50 + TRACKPAD_STEP_Y_PX);
    expect(down.keys).toEqual(["arrow_down", "arrow_down"]);
    expect(down.lastDirection).toBe("arrow_down");
  });
});

describe("page swipe helpers", () => {
  test("applies rubber-band damping only at outer edges", () => {
    expect(rubberBandOffset(40, 0)).toBeCloseTo(11.2, 5);
    expect(rubberBandOffset(-40, 0)).toBe(-40);
    expect(rubberBandOffset(-40, 1)).toBeCloseTo(-11.2, 5);
    expect(rubberBandOffset(40, 1)).toBe(40);
  });

  test("resolves target page by distance ratio or swipe velocity", () => {
    expect(resolvePageSwipe(0, -100, 0, 360)).toBe(1);
    expect(resolvePageSwipe(0, -20, -PAGE_SWIPE_COMMIT_VELOCITY, 360)).toBe(1);
    expect(resolvePageSwipe(0, -20, -0.05, 360)).toBe(0);

    expect(resolvePageSwipe(1, 100, 0, 360)).toBe(0);
    expect(resolvePageSwipe(1, 20, PAGE_SWIPE_COMMIT_VELOCITY, 360)).toBe(0);
    expect(resolvePageSwipe(1, 20, 0.05, 360)).toBe(1);
  });
});

describe("resolveTextKeys", () => {
  test("defaults to slash, at-sign, dash, underscore and fills missing slots", () => {
    expect(resolveTextKeys(null)).toEqual([...DEFAULT_TEXT_KEYS]);
    expect(resolveTextKeys([])).toEqual(["/", "@", "-", "_"]);
    expect(resolveTextKeys(["~"])).toEqual(["~", "@", "-", "_"]);
    expect(resolveTextKeys(["~", "#"])).toEqual(["~", "#", "-", "_"]);
    expect(resolveTextKeys(["", "#"])).toEqual(["/", "#", "-", "_"]);
    expect(resolveTextKeys(["~", "#", "+", "="])).toEqual(["~", "#", "+", "="]);
  });
});
