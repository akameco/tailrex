export function dropIndex(
  mids: readonly number[],
  from: number,
  center: number,
): number {
  let to = 0;
  for (let i = 0; i < mids.length; i++) {
    if (i !== from && mids[i]! < center) to++;
  }
  return to;
}

export function shiftDirection(
  index: number,
  from: number,
  to: number,
): -1 | 0 | 1 {
  if (from < index && index <= to) return -1;
  if (to <= index && index < from) return 1;
  return 0;
}

export function moveItem<T>(
  items: readonly T[],
  from: number,
  to: number,
): T[] {
  if (from === to) return [...items];
  return items.toSpliced(from, 1).toSpliced(to, 0, items[from]!);
}
