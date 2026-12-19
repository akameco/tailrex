import {
  panWithin,
  pinchFrame,
  settledZoom,
  startPinch,
  ZOOM_RANGE,
  type Pinch,
  type PinchFrame,
  type Point,
} from "./core/zoom";

const ORIGIN: Point = { x: 0, y: 0 };

export class CanvasZoom {
  level: number = ZOOM_RANGE.min;
  #pan = ORIGIN;
  #pinch: { start: Pinch; latest: PinchFrame } | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly box: HTMLElement,
    private readonly applyLevel: (level: number) => void,
  ) {}

  get isZoomed() {
    return this.level > ZOOM_RANGE.min;
  }

  #canvasOrigin(): Point {
    const rect = this.canvas.getBoundingClientRect();
    return { x: rect.left - this.#pan.x, y: rect.top - this.#pan.y };
  }

  #translate({ x, y }: Point, scale = 1) {
    this.canvas.style.transformOrigin = "0 0";
    this.canvas.style.transform =
      scale === 1 && x === 0 && y === 0
        ? ""
        : `translate(${x}px, ${y}px) scale(${scale})`;
  }

  pinchStart(fingers: Point) {
    const start = startPinch(
      this.level,
      this.#canvasOrigin(),
      this.#pan,
      fingers,
    );
    this.#pinch = {
      start,
      latest: { zoom: this.level, previewScale: 1, pan: this.#pan },
    };
  }

  pinchMove(spreadRatio: number, fingers: Point) {
    if (!this.#pinch) return;
    this.#pinch.latest = pinchFrame(this.#pinch.start, spreadRatio, fingers);
    this.#translate(this.#pinch.latest.pan, this.#pinch.latest.previewScale);
  }

  pinchEnd() {
    const pinch = this.#pinch;
    if (!pinch) return;
    this.#pinch = null;
    const level = settledZoom(pinch.latest.zoom);
    const keepPan = level > ZOOM_RANGE.min;
    const wantedOrigin = {
      x: pinch.start.canvasOrigin.x + (keepPan ? pinch.latest.pan.x : 0),
      y: pinch.start.canvasOrigin.y + (keepPan ? pinch.latest.pan.y : 0),
    };
    this.#setLevel(level);
    if (!keepPan) return;
    const origin = this.#canvasOrigin();
    this.panBy({ x: wantedOrigin.x - origin.x, y: wantedOrigin.y - origin.y });
  }

  #setLevel(level: number) {
    this.level = level;
    this.#pan = ORIGIN;
    this.#translate(ORIGIN);
    this.applyLevel(level);
  }

  panBy(delta: Point): number {
    if (!this.isZoomed) return delta.y;
    const canvasRect = this.canvas.getBoundingClientRect();
    const { pan, unusedY } = panWithin(
      this.box.getBoundingClientRect(),
      canvasRect,
      this.#canvasOrigin(),
      this.#pan,
      delta,
    );
    this.#pan = pan;
    this.#translate(pan);
    return unusedY;
  }

  keepInside() {
    if (this.isZoomed) this.panBy(ORIGIN);
  }

  reset() {
    if (!this.isZoomed && !this.#pinch) return;
    this.#pinch = null;
    this.#setLevel(ZOOM_RANGE.min);
  }
}
