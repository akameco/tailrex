import {
  MINIMAP_HEIGHT,
  MINIMAP_HOLD_MS,
  MINIMAP_SWIPE_CANCEL_HOLD_MS,
  MINIMAP_WIDTH,
  computeMinimapRects,
  extractWindowMinimapCells,
  type MinimapRectOptions,
  type MinimapSvgRect,
} from "../core/pane-minimap";
import type { SwipeProgress } from "../pane-manager";
import type { WindowView } from "../store";

const SVG_NS = "http://www.w3.org/2000/svg";

let hideTimer: ReturnType<typeof setTimeout> | undefined;
let swiping = false;
let cachedHost: HTMLElement | null = null;
let cachedSvg: SVGSVGElement | null = null;
let cachedBaseGroup: SVGGElement | null = null;
let cachedActiveGroup: SVGGElement | null = null;
let cachedBaseKey = "";
const activeRectPool: SVGRectElement[] = [];

const getHost = () =>
  cachedHost?.isConnected
    ? cachedHost
    : (cachedHost = document.querySelector<HTMLElement>("#pane-minimap"));

function clearHideTimer() {
  clearTimeout(hideTimer);
  hideTimer = undefined;
}

function scheduleHide(delayMs: number) {
  clearHideTimer();
  hideTimer = setTimeout(() => {
    hideTimer = undefined;
    hidePaneMinimap();
  }, delayMs);
}

function applyRectGeometry(node: SVGRectElement, rect: MinimapSvgRect) {
  node.setAttribute("x", String(rect.x));
  node.setAttribute("y", String(rect.y));
  node.setAttribute("width", String(rect.w));
  node.setAttribute("height", String(rect.h));
  node.setAttribute("rx", String(rect.rx));
}

function renderSvg(host: HTMLElement, rects: readonly MinimapSvgRect[]) {
  if (!cachedSvg || !cachedBaseGroup || !cachedActiveGroup) {
    cachedSvg = document.createElementNS(SVG_NS, "svg");
    cachedSvg.setAttribute("class", "pane-minimap-svg");
    cachedSvg.setAttribute("viewBox", `0 0 ${MINIMAP_WIDTH} ${MINIMAP_HEIGHT}`);
    cachedSvg.setAttribute("aria-hidden", "true");
    cachedBaseGroup = document.createElementNS(SVG_NS, "g");
    cachedActiveGroup = document.createElementNS(SVG_NS, "g");
    cachedSvg.append(cachedBaseGroup, cachedActiveGroup);
    cachedBaseKey = "";
  }

  let baseKey = `${rects.length}`;
  for (const rect of rects)
    baseKey += `:${rect.x},${rect.y},${rect.w},${rect.h},${rect.rx}`;

  if (baseKey !== cachedBaseKey) {
    cachedBaseKey = baseKey;
    const baseNodes: SVGRectElement[] = [];
    for (const rect of rects) {
      const node = document.createElementNS(SVG_NS, "rect");
      node.setAttribute("class", "pane-minimap-cell");
      applyRectGeometry(node, rect);
      baseNodes.push(node);
    }
    cachedBaseGroup.replaceChildren(...baseNodes);
  }

  let activeCount = 0;
  for (const rect of rects) {
    if (rect.activeOpacity <= 0) continue;
    let node = activeRectPool[activeCount];
    if (!node) {
      node = document.createElementNS(SVG_NS, "rect");
      node.setAttribute("class", "pane-minimap-cell-active");
      activeRectPool[activeCount] = node;
      cachedActiveGroup.append(node);
    } else if (node.parentNode !== cachedActiveGroup) {
      cachedActiveGroup.append(node);
    }
    applyRectGeometry(node, rect);
    if (rect.activeOpacity < 1)
      node.setAttribute("opacity", String(rect.activeOpacity));
    else node.removeAttribute("opacity");
    activeCount++;
  }
  while (cachedActiveGroup.childElementCount > activeCount) {
    cachedActiveGroup.lastElementChild?.remove();
  }

  if (host.firstChild !== cachedSvg || host.childElementCount !== 1) {
    host.replaceChildren(cachedSvg);
  }
}

function drawMinimap(
  window: WindowView | undefined,
  options: MinimapRectOptions,
): boolean {
  const host = getHost();
  if (!host) return false;
  const cells = extractWindowMinimapCells(window);
  if (cells.length < 2) return false;
  renderSvg(host, computeMinimapRects(cells, options));
  return true;
}

export function hidePaneMinimap(): void {
  clearHideTimer();
  swiping = false;
  getHost()?.classList.remove("is-visible");
}

export function flashPaneMinimap(
  window: WindowView | undefined,
  activeBlockId: string | undefined,
  holdMs = MINIMAP_HOLD_MS,
): void {
  swiping = false;
  if (!drawMinimap(window, { activeBlockId })) {
    hidePaneMinimap();
    return;
  }
  getHost()?.classList.add("is-visible");
  scheduleHide(holdMs);
}

export function updatePaneMinimapSwipe(
  window: WindowView | undefined,
  state: SwipeProgress | null,
): void {
  if (!state) {
    swiping = false;
    if (getHost()?.classList.contains("is-visible")) {
      scheduleHide(MINIMAP_SWIPE_CANCEL_HOLD_MS);
    }
    return;
  }
  clearHideTimer();
  swiping = true;
  if (!drawMinimap(window, { swipe: state })) {
    hidePaneMinimap();
    return;
  }
  getHost()?.classList.add("is-visible");
}

export function syncPaneMinimapIfVisible(
  window: WindowView | undefined,
  activeBlockId: string | undefined,
): void {
  const host = getHost();
  if (!host || !host.classList.contains("is-visible") || swiping) return;
  if (!drawMinimap(window, { activeBlockId })) {
    hidePaneMinimap();
  }
}
