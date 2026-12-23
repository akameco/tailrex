import {
  lockSheetDrag,
  sheetOffset,
  shouldDismissSheet,
} from "../core/sheet-drag";

// Below the distance at which browsers start their own scroll, so that
// preventDefault still wins the gesture.
const DRAG_SLOP_PX = 6;
const VELOCITY_SMOOTHING = 0.4;
const PAUSE_BEFORE_RELEASE_MS = 80;

type SheetDrag = {
  startX: number;
  startY: number;
  dragStartY: number;
  lastY: number;
  lastTime: number;
  velocity: number;
  isDragging: boolean;
};

type DismissibleSheet = {
  popover: HTMLElement;
  sheet: HTMLElement;
  scroller: HTMLElement;
  isEnabled: () => boolean;
};

function closeOnScrimTap(popover: HTMLElement) {
  popover.addEventListener("click", (e) => {
    if (e.target === popover) popover.hidePopover();
  });
}

export function setUpSheetDismiss({
  popover,
  sheet,
  scroller,
  isEnabled,
}: DismissibleSheet) {
  let drag: SheetDrag | null = null;

  const settle = () => {
    drag = null;
    popover.classList.remove("is-dragging");
    popover.style.removeProperty("--sheet-drag");
  };

  const onStart = (e: TouchEvent) => {
    settle();
    const touch = e.touches[0];
    if (!isEnabled() || e.touches.length !== 1 || !touch) return;
    drag = {
      startX: touch.clientX,
      startY: touch.clientY,
      dragStartY: touch.clientY,
      lastY: touch.clientY,
      lastTime: e.timeStamp,
      velocity: 0,
      isDragging: false,
    };
  };

  const onMove = (e: TouchEvent) => {
    const touch = e.touches[0];
    if (!drag || !touch) return;
    if (!drag.isDragging) {
      const startsOnScroller = scroller.contains(e.target as Node);
      const start = lockSheetDrag({
        dx: touch.clientX - drag.startX,
        dy: touch.clientY - drag.startY,
        isScrolledToTop: !startsOnScroller || scroller.scrollTop <= 0,
        slopPx: DRAG_SLOP_PX,
      });
      if (start === "wait") return;
      if (start === "ignore" || !e.cancelable) {
        drag = null;
        return;
      }
      drag.isDragging = true;
      drag.dragStartY = touch.clientY;
      popover.classList.add("is-dragging");
    }
    e.preventDefault();
    const elapsed = Math.max(1, e.timeStamp - drag.lastTime);
    drag.velocity =
      drag.velocity * VELOCITY_SMOOTHING +
      ((touch.clientY - drag.lastY) / elapsed) * (1 - VELOCITY_SMOOTHING);
    drag.lastY = touch.clientY;
    drag.lastTime = e.timeStamp;
    popover.style.setProperty(
      "--sheet-drag",
      `${sheetOffset(touch.clientY - drag.dragStartY)}px`,
    );
  };

  const onEnd = (e: TouchEvent) => {
    const released = drag;
    settle();
    if (!released?.isDragging) return;
    const paused = e.timeStamp - released.lastTime > PAUSE_BEFORE_RELEASE_MS;
    const dismiss = shouldDismissSheet({
      dy: released.lastY - released.dragStartY,
      velocityPxPerMs: paused ? 0 : released.velocity,
      sheetHeight: sheet.offsetHeight,
    });
    if (dismiss && popover.matches(":popover-open")) popover.hidePopover();
  };

  closeOnScrimTap(popover);
  sheet.addEventListener("touchstart", onStart, { passive: true });
  sheet.addEventListener("touchmove", onMove, { passive: false });
  sheet.addEventListener("touchend", onEnd);
  sheet.addEventListener("touchcancel", settle);
}
