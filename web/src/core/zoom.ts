export type Point = { x: number; y: number };
export type Box = { left: number; top: number; right: number; bottom: number };
export type Size = { width: number; height: number };

export const ZOOM_RANGE = { min: 1, max: 5 } as const;
export const SNAP_TO_FIT_BELOW = 1.05;

export type Pinch = {
  zoom: number;
  canvasOrigin: Point;
  pointUnderFingers: Point;
};
export type PinchFrame = { zoom: number; previewScale: number; pan: Point };

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));
const clampOrCenter = (value: number, low: number, high: number) =>
  low > high ? (low + high) / 2 : clamp(value, low, high);

export const startPinch = (
  zoom: number,
  canvasOrigin: Point,
  pan: Point,
  fingers: Point,
): Pinch => ({
  zoom,
  canvasOrigin,
  pointUnderFingers: {
    x: fingers.x - canvasOrigin.x - pan.x,
    y: fingers.y - canvasOrigin.y - pan.y,
  },
});

export function pinchFrame(
  pinch: Pinch,
  spreadRatio: number,
  fingers: Point,
): PinchFrame {
  const zoom = clamp(pinch.zoom * spreadRatio, ZOOM_RANGE.min, ZOOM_RANGE.max);
  const previewScale = zoom / pinch.zoom;
  return {
    zoom,
    previewScale,
    pan: {
      x:
        fingers.x -
        pinch.canvasOrigin.x -
        pinch.pointUnderFingers.x * previewScale,
      y:
        fingers.y -
        pinch.canvasOrigin.y -
        pinch.pointUnderFingers.y * previewScale,
    },
  };
}

export const settledZoom = (zoom: number) =>
  zoom < SNAP_TO_FIT_BELOW ? ZOOM_RANGE.min : zoom;

export function panWithin(
  box: Box,
  canvas: Size,
  canvasOrigin: Point,
  pan: Point,
  delta: Point,
): { pan: Point; unusedY: number } {
  const x = clampOrCenter(
    pan.x + delta.x,
    box.right - canvas.width - canvasOrigin.x,
    box.left - canvasOrigin.x,
  );
  const wantedY = pan.y + delta.y;
  const y = clampOrCenter(
    wantedY,
    Math.min(box.bottom - canvas.height - canvasOrigin.y, 0),
    0,
  );
  return { pan: { x, y }, unusedY: wantedY - y };
}

export const distanceAndMidpoint = (a: Point, b: Point) => ({
  distance: Math.hypot(a.x - b.x, a.y - b.y),
  midpoint: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
});
