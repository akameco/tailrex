export const SEEN_DONE_LIMIT = 300;
const MAX_BLOCK_ID_LENGTH = 128;
const MAX_STAMP_LENGTH = 64;

export type SeenMark = { blockId: string; updatedAt: string };

const timeOf = (stamp: string) => Date.parse(stamp) || 0;

function evictionTimeOf(stamp: string) {
  const time = Date.parse(stamp);
  return Number.isNaN(time) ? Number.MAX_SAFE_INTEGER : time;
}

function dropOldest(seen: Map<string, string>) {
  let oldest: string | undefined;
  let oldestTime = Infinity;
  for (const [blockId, updatedAt] of seen) {
    const time = evictionTimeOf(updatedAt);
    if (time < oldestTime) {
      oldest = blockId;
      oldestTime = time;
    }
  }
  if (oldest !== undefined) seen.delete(oldest);
}

export function applySeenMark(
  seen: Map<string, string>,
  { blockId, updatedAt }: SeenMark,
): boolean {
  const current = seen.get(blockId);
  if (current === updatedAt) return false;
  if (current !== undefined && timeOf(updatedAt) < timeOf(current))
    return false;
  seen.set(blockId, updatedAt);
  while (seen.size > SEEN_DONE_LIMIT) dropOldest(seen);
  return seen.get(blockId) === updatedAt;
}

function parseSeenMark(blockId: string, updatedAt: unknown): SeenMark | null {
  if (blockId.length === 0 || blockId.length > MAX_BLOCK_ID_LENGTH) return null;
  if (typeof updatedAt !== "string" || updatedAt.length > MAX_STAMP_LENGTH)
    return null;
  return { blockId, updatedAt };
}

export function seenMapOf(record: unknown): Map<string, string> {
  const seen = new Map<string, string>();
  if (typeof record !== "object" || record === null || Array.isArray(record))
    return seen;
  for (const [blockId, updatedAt] of Object.entries(record)) {
    const mark = parseSeenMark(blockId, updatedAt);
    if (!mark) continue;
    const current = seen.get(mark.blockId);
    if (current !== undefined && timeOf(mark.updatedAt) < timeOf(current))
      continue;
    seen.set(mark.blockId, mark.updatedAt);
  }
  if (seen.size > SEEN_DONE_LIMIT) {
    const byAge = [...seen.entries()]
      .map(([blockId, updatedAt]) => ({
        blockId,
        time: evictionTimeOf(updatedAt),
      }))
      .toSorted((a, b) => a.time - b.time);
    const excess = seen.size - SEEN_DONE_LIMIT;
    for (let i = 0; i < excess; i++) {
      seen.delete(byAge[i]!.blockId);
    }
  }
  return seen;
}

export const marksOf = (seen: Map<string, string>): SeenMark[] =>
  [...seen].map(([blockId, updatedAt]) => ({ blockId, updatedAt }));
