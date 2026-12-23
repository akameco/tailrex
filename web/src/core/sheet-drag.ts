const DISMISS_RATIO = 0.3;
const DISMISS_VELOCITY_PX_PER_MS = 0.5;

export type SheetDragStart = "wait" | "drag" | "ignore";

export function lockSheetDrag({
  dx,
  dy,
  isScrolledToTop,
  slopPx,
}: {
  dx: number;
  dy: number;
  isScrolledToTop: boolean;
  slopPx: number;
}): SheetDragStart {
  if (Math.hypot(dx, dy) < slopPx) return "wait";
  return isScrolledToTop && dy > Math.abs(dx) ? "drag" : "ignore";
}

export const sheetOffset = (dy: number) => Math.max(0, dy);

export function shouldDismissSheet({
  dy,
  velocityPxPerMs,
  sheetHeight,
}: {
  dy: number;
  velocityPxPerMs: number;
  sheetHeight: number;
}): boolean {
  if (dy <= 0 || velocityPxPerMs < -DISMISS_VELOCITY_PX_PER_MS) return false;
  return (
    velocityPxPerMs > DISMISS_VELOCITY_PX_PER_MS ||
    dy > sheetHeight * DISMISS_RATIO
  );
}
