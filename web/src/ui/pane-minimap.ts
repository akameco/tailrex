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

const getHost = () => document.querySelector<HTMLElement>("#pane-minimap");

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

function svgRect(rect: MinimapSvgRect, className: string, opacity?: number): SVGRectElement {
  const node = document.createElementNS(SVG_NS, "rect");
  node.setAttribute("class", className);
  node.setAttribute("x", String(rect.x));
  node.setAttribute("y", String(rect.y));
  node.setAttribute("width", String(rect.w));
  node.setAttribute("height", String(rect.h));
  node.setAttribute("rx", String(rect.rx));
  if (opacity !== undefined && opacity < 1) node.setAttribute("opacity", String(opacity));
  return node;
}

function renderSvg(host: HTMLElement, rects: readonly MinimapSvgRect[]) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "pane-minimap-svg");
  svg.setAttribute("viewBox", `0 0 ${MINIMAP_WIDTH} ${MINIMAP_HEIGHT}`);
  svg.setAttribute("aria-hidden", "true");

  for (const rect of rects) {
    svg.append(svgRect(rect, "pane-minimap-cell"));
    if (rect.activeOpacity > 0) {
      svg.append(svgRect(rect, "pane-minimap-cell-active", rect.activeOpacity));
    }
  }
  host.replaceChildren(svg);
}

function drawMinimap(window: WindowView | undefined, options: MinimapRectOptions): boolean {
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

export function updatePaneMinimapSwipe(window: WindowView | undefined, state: SwipeProgress | null): void {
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

export function syncPaneMinimapIfVisible(window: WindowView | undefined, activeBlockId: string | undefined): void {
  const host = getHost();
  if (!host || !host.classList.contains("is-visible") || swiping) return;
  if (!drawMinimap(window, { activeBlockId })) {
    hidePaneMinimap();
  }
}
