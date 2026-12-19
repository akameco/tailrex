import { orderedBlocks, type LayoutNode, type WindowView } from "./model";

export const MINIMAP_WIDTH = 56;
export const MINIMAP_HEIGHT = 38;
export const MINIMAP_GAP = 2.5;
export const MINIMAP_RADIUS = 2.5;
export const MINIMAP_HOLD_MS = 1400;
export const MINIMAP_SWIPE_CANCEL_HOLD_MS = 650;

export type MinimapCell = {
  blockId: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type MinimapSwipe = {
  fromBlockId: string;
  toBlockId: string | null;
  progress: number;
};

export type MinimapSvgRect = {
  blockId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rx: number;
  activeOpacity: number;
};

export type MinimapRectOptions = {
  activeBlockId?: string | null;
  swipe?: MinimapSwipe | null;
  width?: number;
  height?: number;
  gap?: number;
  radius?: number;
};

type Rect = { x: number; y: number; w: number; h: number };

const UNIT_RECT: Rect = { x: 0, y: 0, w: 1, h: 1 };
const EDGE_EPSILON = 1e-4;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));
const round2 = (value: number) => Math.round(value * 100) / 100;

function parseRect(raw: number[] | undefined): Rect | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const [x, y, w, h] = raw;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h)
  )
    return null;
  if (w! <= 0 || h! <= 0) return null;
  return { x: x!, y: y!, w: w!, h: h! };
}

function clampRect(rect: Rect): Rect | null {
  const left = clamp(rect.x, 0, 1);
  const top = clamp(rect.y, 0, 1);
  const right = clamp(rect.x + rect.w, 0, 1);
  const bottom = clamp(rect.y + rect.h, 0, 1);
  const w =
    left === rect.x && right === rect.x + rect.w ? rect.w : right - left;
  const h =
    top === rect.y && bottom === rect.y + rect.h ? rect.h : bottom - top;
  if (w <= 0 || h <= 0) return null;
  return { x: left, y: top, w, h };
}

function splitRect(rect: Rect, direction: string, ratio: number): [Rect, Rect] {
  const r = clamp(Number.isFinite(ratio) ? ratio : 0.5, 0.05, 0.95);
  if (direction === "vertical") {
    const topH = rect.h * r;
    return [
      { x: rect.x, y: rect.y, w: rect.w, h: topH },
      { x: rect.x, y: rect.y + topH, w: rect.w, h: rect.h - topH },
    ];
  }
  const leftW = rect.w * r;
  return [
    { x: rect.x, y: rect.y, w: leftW, h: rect.h },
    { x: rect.x + leftW, y: rect.y, w: rect.w - leftW, h: rect.h },
  ];
}

function evenRowRects(container: Rect, count: number): Rect[] {
  if (count <= 0) return [];
  const step = container.w / count;
  return Array.from({ length: count }, (_, i) => ({
    x: container.x + step * i,
    y: container.y,
    w: step,
    h: container.h,
  }));
}

function collectLayoutCells(
  node: LayoutNode | undefined,
  fallbackRect: Rect,
  seen: Set<string>,
  out: MinimapCell[],
): void {
  if (!node) return;
  const rect = parseRect(node.rect) ?? fallbackRect;

  if (node.block_id) {
    if (seen.has(node.block_id)) return;
    const clamped = clampRect(rect);
    if (!clamped) return;
    seen.add(node.block_id);
    out.push({ blockId: node.block_id, ...clamped });
    return;
  }

  const children = node.children ?? [];
  if (children.length > 0) {
    const slices = evenRowRects(rect, children.length);
    for (let i = 0; i < children.length; i++) {
      collectLayoutCells(children[i], slices[i]!, seen, out);
    }
    return;
  }

  const before = node.split?.before ?? node.before ?? node.first;
  const after = node.split?.after ?? node.after ?? node.second;
  if (!node.split && !before && !after) return;

  const [beforeRect, afterRect] = splitRect(
    rect,
    node.split?.direction ?? "horizontal",
    node.split?.ratio ?? 0.5,
  );
  collectLayoutCells(before, beforeRect, seen, out);
  collectLayoutCells(after, afterRect, seen, out);
}

export function extractWindowMinimapCells(
  window: WindowView | undefined,
): MinimapCell[] {
  if (!window) return [];
  const out: MinimapCell[] = [];
  const seen = new Set<string>();

  for (const layer of window.layers ?? []) {
    if (layer.state === "minimized") continue;
    const bounds = clampRect(parseRect(layer.bounds) ?? UNIT_RECT) ?? UNIT_RECT;
    if (layer.layout) {
      collectLayoutCells(layer.layout, bounds, seen, out);
      continue;
    }
    const blocks = (layer.blocks ?? []).filter((b) => !seen.has(b.block_id));
    const slices = evenRowRects(bounds, blocks.length);
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i]!;
      seen.add(block.block_id);
      out.push({ blockId: block.block_id, ...slices[i]! });
    }
  }

  if (out.length === 0) {
    const blocks = orderedBlocks(window);
    const slices = evenRowRects(UNIT_RECT, blocks.length);
    for (let i = 0; i < blocks.length; i++) {
      out.push({ blockId: blocks[i]!.block_id, ...slices[i]! });
    }
  }

  return out.length >= 2 ? out : [];
}

function resolveActiveOpacity(
  blockId: string,
  options: MinimapRectOptions,
): number {
  const { swipe, activeBlockId } = options;
  if (swipe) {
    const p = clamp(swipe.progress, 0, 1);
    if (!swipe.toBlockId) return blockId === swipe.fromBlockId ? 1 : 0;
    if (blockId === swipe.fromBlockId) return 1 - p;
    if (blockId === swipe.toBlockId) return p;
    return 0;
  }
  return blockId === activeBlockId ? 1 : 0;
}

export function computeMinimapRects(
  cells: readonly MinimapCell[],
  options: MinimapRectOptions = {},
): MinimapSvgRect[] {
  const width = options.width ?? MINIMAP_WIDTH;
  const height = options.height ?? MINIMAP_HEIGHT;
  const halfGap = (options.gap ?? MINIMAP_GAP) / 2;
  const radius = options.radius ?? MINIMAP_RADIUS;

  return cells.map((cell) => {
    const left = cell.x * width + (cell.x > EDGE_EPSILON ? halfGap : 0);
    const right =
      (cell.x + cell.w) * width -
      (cell.x + cell.w < 1 - EDGE_EPSILON ? halfGap : 0);
    const top = cell.y * height + (cell.y > EDGE_EPSILON ? halfGap : 0);
    const bottom =
      (cell.y + cell.h) * height -
      (cell.y + cell.h < 1 - EDGE_EPSILON ? halfGap : 0);
    const w = Math.max(2, right - left);
    const h = Math.max(2, bottom - top);
    const rx = Math.min(radius, w / 2, h / 2);

    return {
      blockId: cell.blockId,
      x: round2(left),
      y: round2(top),
      w: round2(w),
      h: round2(h),
      rx: round2(rx),
      activeOpacity: round2(resolveActiveOpacity(cell.blockId, options)),
    };
  });
}
