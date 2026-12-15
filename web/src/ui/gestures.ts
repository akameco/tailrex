import { app } from "../app";
import { clickReport, scrollAction } from "../core/mouse-report";
import { distanceAndMidpoint, type Point } from "../core/zoom";
import { $ } from "../dom";
import { input, pressKey, sink } from "../terminal-input";
import { orderSelection, wordAt, type Point as Cell } from "../vt";
import { clearSelection, setSelection, showSelectionBar } from "./selection";
import { openTextView } from "./textview";

const LONG_PRESS_MS = 450;
const LONG_PRESS_VIBRATION_MS = 12;
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_RADIUS_PX = 28;
const TAP_SLOP_PX = { mouse: 4, touch: 14 } as const;
const TOUCH_AIM_ABOVE_CELLS = 0.6;
const PRIMARY_BUTTON = 0;
const PRIMARY_BUTTON_HELD = 1;
const LINE_DELTA_MODE = 1;

type Gesture = {
  start: Point;
  last: Point;
  pendingScrollPx: number;
  moved: boolean;
  mode: "pending" | "scroll" | "select";
  selectionAnchor: Cell | null;
  isMouse: boolean;
  longPress: ReturnType<typeof setTimeout> | undefined;
};

const box = () => $("#term-box");
const touches = new Map<number, Point>();
let gesture: Gesture | null = null;
let pinch: { startDistance: number; fingers: [number, number] } | null = null;
let wheelPx = 0;
let lastTap: { time: number; point: Point } | null = null;

const pointOf = (e: PointerEvent): Point => ({ x: e.clientX, y: e.clientY });

function endGesture() {
  clearTimeout(gesture?.longPress);
  gesture = null;
}

function fingerPair() {
  const [a, b] = pinch ? pinch.fingers.map((id) => touches.get(id)) : [...touches.values()];
  return a && b ? distanceAndMidpoint(a, b) : null;
}

function startPinch() {
  endGesture();
  const pair = fingerPair()!;
  const [first, second] = touches.keys();
  pinch = { startDistance: Math.max(1, pair.distance), fingers: [first!, second!] };
  app.view?.pinchStart(pair.midpoint);
}

function scrollTerminal(lines: number, at: Point) {
  const { view } = app;
  if (!view || !app.current) return;
  if (view.reflowing) return view.scrollLines(lines);
  const action = scrollAction(view.modes(), lines, view.cellAt(at.x, at.y));
  switch (action.kind) {
    case "report":
      return sink.text(action.text);
    case "arrows":
      for (let i = 0; i < action.count; i++) pressKey(action.key);
      return;
    case "scrollback":
      clearSelection();
      return view.scrollLines(action.lines);
  }
}

function sendClick(at: Point) {
  const { view } = app;
  if (!view || !app.current || view.reflowing) return;
  const report = clickReport(view.modes(), view.cellAt(at.x, at.y));
  if (report) sink.text(report);
}

function onPointerDown(e: PointerEvent) {
  if (!app.view || !app.view.mounted) return;
  const isMouse = e.pointerType === "mouse";
  if (isMouse && e.button !== PRIMARY_BUTTON) return;
  if (!isMouse) {
    touches.set(e.pointerId, pointOf(e));
    if (touches.size === 2) return startPinch();
    if (touches.size > 2 || pinch) return;
  }
  const started: Gesture = {
    start: pointOf(e),
    last: pointOf(e),
    pendingScrollPx: 0,
    moved: false,
    mode: "pending",
    selectionAnchor: null,
    isMouse,
    longPress: undefined,
  };
  if (!isMouse) started.longPress = setTimeout(() => onLongPress(started), LONG_PRESS_MS);
  gesture = started;
  capturePointer(e.pointerId);
}

function capturePointer(pointerId: number) {
  try {
    box().setPointerCapture(pointerId);
  } catch {}
}

function onLongPress(pressed: Gesture) {
  pressed.longPress = undefined;
  if (pressed.mode !== "pending" || pressed.moved || !app.view) return;
  pressed.mode = "scroll";
  navigator.vibrate?.(LONG_PRESS_VIBRATION_MS);
  void openTextView();
}

