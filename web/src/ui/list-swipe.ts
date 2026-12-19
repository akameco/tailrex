import { app } from "../app";
import {
  decidePaneReturnSwipe,
  listProgressDuringPaneReturn,
  lockPaneReturnSwipe,
  SWIPE_EDGE_GUARD_PX,
} from "../core/pane-transition";
import { $ } from "../dom";
import {
  finishSidebarSwipe,
  isMobileSidebarOpen,
  setSidebarSwipeProgress,
} from "./layout";

const AXIS_LOCK_SLOP_PX = 10;
const VELOCITY_SMOOTHING = 0.6;

type ReturnSwipe = {
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastTime: number;
  velocityX: number;
  width: number;
  swiping: boolean;
};

let swipe: ReturnSwipe | null = null;

const startsAtRightEdge = (x: number) => x > innerWidth - SWIPE_EDGE_GUARD_PX;

function onPointerDown(e: PointerEvent) {
  swipe = null;
  if (e.pointerType !== "touch" || !e.isPrimary) return;
  if (!isMobileSidebarOpen() || !app.current || startsAtRightEdge(e.clientX))
    return;
  swipe = {
    pointerId: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    lastX: e.clientX,
    lastTime: e.timeStamp,
    velocityX: 0,
    width: Math.max(1, innerWidth),
    swiping: false,
  };
}

function onPointerMove(e: PointerEvent) {
  const s = swipe;
  if (!s || s.pointerId !== e.pointerId) return;
  const dx = e.clientX - s.startX;
  if (!s.swiping) {
    const start = lockPaneReturnSwipe(
      dx,
      e.clientY - s.startY,
      AXIS_LOCK_SLOP_PX,
    );
    if (start === "wait") return;
    if (start === "ignore") {
      swipe = null;
      return;
    }
    s.swiping = true;
    $("#sidebar").setPointerCapture(e.pointerId);
  }
  const dt = Math.max(1, e.timeStamp - s.lastTime);
  s.velocityX =
    s.velocityX * VELOCITY_SMOOTHING +
    ((e.clientX - s.lastX) / dt) * (1 - VELOCITY_SMOOTHING);
  s.lastX = e.clientX;
  s.lastTime = e.timeStamp;
  setSidebarSwipeProgress(listProgressDuringPaneReturn(dx, s.width));
}

function onPointerUp(e: PointerEvent) {
  const s = swipe;
  if (!s || s.pointerId !== e.pointerId) return;
  swipe = null;
  if (!s.swiping) return;
  const dx = e.clientX - s.startX;
  const backToPane = decidePaneReturnSwipe(dx, s.velocityX, s.width) === "pane";
  finishSidebarSwipe(!backToPane, listProgressDuringPaneReturn(dx, s.width));
}

function onPointerCancel(e: PointerEvent) {
  const s = swipe;
  if (!s || s.pointerId !== e.pointerId) return;
  swipe = null;
  if (s.swiping)
    finishSidebarSwipe(
      true,
      listProgressDuringPaneReturn(s.lastX - s.startX, s.width),
    );
}

export function setUpListSwipeBack() {
  const sidebar = $("#sidebar");
  sidebar.addEventListener("pointerdown", onPointerDown, { passive: true });
  sidebar.addEventListener("pointermove", onPointerMove, { passive: true });
  sidebar.addEventListener("pointerup", onPointerUp);
  sidebar.addEventListener("pointercancel", onPointerCancel);
}
