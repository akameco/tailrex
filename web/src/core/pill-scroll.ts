import { computeAxisScrollOffset } from "./math";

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
  return computeAxisScrollOffset({
    itemStart: itemLeft,
    itemSize: itemWidth,
    containerScroll: containerScrollLeft,
    containerSize: containerClientWidth,
    contentSize: containerScrollWidth,
    padding,
  });
}
