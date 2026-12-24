import { tryCapturePointer, tryVibrate } from "../dom.ts";
import { app } from "../app";
import {
  findPromptInputBox,
  isTapToImeTool,
  shellInputTopRow,
} from "../core/input-box";
import {
  sampleVelocity,
  shouldStartMomentum,
  stepMomentum,
} from "../core/momentum";
import { clickReport, scrollAction } from "../core/mouse-report";
import {
  SWIPE_AXIS_LOCK_RATIO,
  SWIPE_EDGE_GUARD_PX,
} from "../core/pane-transition";
import { distanceAndMidpoint, type Point } from "../core/zoom";
import { $ } from "../dom";
import { paneManager } from "../navigation";
import { imeField, input, pressKey, sink } from "../terminal-input";
import {
  expandSelection,
  frameLines,
  lineAt,
  linkAt,
  wordAt,
  type LinkHit,
  type Point as Cell,
  type Selection,
} from "../vt";
import { sendDrag } from "./app-drag";
import { keyboardVisible } from "./layout";
import {
  clearAppRange,
  clearSelection,
  finishSelection,
  openLink,
  setSelection,
  showAppRange,
} from "./selection";
import { blockTool } from "./status";

const LONG_PRESS_MS = 450;
const LONG_PRESS_VIBRATION_MS = 12;
const TAP_CHAIN_MS = 320;
const TAP_CHAIN_RADIUS_PX = 28;
const TAP_SLOP_PX = { mouse: 4, touch: 14 } as const;
const TOUCH_AIM_ABOVE_CELLS = 0.6;
const PRIMARY_BUTTON = 0;
const PRIMARY_BUTTON_HELD = 1;
const LINE_DELTA_MODE = 1;

type Gesture = {
  start: Point;
  last: Point;
  lastTime: number;
  lastScrollTime: number;
  velocityX: number;
  velocityY: number;
  pendingScrollPx: number;
  moved: boolean;
  mode: "pending" | "scroll" | "select" | "app-drag" | "pane-swipe";
  selectionAnchor: Selection | null;
  linkHit: LinkHit | null;
  appStart: Cell | null;
  appCell: Cell | null;
  isMouse: boolean;
  longPress: ReturnType<typeof setTimeout> | undefined;
};

const box = () => $("#term-box");
const touches = new Map<number, Point>();
let gesture: Gesture | null = null;
let pinch: { startDistance: number; fingers: [number, number] } | null = null;
let wheelPx = 0;
let tapChain: { count: number; time: number; point: Point } | null = null;
let momentumRaf = 0;
let momentumVelocity = 0;
let momentumPendingPx = 0;
let momentumLastTime = 0;
let momentumPoint: Point = { x: 0, y: 0 };
let momentumView: typeof app.view = null;
let stoppedMomentumOnDown = false;

export function stopScrollMomentum(): boolean {
  if (!momentumRaf) return false;
  cancelAnimationFrame(momentumRaf);
  momentumRaf = 0;
  momentumVelocity = 0;
  momentumPendingPx = 0;
  momentumView = null;
  return true;
}

function startScrollMomentum(velocity: number, at: Point) {
  stopScrollMomentum();
  const view = app.view;
  if (!view || view.zoomLevel > 1) return;
  momentumView = view;
  momentumVelocity = velocity;
  momentumPendingPx = 0;
  momentumPoint = at;
  momentumLastTime = performance.now();

  const tick = (now: number) => {
    momentumRaf = 0;
    const currentView = app.view;
    if (
      !currentView ||
      currentView !== momentumView ||
      !currentView.mounted ||
      currentView.zoomLevel > 1
    ) {
      stopScrollMomentum();
      return;
    }
    const { deltaPx, nextVelocity, done } = stepMomentum(
      momentumVelocity,
      now - momentumLastTime,
    );
    momentumLastTime = now;
    momentumVelocity = nextVelocity;
    momentumPendingPx += deltaPx;
    const lines = Math.trunc(momentumPendingPx / currentView.cellHeight);
    if (lines !== 0) {
      momentumPendingPx -= lines * currentView.cellHeight;
      const modes = currentView.modes();
      if (
        -lines > 0 &&
        currentView.atBottom &&
        !modes.mouse &&
        !modes.alternateScreen
      ) {
        stopScrollMomentum();
        return;
      }
      scrollTerminal(-lines, momentumPoint);
    }
    if (done) {
      stopScrollMomentum();
      return;
    }
    momentumRaf = requestAnimationFrame(tick);
  };

  momentumRaf = requestAnimationFrame(tick);
}

