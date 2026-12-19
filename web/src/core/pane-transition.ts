import { orderedBlocks, type PaneTarget, type SessionEntry } from "./model";

export const PANE_TRANSITION_MS = 300;
export const PANE_TRANSITION_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
export const PANE_PARALLAX_RATIO = 0.28;
export const PANE_DIM_OPACITY = 0.28;
export const SIDEBAR_PARALLAX_PCT = 30;
export const MAX_CACHED_PANES = 6;
export const MOBILE_MAX_CACHED_PANES = 4;
export const SWIPE_COMMIT_RATIO = 0.25;
export const SWIPE_COMMIT_VELOCITY = 0.35;
export const SWIPE_EDGE_GUARD_PX = 20;
export const SWIPE_AXIS_LOCK_RATIO = 1.4;

export type TransitionDirection = "forward" | "backward" | "none";
export type SwipeDecision = "prev" | "next" | "cancel";
export type ListSwipeDecision = "list" | "cancel";
export type PaneReturnSwipeDecision = "pane" | "cancel";
export type PaneReturnSwipeStart = "wait" | "swipe" | "ignore";

export const paneKey = (sessionId: string, blockId: string): string =>
  `${sessionId}:${blockId}`;

function directionByIndex(
  prevIndex: number,
  nextIndex: number,
): TransitionDirection {
  if (prevIndex >= 0 && nextIndex >= 0 && prevIndex !== nextIndex) {
    return nextIndex > prevIndex ? "forward" : "backward";
  }
  return "forward";
}

export function computeTransitionDirection(
  prev: PaneTarget | null,
  next: PaneTarget | null,
  sessions: SessionEntry[],
): TransitionDirection {
  if (!prev || !next) return "none";
  if (prev.sessionId === next.sessionId && prev.blockId === next.blockId)
    return "none";

  if (prev.sessionId === next.sessionId) {
    const session = sessions.find((s) => s.session_id === next.sessionId);
    const windows = session?.view?.windows ?? [];
    if (prev.windowId === next.windowId) {
      const window = windows.find((w) => w.window_id === next.windowId);
      const blocks = window ? orderedBlocks(window) : [];
      return directionByIndex(
        blocks.findIndex((b) => b.block_id === prev.blockId),
        blocks.findIndex((b) => b.block_id === next.blockId),
      );
    }
    return directionByIndex(
      windows.findIndex((w) => w.window_id === prev.windowId),
      windows.findIndex((w) => w.window_id === next.windowId),
    );
  }

  return directionByIndex(
    sessions.findIndex((s) => s.session_id === prev.sessionId),
    sessions.findIndex((s) => s.session_id === next.sessionId),
  );
}

export function adjacentBlockId(
  current: PaneTarget | null,
  sessions: SessionEntry[],
  delta: -1 | 1,
): string | null {
  if (!current) return null;
  const session = sessions.find((s) => s.session_id === current.sessionId);
  const window = session?.view?.windows.find(
    (w) => w.window_id === current.windowId,
  );
  if (!window) return null;
  const blocks = orderedBlocks(window);
  const idx = blocks.findIndex((b) => b.block_id === current.blockId);
  if (idx < 0) return null;
  return blocks[idx + delta]?.block_id ?? null;
}

export function pickWarmTargets(
  current: PaneTarget | null,
  sessions: SessionEntry[],
  maxCount = MAX_CACHED_PANES,
): PaneTarget[] {
  const limit = Math.max(0, maxCount - 1);
  if (!current || limit === 0) return [];
  const session = sessions.find((s) => s.session_id === current.sessionId);
  const window = session?.view?.windows.find(
    (w) => w.window_id === current.windowId,
  );
  if (!window) return [];
  const blocks = orderedBlocks(window);
  const idx = blocks.findIndex((b) => b.block_id === current.blockId);
  if (idx < 0) return [];

  const targets: PaneTarget[] = [];
  for (
    let offset = 1;
    offset < blocks.length && targets.length < limit;
    offset++
  ) {
    const right = blocks[idx + offset];
    if (right)
      targets.push({
        sessionId: current.sessionId,
        windowId: current.windowId,
        blockId: right.block_id,
      });
    if (targets.length >= limit) break;
    const left = blocks[idx - offset];
    if (left)
      targets.push({
        sessionId: current.sessionId,
        windowId: current.windowId,
        blockId: left.block_id,
      });
  }
  return targets;
}

