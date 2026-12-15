export type Match = { index: number; length: number };

export const MATCH_LIMIT = 5000;

export function findMatches(text: string, query: string, limit = MATCH_LIMIT): Match[] {
  if (!query) return [];
  return text
    .matchAll(new RegExp(RegExp.escape(query), "giu"))
    .take(limit)
    .map((match) => ({ index: match.index, length: match[0].length }))
    .toArray();
}

export function splitByMatches(text: string, matches: Match[]): { plain: string[]; marked: string[] } {
  const plain: string[] = [];
  let from = 0;
  for (const { index, length } of matches) {
    plain.push(text.slice(from, index));
    from = index + length;
  }
  plain.push(text.slice(from));
  return { plain, marked: matches.map(({ index, length }) => text.slice(index, index + length)) };
}

export const wrapIndex = (index: number, count: number) => ((index % count) + count) % count;