const isLinkModifier = (e: { metaKey: boolean; ctrlKey: boolean }) =>
  e.metaKey || e.ctrlKey;

function clearHoverLink() {
  app.view?.setHoverLink(null);
  box().classList.remove("link-cursor");
  box().removeAttribute("title");
}

function updateHoverLink(e: PointerEvent) {
  const { view } = app;
  if (!view?.mounted || !view.frame || !isLinkModifier(e))
    return clearHoverLink();
  const cell = view.cellAt(e.clientX, e.clientY);
  const hit = linkAt(view.frame, cell.col, cell.row);
  view.setHoverLink(hit?.selection ?? null);
  box().classList.toggle("link-cursor", hit !== null);
  if (hit?.uri) box().title = hit.uri;
  else box().removeAttribute("title");
}

const pointOf = (e: PointerEvent): Point => ({ x: e.clientX, y: e.clientY });

function endGesture() {
  clearTimeout(gesture?.longPress);
  if (gesture?.mode === "app-drag" && gesture.appCell)
    sendDrag("release", gesture.appCell);
  gesture = null;
}

function touchCellAt(x: number, y: number): Cell | null {
  const { view } = app;
  return view
    ? view.cellAt(x, y - view.cellHeight * TOUCH_AIM_ABOVE_CELLS)
    : null;
}

function fingerPair() {
  const [a, b] = pinch
    ? pinch.fingers.map((id) => touches.get(id))
    : [...touches.values()];
  return a && b ? distanceAndMidpoint(a, b) : null;
}

