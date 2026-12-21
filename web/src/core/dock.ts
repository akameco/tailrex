import { computeAxisScrollOffset } from "./math";

export type SheetPositionInput = {
  anchorRect: { left: number; right: number; top: number };
  boundsRect: { left: number; right: number; top: number };
  align: "left" | "right";
  preferredMaxWidth: number;
  minWidth?: number;
  margin?: number;
  gap?: number;
};

export type SheetPosition = {
  left: number;
  top: number;
  maxWidth: number;
  maxHeight: number;
};

export type VerticalScrollInput = {
  itemTop: number;
  itemHeight: number;
  containerScrollTop: number;
  containerClientHeight: number;
  containerScrollHeight: number;
  padding?: number;
};

/**
 * Compute anchored popover coordinates and maximum bounds inside the main terminal area.
 */
export function computeSheetPosition({
  anchorRect,
  boundsRect,
  align,
  preferredMaxWidth,
  minWidth = 200,
  margin = 10,
  gap = 8,
}: SheetPositionInput): SheetPosition {
  const availableW = Math.max(
    minWidth,
    Math.round(boundsRect.right - boundsRect.left - margin * 2),
  );
  const maxWidth = Math.min(preferredMaxWidth, availableW);
  const maxHeight = Math.max(
    160,
    Math.round(anchorRect.top - boundsRect.top - gap * 2),
  );
  const top = Math.round(anchorRect.top - gap);
  const left =
    align === "left"
      ? Math.round(
          Math.max(
            boundsRect.left + margin,
            Math.min(anchorRect.left, boundsRect.right - margin - minWidth),
          ),
        )
      : Math.round(
          Math.min(
            boundsRect.right - margin,
            Math.max(anchorRect.right, boundsRect.left + margin + minWidth),
          ),
        );
  return { left, top, maxWidth, maxHeight };
}

/**
 * Compute the next vertical scrollTop for a sheet list so the active item stays visible
 * without scrolling ancestor containers.
 */
export function computeVerticalScrollTop({
  itemTop,
  itemHeight,
  containerScrollTop,
  containerClientHeight,
  containerScrollHeight,
  padding = 0,
}: VerticalScrollInput): number {
  return computeAxisScrollOffset({
    itemStart: itemTop,
    itemSize: itemHeight,
    containerScroll: containerScrollTop,
    containerSize: containerClientHeight,
    contentSize: containerScrollHeight,
    padding,
  });
}

function pickStackTools<Item, T extends string>(
  items: readonly Item[],
  getId: (item: Item) => string,
  getTool: (item: Item) => T,
  activeId?: string,
  max = 3,
): T[] {
  if (items.length === 0 || max <= 0) return [];
  const limit = Math.min(max, items.length);
  const activeIdx = activeId
    ? items.findIndex((item) => getId(item) === activeId)
    : -1;
  const firstIdx = activeIdx >= 0 ? activeIdx : 0;
  const first = items[firstIdx]!;
  const rest = items.filter((_, i) => i !== firstIdx);

  const result: T[] = [getTool(first)];
  const seen = new Set<T>(result);
  const usedIndices = new Set<number>();

  for (const [i, item] of rest.entries()) {
    if (result.length >= limit) break;
    const tool = getTool(item);
    if (!seen.has(tool)) {
      seen.add(tool);
      usedIndices.add(i);
      result.push(tool);
    }
  }

  for (const [i, item] of rest.entries()) {
    if (result.length >= limit) break;
    if (!usedIndices.has(i)) {
      result.push(getTool(item));
    }
  }

  return result;
}

/**
 * Pick up to `max` tool icons for the tab trigger stack, placing the active tab first
 * and preferring distinct tools before filling remaining slots with duplicates.
 */
export function pickTabStackTools<T extends string>(
  windows: readonly { windowId: string; tool: T }[],
  activeWindowId?: string,
  max = 3,
): T[] {
  return pickStackTools(
    windows,
    (w) => w.windowId,
    (w) => w.tool,
    activeWindowId,
    max,
  );
}

/**
 * Pick up to `max` tool icons for a tab row stack from its panes, placing the focused pane first
 * and preferring distinct tools before filling remaining slots with duplicates.
 */
export function pickPaneStackTools<T extends string>(
  panes: readonly { blockId: string; tool: T }[],
  focusedBlockId?: string,
  max = 3,
): T[] {
  return pickStackTools(
    panes,
    (p) => p.blockId,
    (p) => p.tool,
    focusedBlockId,
    max,
  );
}

/**
 * Pick the pane to display when selecting a tab, preferring an explicit pane,
 * the active pane when staying on the same tab, the last remembered pane for that tab,
 * and finally the server's focused pane or first pane.
 */
export function pickBlockId({
  blockIds,
  explicitBlockId,
  currentBlockId,
  rememberedBlockId,
  focusedBlockId,
}: {
  blockIds: readonly string[];
  explicitBlockId?: string;
  currentBlockId?: string;
  rememberedBlockId?: string;
  focusedBlockId?: string;
}): string | undefined {
  if (blockIds.length === 0) return undefined;
  for (const candidate of [
    explicitBlockId,
    currentBlockId,
    rememberedBlockId,
    focusedBlockId,
  ]) {
    if (candidate && blockIds.includes(candidate)) return candidate;
  }
  return blockIds[0];
}

export function computeDockTailRows({
  boxHeight,
  clearancePx,
  cellHeight,
}: {
  boxHeight: number;
  clearancePx: number;
  cellHeight: number;
}): number {
  if (clearancePx <= 0 || cellHeight <= 0 || boxHeight <= 0) return 0;
  const usableHeight = Math.max(0, boxHeight - clearancePx);
  const fittedRows = Math.floor(usableHeight / cellHeight);
  const overflowPx = Math.max(0, boxHeight - fittedRows * cellHeight);
  return Math.ceil(overflowPx / cellHeight);
}
