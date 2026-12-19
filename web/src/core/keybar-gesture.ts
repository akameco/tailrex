export const DEFAULT_TEXT_KEYS = ["/", "@", "-", "_"] as const;
export const FLICK_UP_THRESHOLD_PX = 22;
export const SWIPE_PAGE_THRESHOLD_PX = 28;
export const SWIPE_AXIS_RATIO = 1.4;
export const TRACKPAD_ACTIVATION_PX = 10;
export const TRACKPAD_STEP_X_PX = 16;
export const TRACKPAD_STEP_Y_PX = 18;
export const PAGE_SWIPE_COMMIT_RATIO = 0.22;
export const PAGE_SWIPE_COMMIT_VELOCITY = 0.35;

const ORTHOGONAL_DAMPING = 0.35;
const RUBBER_BAND_FACTOR = 0.28;

export type KeyGestureKind = "tap" | "flick-up" | "page-swipe";

export function classifyKeyGesture(
  dx: number,
  dy: number,
  allowFlickUp: boolean,
): KeyGestureKind {
  if (
    Math.abs(dx) >= SWIPE_PAGE_THRESHOLD_PX &&
    Math.abs(dx) > Math.abs(dy) * SWIPE_AXIS_RATIO
  ) {
    return "page-swipe";
  }
  if (
    allowFlickUp &&
    dy <= -FLICK_UP_THRESHOLD_PX &&
    Math.abs(dy) >= Math.abs(dx) * 0.9
  ) {
    return "flick-up";
  }
  return "tap";
}

export type ArrowKey = "arrow_up" | "arrow_down" | "arrow_left" | "arrow_right";

export type TrackpadState = {
  active: boolean;
  originX: number;
  originY: number;
  remX: number;
  remY: number;
};

export const createTrackpadState = (x: number, y: number): TrackpadState => ({
  active: false,
  originX: x,
  originY: y,
  remX: 0,
  remY: 0,
});

export function stepTrackpad(
  state: TrackpadState,
  x: number,
  y: number,
): { state: TrackpadState; keys: ArrowKey[]; lastDirection: ArrowKey | null } {
  const dx = x - state.originX;
  const dy = y - state.originY;
  if (!state.active && Math.hypot(dx, dy) < TRACKPAD_ACTIVATION_PX) {
    return { state, keys: [], lastDirection: null };
  }

  let remX = state.remX + dx;
  let remY = state.remY + dy;
  const keys: ArrowKey[] = [];
  let lastDirection: ArrowKey | null = null;

  while (
    Math.abs(remX) >= TRACKPAD_STEP_X_PX ||
    Math.abs(remY) >= TRACKPAD_STEP_Y_PX
  ) {
    const ratioX = Math.abs(remX) / TRACKPAD_STEP_X_PX;
    const ratioY = Math.abs(remY) / TRACKPAD_STEP_Y_PX;
    if (ratioX >= ratioY) {
      const key: ArrowKey = remX > 0 ? "arrow_right" : "arrow_left";
      remX -= Math.sign(remX) * TRACKPAD_STEP_X_PX;
      remY *= ORTHOGONAL_DAMPING;
      keys.push(key);
      lastDirection = key;
    } else {
      const key: ArrowKey = remY > 0 ? "arrow_down" : "arrow_up";
      remY -= Math.sign(remY) * TRACKPAD_STEP_Y_PX;
      remX *= ORTHOGONAL_DAMPING;
      keys.push(key);
      lastDirection = key;
    }
  }

  return {
    state: { active: true, originX: x, originY: y, remX, remY },
    keys,
    lastDirection,
  };
}

export function rubberBandOffset(
  dx: number,
  page: 0 | 1,
  pageCount = 2,
): number {
  if ((page === 0 && dx > 0) || (page === pageCount - 1 && dx < 0)) {
    return dx * RUBBER_BAND_FACTOR;
  }
  return dx;
}

export function resolvePageSwipe(
  page: 0 | 1,
  dx: number,
  velocityX: number,
  width: number,
): 0 | 1 {
  const threshold = Math.max(1, width) * PAGE_SWIPE_COMMIT_RATIO;
  if (
    page === 0 &&
    (dx <= -threshold || velocityX <= -PAGE_SWIPE_COMMIT_VELOCITY)
  )
    return 1;
  if (
    page === 1 &&
    (dx >= threshold || velocityX >= PAGE_SWIPE_COMMIT_VELOCITY)
  )
    return 0;
  return page;
}

export function resolveTextKeys(
  saved: readonly string[] | null | undefined,
): [string, string, string, string] {
  return [
    saved?.[0] || DEFAULT_TEXT_KEYS[0],
    saved?.[1] || DEFAULT_TEXT_KEYS[1],
    saved?.[2] || DEFAULT_TEXT_KEYS[2],
    saved?.[3] || DEFAULT_TEXT_KEYS[3],
  ];
}
