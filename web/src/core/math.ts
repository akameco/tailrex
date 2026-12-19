export type AxisScrollInput = {
  itemStart: number;
  itemSize: number;
  containerScroll: number;
  containerSize: number;
  contentSize: number;
  padding?: number;
};

/** Clamp a numeric value into `[min, max]`. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Compute the next scroll offset along one axis so `[itemStart, itemStart + itemSize]`
 * remains visible within `[0, maxScroll]`.
 */
export function computeAxisScrollOffset({
  itemStart,
  itemSize,
  containerScroll,
  containerSize,
  contentSize,
  padding = 0,
}: AxisScrollInput): number {
  const maxScroll = Math.max(0, contentSize - containerSize);
  if (maxScroll === 0) return 0;
  const start = itemStart - padding;
  const end = itemStart + itemSize + padding;
  let next = containerScroll;
  if (start < containerScroll) next = start;
  else if (end > containerScroll + containerSize) next = end - containerSize;
  return clamp(next, 0, maxScroll);
}

/**
 * Extract the executable basename from a raw command or path token.
 */
export function extractProcessBaseName(
  raw: string,
  stripExtension?: RegExp,
): string {
  const firstToken = raw.trim().split(/\s+/)[0] ?? "";
  const slashIndex = Math.max(
    firstToken.lastIndexOf("/"),
    firstToken.lastIndexOf("\\"),
  );
  const base = (
    slashIndex >= 0 ? firstToken.slice(slashIndex + 1) : firstToken
  ).replace(/^-+/, "");
  return stripExtension ? base.replace(stripExtension, "") : base;
}
