import { app } from "../app";
import {
  decidePaneReturnSwipe,
  listProgressDuringPaneReturn,
  lockPaneReturnSwipe,
  SWIPE_EDGE_GUARD_PX,
} from "../core/pane-transition";
import { $, tryCapturePointer, tryReleasePointer } from "../dom";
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
let suppressClick = false;
let clearSuppressClickTimer: ReturnType<typeof setTimeout> | undefined;

const startsAtRightEdge = (x: number) => x > innerWidth - SWIPE_EDGE_GUARD_PX;
const isEditableTarget = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest("input, textarea, select") !== null;

function clearSuppressClick() {
  clearTimeout(clearSuppressClickTimer);
  clearSuppressClickTimer = undefined;
  suppressClick = false;
}

function scheduleClearSuppressClick() {
  clearTimeout(clearSuppressClickTimer);
  clearSuppressClickTimer = setTimeout(() => {
    clearSuppressClickTimer = undefined;
    suppressClick = false;
  }, 0);
}

function cancelActiveSwipe() {
  const s = swipe;
  if (!s) return;
  swipe = null;
  tryReleasePointer($("#sidebar"), s.pointerId);
  if (s.swiping) {
    scheduleClearSuppressClick();
    finishSidebarSwipe(
      true,
      listProgressDuringPaneReturn(s.lastX - s.startX, s.width),
    );
  }
}

function onPointerDown(e: PointerEvent) {
  clearSuppressClick();
  if (e.pointerType !== "touch") return;
  if (!e.isPrimary) {
    cancelActiveSwipe();
    return;
  }
  cancelActiveSwipe();
  if (
    !isMobileSidebarOpen() ||
    !app.current ||
    startsAtRightEdge(e.clientX) ||
    isEditableTarget(e.target)
  )
    return;
  swipe = {
    pointerId: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    lastX: e.clientX,
    lastTime: e.timeStamp || performance.now(),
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
    suppressClick = true;
    tryCapturePointer($("#sidebar"), e.pointerId);
  }
  const now = e.timeStamp || performance.now();
  const dt = Math.max(1, now - s.lastTime);
  s.velocityX =
    s.velocityX * VELOCITY_SMOOTHING +
    ((e.clientX - s.lastX) / dt) * (1 - VELOCITY_SMOOTHING);
  s.lastX = e.clientX;
  s.lastTime = now;
  setSidebarSwipeProgress(listProgressDuringPaneReturn(dx, s.width));
}

function onPointerUp(e: PointerEvent) {
  const s = swipe;
  if (!s || s.pointerId !== e.pointerId) return;
  swipe = null;
  tryReleasePointer($("#sidebar"), s.pointerId);
  if (!s.swiping) return;
  scheduleClearSuppressClick();
  const dx = e.clientX - s.startX;
  const backToPane = decidePaneReturnSwipe(dx, s.velocityX, s.width) === "pane";
  finishSidebarSwipe(!backToPane, listProgressDuringPaneReturn(dx, s.width));
}

function onPointerCancel(e: PointerEvent) {
  const s = swipe;
  if (!s || s.pointerId !== e.pointerId) return;
  cancelActiveSwipe();
}

function onClickCapture(e: MouseEvent) {
  if (!suppressClick) return;
  clearSuppressClick();
  e.preventDefault();
  e.stopPropagation();
}

export function setUpListSwipeBack() {
  const sidebar = $("#sidebar");
  sidebar.addEventListener("pointerdown", onPointerDown, { passive: true });
  sidebar.addEventListener("pointermove", onPointerMove, { passive: true });
  sidebar.addEventListener("pointerup", onPointerUp);
  sidebar.addEventListener("pointercancel", onPointerCancel);
  sidebar.addEventListener("click", onClickCapture, { capture: true });
  addEventListener("blur", cancelActiveSwipe);
}