export function selectEvictions(
  lruKeys: readonly string[],
  protectedKeys: ReadonlySet<string>,
  maxCount = MAX_CACHED_PANES,
): string[] {
  const excess = lruKeys.length - Math.max(1, maxCount);
  if (excess <= 0) return [];

  const evicted: string[] = [];
  for (const key of lruKeys) {
    if (evicted.length >= excess) break;
    if (!protectedKeys.has(key)) evicted.push(key);
  }
  if (evicted.length >= excess) return evicted;

  const primaryProtected = protectedKeys.values().next().value;
  for (const key of lruKeys) {
    if (evicted.length >= excess) break;
    if (protectedKeys.has(key) && key !== primaryProtected) evicted.push(key);
  }
  return evicted;
}

export function rubberBandOffset(deltaPx: number, widthPx: number): number {
  const abs = Math.abs(deltaPx);
  const d = Math.max(1, widthPx);
  return Math.sign(deltaPx) * ((0.55 * abs * d) / (d + 0.55 * abs)) * 0.45;
}

export function decideSwipe(
  offsetPx: number,
  velocityPxPerMs: number,
  widthPx: number,
  hasPrev: boolean,
  hasNext: boolean,
): SwipeDecision {
  const threshold = Math.max(1, widthPx) * SWIPE_COMMIT_RATIO;
  if (
    offsetPx > 0 &&
    hasPrev &&
    (offsetPx >= threshold || velocityPxPerMs >= SWIPE_COMMIT_VELOCITY)
  ) {
    return "prev";
  }
  if (
    offsetPx < 0 &&
    hasNext &&
    (-offsetPx >= threshold || -velocityPxPerMs >= SWIPE_COMMIT_VELOCITY)
  ) {
    return "next";
  }
  return "cancel";
}

export function settleDurationMs(remainingRatio: number): number {
  const clamped = Math.max(0, Math.min(1, remainingRatio));
  return Math.round(
    Math.max(
      140,
      Math.min(
        PANE_TRANSITION_MS,
        PANE_TRANSITION_MS * (0.45 + 0.55 * clamped),
      ),
    ),
  );
}

export function decideListSwipe(
  offsetPx: number,
  velocityPxPerMs: number,
  widthPx: number,
): ListSwipeDecision {
  const threshold = Math.max(1, widthPx) * SWIPE_COMMIT_RATIO;
  if (
    offsetPx > 0 &&
    (offsetPx >= threshold || velocityPxPerMs >= SWIPE_COMMIT_VELOCITY)
  ) {
    return "list";
  }
  return "cancel";
}

export function lockPaneReturnSwipe(
  dx: number,
  dy: number,
  slopPx: number,
): PaneReturnSwipeStart {
  if (Math.hypot(dx, dy) < slopPx) return "wait";
  return dx < 0 && Math.abs(dx) > Math.abs(dy) * SWIPE_AXIS_LOCK_RATIO
    ? "swipe"
    : "ignore";
}

export function listProgressDuringPaneReturn(
  offsetPx: number,
  widthPx: number,
): number {
  return Math.min(1, Math.max(0, 1 + offsetPx / Math.max(1, widthPx)));
}

export function decidePaneReturnSwipe(
  offsetPx: number,
  velocityPxPerMs: number,
  widthPx: number,
): PaneReturnSwipeDecision {
  const threshold = Math.max(1, widthPx) * SWIPE_COMMIT_RATIO;
  if (
    offsetPx < 0 &&
    (-offsetPx >= threshold || -velocityPxPerMs >= SWIPE_COMMIT_VELOCITY)
  ) {
    return "pane";
  }
  return "cancel";
}

export function computeListSwipeFrame(progress: number): {
  progress: number;
  mainTranslatePct: number;
  sidebarTranslatePct: number;
  scrimOpacity: number;
} {
  const p = Math.min(1, Math.max(0, progress));
  return {
    progress: p,
    mainTranslatePct: p * 100,
    sidebarTranslatePct: -SIDEBAR_PARALLAX_PCT * (1 - p) || 0,
    scrimOpacity: 1 - p,
  };
}