function startPinch() {
  stopScrollMomentum();
  if (gesture?.mode === "pane-swipe") paneManager.cancelSwipe();
  endGesture();
  const pair = fingerPair()!;
  const [first, second] = touches.keys();
  pinch = {
    startDistance: Math.max(1, pair.distance),
    fingers: [first!, second!],
  };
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

function isPointInPromptInputBox(at: Point): boolean {
  const { current, view } = app;
  if (!current || !view?.mounted || !view.frame || !view.atBottom) return false;
  if (!isTapToImeTool(blockTool(current.blockId))) return false;
  const frame = view.frame;
  if (frame.cols <= 0 || frame.rows <= 0) return false;
  const inputBox = findPromptInputBox(frameLines(frame), {
    cols: frame.cols,
    cursor: { visible: frame.cursor.visible, row: frame.cursor.y },
  });
  if (!inputBox) return false;
  const topLeft = view.cellClientRect(0, inputBox.topRow);
  const bottomRight = view.cellClientRect(frame.cols - 1, inputBox.bottomRow);
  return (
    at.x >= topLeft.left &&
    at.x < bottomRight.left + bottomRight.width &&
    at.y >= topLeft.top &&
    at.y < bottomRight.top + bottomRight.height
  );
}

function isPointInShellInput(at: Point): boolean {
  const { current, view } = app;
  if (!current || !view?.mounted || !view.frame) return false;
  if (!view.atBottom || view.reflowing) return false;
  if (blockTool(current.blockId) !== "shell") return false;
  const { cursor } = view.frame;
  const topRow = shellInputTopRow(
    { visible: cursor.visible, row: cursor.y },
    view.modes().alternateScreen,
  );
  return topRow !== null && at.y >= view.cellClientRect(0, topRow).top;
}

const isPointInTextInput = (at: Point): boolean =>
  isPointInPromptInputBox(at) || isPointInShellInput(at);

function onPointerDown(e: PointerEvent) {
  stoppedMomentumOnDown = stopScrollMomentum();
  if (!app.view || !app.view.mounted) return;
  clearAppRange();
  const isMouse = e.pointerType === "mouse";
  if (isMouse && e.button !== PRIMARY_BUTTON) return;
  if (!isMouse) {
    touches.set(e.pointerId, pointOf(e));
    if (touches.size === 2) return startPinch();
    if (touches.size > 2 || pinch) return;
  }
  const now = e.timeStamp || performance.now();
  const started: Gesture = {
    start: pointOf(e),
    last: pointOf(e),
    lastTime: now,
    lastScrollTime: now,
    velocityX: 0,
    velocityY: 0,
    pendingScrollPx: 0,
    moved: false,
    mode: "pending",
    selectionAnchor: null,
    linkHit: null,
    appStart: null,
    appCell: null,
    isMouse,
    longPress: undefined,
  };
  if (!isMouse)
    started.longPress = setTimeout(() => onLongPress(started), LONG_PRESS_MS);
  gesture = started;
  capturePointer(e.pointerId);
}

function capturePointer(pointerId: number) {
  tryCapturePointer(box(), pointerId);
}

function onLongPress(pressed: Gesture) {
  pressed.longPress = undefined;
  const { view } = app;
  if (pressed.mode !== "pending" || pressed.moved || !view) return;
  tryVibrate(LONG_PRESS_VIBRATION_MS);
  const cell = touchCellAt(pressed.start.x, pressed.start.y);
  if (cell && app.current && !view.reflowing && view.modes().drags) {
    pressed.mode = "app-drag";
    pressed.appStart = cell;
    pressed.appCell = cell;
    sendDrag("press", cell);
    return;
  }
  if (!cell || !view.frame) return;
  pressed.mode = "select";
  pressed.linkHit = linkAt(view.frame, cell.col, cell.row);
  const initial =
    pressed.linkHit?.selection ?? wordAt(view.frame, cell.col, cell.row);
  pressed.selectionAnchor = initial;
  setSelection(initial);
}

function dragInApp(dragging: Gesture, e: PointerEvent) {
  const cell = touchCellAt(e.clientX, e.clientY);
  const last = dragging.appCell;
  if (!cell || (last && cell.col === last.col && cell.row === last.row)) return;
  dragging.appCell = cell;
  sendDrag("move", cell);
}

function onPointerMove(e: PointerEvent) {
  if (touches.has(e.pointerId)) touches.set(e.pointerId, pointOf(e));
  const { view } = app;
  if (pinch) {
    const pair = fingerPair();
    if (pair)
      view?.pinchMove(pair.distance / pinch.startDistance, pair.midpoint);
    return;
  }
  if (!gesture) {
    if (e.pointerType === "mouse") updateHoverLink(e);
    return;
  }
  if (!view) return;
  if (gesture.mode === "select") return extendSelection(gesture, e);
  if (gesture.mode === "app-drag") return dragInApp(gesture, e);
  if (gesture.mode === "pane-swipe") return swipePane(gesture, e);

  const slop = gesture.isMouse ? TAP_SLOP_PX.mouse : TAP_SLOP_PX.touch;
  const beyondSlop =
    Math.abs(e.clientY - gesture.start.y) >= slop ||
    Math.abs(e.clientX - gesture.start.x) >= slop;
  if (!gesture.moved && !beyondSlop) return;
  gesture.moved = true;
  clearTimeout(gesture.longPress);
  if (gesture.isMouse) return startMouseSelection(gesture, e);
  if (
    gesture.mode === "pending" &&
    canStartPaneSwipe(gesture, e) &&
    paneManager.beginSwipe(e.clientX - gesture.start.x)
  ) {
    gesture.mode = "pane-swipe";
    return swipePane(gesture, e);
  }
  swipe(gesture, e);
}

function canStartPaneSwipe(g: Gesture, e: PointerEvent): boolean {
  const { view } = app;
  if (!view || view.zoomLevel > 1 || view.selection) return false;
  if (g.start.x < SWIPE_EDGE_GUARD_PX) return false;
  const dx = e.clientX - g.start.x;
  const dy = e.clientY - g.start.y;
  return Math.abs(dx) > Math.abs(dy) * SWIPE_AXIS_LOCK_RATIO;
}

function swipePane(swiping: Gesture, e: PointerEvent) {
  const now = e.timeStamp || performance.now();
  const dt = Math.max(1, now - swiping.lastTime);
  const instVelocity = (e.clientX - swiping.last.x) / dt;
  swiping.velocityX = swiping.velocityX * 0.6 + instVelocity * 0.4;
  swiping.last = pointOf(e);
  swiping.lastTime = now;
  paneManager.updateSwipe(e.clientX - swiping.start.x);
}

function extendSelection(dragging: Gesture, e: PointerEvent) {
  const { view } = app;
  if (!view || !dragging.selectionAnchor) return;
  dragging.moved = true;
  const aimAbove = dragging.isMouse
    ? 0
    : view.cellHeight * TOUCH_AIM_ABOVE_CELLS;
  setSelection(
    expandSelection(
      dragging.selectionAnchor,
      view.cellAt(e.clientX, e.clientY - aimAbove),
    ),
  );
}

function startMouseSelection(dragging: Gesture, e: PointerEvent) {
  const { view } = app;
  if (!view || (e.buttons & PRIMARY_BUTTON_HELD) === 0) return;
  dragging.mode = "select";
  const start = view.cellAt(dragging.start.x, dragging.start.y);
  dragging.selectionAnchor = {
    startCol: start.col,
    startRow: start.row,
    endCol: start.col,
    endRow: start.row,
  };
  setSelection(
    expandSelection(
      dragging.selectionAnchor,
      view.cellAt(e.clientX, e.clientY),
    ),
  );
}

function swipe(swiping: Gesture, e: PointerEvent) {
  const { view } = app;
  if (!view) return;
  swiping.mode = "scroll";
  const now = e.timeStamp || performance.now();
  const delta = {
    x: e.clientX - swiping.last.x,
    y: e.clientY - swiping.last.y,
  };
  swiping.last = pointOf(e);
  const unpannedY = view.zoomLevel > 1 ? view.panBy(delta) : delta.y;
  swiping.velocityY = sampleVelocity(
    swiping.velocityY,
    unpannedY,
    now - swiping.lastScrollTime,
  );
  swiping.lastScrollTime = now;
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

function nextTapCount(point: Point, now: number): number {
  const chained =
    tapChain !== null &&
    now - tapChain.time <= TAP_CHAIN_MS &&
    Math.hypot(point.x - tapChain.point.x, point.y - tapChain.point.y) <=
      TAP_CHAIN_RADIUS_PX;
  const count = chained ? tapChain!.count + 1 : 1;
  tapChain = { count, time: now, point };
  return count;
}

function selectTargetAt(kind: "link" | "word" | "line", at: Point): boolean {
  const { view } = app;
  if (!view?.frame) return false;
  const cell = view.cellAt(at.x, at.y);
  if (kind === "line") {
    setSelection(lineAt(view.frame, cell.row));
    finishSelection();
    return true;
  }
  const hit = linkAt(view.frame, cell.col, cell.row);
  if (kind === "link" && !hit) return false;
  setSelection(hit ? hit.selection : wordAt(view.frame, cell.col, cell.row));
  finishSelection(hit);
  return true;
}

function onPointerUp(e: PointerEvent) {
  if (e.pointerType !== "mouse" && releaseFinger(e)) return;
  const ended = gesture;
  endGesture();
  if (!ended) return;
  if (ended.mode === "app-drag") {
    tapChain = null;
    const { appStart, appCell } = ended;
    if (
      appStart &&
      appCell &&
      (appStart.col !== appCell.col || appStart.row !== appCell.row)
    )
      showAppRange(appStart, appCell);
    return;
  }
  if (ended.mode === "pane-swipe") {
    tapChain = null;
    paneManager.endSwipe(e.clientX - ended.start.x, ended.velocityX);
    return;
  }
  if (ended.mode === "select") {
    tapChain = null;
    return finishSelection(ended.moved ? null : ended.linkHit);
  }
  if (ended.mode === "scroll") {
    tapChain = null;
    const idleMs = (e.timeStamp || performance.now()) - ended.lastScrollTime;
    if (
      !ended.isMouse &&
      app.view &&
      app.view.zoomLevel <= 1 &&
      shouldStartMomentum(ended.velocityY, idleMs)
    ) {
      startScrollMomentum(ended.velocityY, ended.last);
    }
    return;
  }
  if (ended.moved) {
    tapChain = null;
    return;
  }
  if (stoppedMomentumOnDown) {
    stoppedMomentumOnDown = false;
    tapChain = null;
    return;
  }
  const view = app.view;
  if (ended.isMouse && isLinkModifier(e) && view?.frame) {
    const cell = view.cellAt(ended.start.x, ended.start.y);
    const hit = linkAt(view.frame, cell.col, cell.row);
    if (hit) {
      tapChain = null;
      clearSelection();
      openLink(hit.link, { shownText: hit.shownText });
      return;
    }
  }
  const count = nextTapCount(ended.start, performance.now());
  if (ended.isMouse) {
    if (count >= 3 && selectTargetAt("line", ended.start)) return;
    if (count === 2 && selectTargetAt("word", ended.start)) return;
    if (view?.selection) return clearSelection();
    sendClick(ended.start);
    input.focus();
    return;
  }
  if (count === 1 && view?.selection) return clearSelection();
  // A tap on a link selects it even when the program takes mouse clicks:
  // a touch screen has no Cmd+click to open it.
  if (count === 1 && selectTargetAt("link", ended.start)) return;
  if (view && !view.modes().mouse) {
    if (count >= 3 && selectTargetAt("line", ended.start)) return;
    if (count === 2 && selectTargetAt("word", ended.start)) return;
  }
  sendClick(ended.start);
  if (count === 1 && isPointInTextInput(ended.start) && !keyboardVisible())
    input.focus();
}

function onWheel(e: WheelEvent) {
  stopScrollMomentum();
  const { view } = app;
  if (!view) return;
  e.preventDefault();
  clearAppRange();
  wheelPx +=
    e.deltaMode === LINE_DELTA_MODE ? e.deltaY * view.cellHeight : e.deltaY;
  const lines = Math.trunc(wheelPx / view.cellHeight);
  if (!lines) return;
  wheelPx -= lines * view.cellHeight;
  scrollTerminal(lines, { x: e.clientX, y: e.clientY });
}

export function setUpGestures() {
  const terminal = box();
  terminal.addEventListener("contextmenu", (e) => e.preventDefault());
  // iPadOS は touchend のあとに mousedown を送ることがあり、直前に開いた #ime のフォーカスが外れる。
  terminal.addEventListener("mousedown", (e) => {
    if (document.activeElement === imeField()) e.preventDefault();
  });
  terminal.addEventListener("pointerdown", onPointerDown);
  terminal.addEventListener("pointermove", onPointerMove);
  terminal.addEventListener("pointerup", onPointerUp);
  terminal.addEventListener("pointercancel", (e) => {
    stopScrollMomentum();
    if (gesture?.mode === "pane-swipe") paneManager.cancelSwipe();
    releaseFinger(e);
    endGesture();
  });
  terminal.addEventListener("pointerleave", clearHoverLink);
  terminal.addEventListener("wheel", onWheel, { passive: false });
  document.addEventListener("keyup", (e) => {
    if (!isLinkModifier(e)) clearHoverLink();
  });
  addEventListener("blur", () => {
    clearHoverLink();
    stopScrollMomentum();
    if (gesture?.mode === "pane-swipe") paneManager.cancelSwipe();
    touches.clear();
    pinch = null;
    endGesture();
  });
}