function onPointerMove(e: PointerEvent) {
  if (touches.has(e.pointerId)) touches.set(e.pointerId, pointOf(e));
  const { view } = app;
  if (pinch) {
    const pair = fingerPair();
    if (pair) view?.pinchMove(pair.distance / pinch.startDistance, pair.midpoint);
    return;
  }
  if (!gesture || !view) return;
  if (gesture.mode === "select") return extendSelection(gesture, e);

  const slop = gesture.isMouse ? TAP_SLOP_PX.mouse : TAP_SLOP_PX.touch;
  const beyondSlop = Math.abs(e.clientY - gesture.start.y) >= slop || Math.abs(e.clientX - gesture.start.x) >= slop;
  if (!gesture.moved && !beyondSlop) return;
  gesture.moved = true;
  clearTimeout(gesture.longPress);
  if (gesture.isMouse) return startMouseSelection(gesture, e);
  swipe(gesture, e);
}

function extendSelection(dragging: Gesture, e: PointerEvent) {
  const { view } = app;
  if (!view || !dragging.selectionAnchor) return;
  dragging.moved = true;
  const aimAbove = dragging.isMouse ? 0 : view.cellHeight * TOUCH_AIM_ABOVE_CELLS;
  setSelection(orderSelection(dragging.selectionAnchor, view.cellAt(e.clientX, e.clientY - aimAbove)));
}

function startMouseSelection(dragging: Gesture, e: PointerEvent) {
  const { view } = app;
  if (!view || (e.buttons & PRIMARY_BUTTON_HELD) === 0) return;
  dragging.mode = "select";
  dragging.selectionAnchor = view.cellAt(dragging.start.x, dragging.start.y);
  setSelection(orderSelection(dragging.selectionAnchor, view.cellAt(e.clientX, e.clientY)));
}

function swipe(swiping: Gesture, e: PointerEvent) {
  const { view } = app;
  if (!view) return;
  swiping.mode = "scroll";
  const delta = { x: e.clientX - swiping.last.x, y: e.clientY - swiping.last.y };
  swiping.last = pointOf(e);
  const unpannedY = view.zoomLevel > 1 ? view.panBy(delta) : delta.y;
  swiping.pendingScrollPx += unpannedY;
  const lines = Math.trunc(swiping.pendingScrollPx / view.cellHeight);
  if (!lines) return;
  swiping.pendingScrollPx -= lines * view.cellHeight;
  scrollTerminal(-lines, pointOf(e));
}

function releaseFinger(e: PointerEvent): boolean {
  touches.delete(e.pointerId);
  if (pinch && !pinch.fingers.every((id) => touches.has(id))) {
    pinch = null;
    app.view?.pinchEnd();
    gesture = null;
    return true;
  }
  return pinch !== null || touches.size > 0;
}

function isDoubleTap(point: Point, now: number): boolean {
  if (!lastTap) return false;
  return now - lastTap.time <= DOUBLE_TAP_MS && Math.hypot(point.x - lastTap.point.x, point.y - lastTap.point.y) <= DOUBLE_TAP_RADIUS_PX;
}

function onPointerUp(e: PointerEvent) {
  if (e.pointerType !== "mouse" && releaseFinger(e)) return;
  const ended = gesture;
  endGesture();
  if (!ended) return;
  if (ended.mode === "select") return showSelectionBar();
  if (ended.moved) {
    lastTap = null;
    return;
  }
  if (app.view?.selection) {
    lastTap = null;
    return clearSelection();
  }
  const view = app.view;
  if (!ended.isMouse && view?.frame && !view.modes().mouse && !view.reflowing) {
    const now = performance.now();
    if (isDoubleTap(ended.start, now)) {
      lastTap = null;
      const cell = view.cellAt(ended.start.x, ended.start.y);
      setSelection(wordAt(view.frame, cell.col, cell.row));
      showSelectionBar();
      return;
    }
    lastTap = { time: now, point: ended.start };
  } else {
    lastTap = null;
  }
  sendClick(ended.start);
  if (ended.isMouse) input.focus();
}

function onWheel(e: WheelEvent) {
  const { view } = app;
  if (!view) return;
  e.preventDefault();
  wheelPx += e.deltaMode === LINE_DELTA_MODE ? e.deltaY * view.cellHeight : e.deltaY;
  const lines = Math.trunc(wheelPx / view.cellHeight);
  if (!lines) return;
  wheelPx -= lines * view.cellHeight;
  scrollTerminal(lines, { x: e.clientX, y: e.clientY });
}

export function setUpGestures() {
  const terminal = box();
  terminal.addEventListener("contextmenu", (e) => e.preventDefault());
  terminal.addEventListener("pointerdown", onPointerDown);
  terminal.addEventListener("pointermove", onPointerMove);
  terminal.addEventListener("pointerup", onPointerUp);
  terminal.addEventListener("pointercancel", (e) => {
    releaseFinger(e);
    endGesture();
  });
  terminal.addEventListener("wheel", onWheel, { passive: false });
}
