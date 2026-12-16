export type HorizontalScrollInput = {
  itemLeft: number;
  itemWidth: number;
  containerScrollLeft: number;
  containerClientWidth: number;
  containerScrollWidth: number;
  padding?: number;
};

/**
 * Compute the next horizontal scrollLeft for a pill container so the active item stays visible
 * without scrolling ancestor containers.
 */
export function computeContainerScrollLeft({
  itemLeft,
  itemWidth,
  containerScrollLeft,
  containerClientWidth,
  containerScrollWidth,
  padding = 0,
}: HorizontalScrollInput): number {
  const maxScroll = Math.max(0, containerScrollWidth - containerClientWidth);
  if (maxScroll === 0) return 0;
  const start = itemLeft - padding;
  const end = itemLeft + itemWidth + padding;
  let next = containerScrollLeft;
  if (start < containerScrollLeft) next = start;
  else if (end > containerScrollLeft + containerClientWidth) next = end - containerClientWidth;
  return Math.min(maxScroll, Math.max(0, next));
}
