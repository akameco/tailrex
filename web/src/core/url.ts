import { extractFilePath, findFilePaths } from "./file-path";
import type { Match } from "./search";

export type UrlMatch = { index: number; length: number; url: string };
export type TextSegment = { text: string; url: string | null; marked: boolean };

export type ExtractedLink =
  | { kind: "url"; url: string }
  | { kind: "file"; path: string; line: number | null; column: number | null };
export type LinkMatch = ExtractedLink & { index: number; length: number };
export type LinkTextSegment = { text: string; link: ExtractedLink | null; marked: boolean };

const URL_CANDIDATE = /https?:\/\/[^\s<>"'`|│\u3000]+/g;
const TRAILING_PUNCTUATION = new Set([".", ",", ";", ":", "!", "?", "'", '"', "、", "。", "「", "」", "（", "）", "【", "】", "『", "』", "《", "》", "〈", "〉", "・"]);
const MATCHING_OPEN_BRACKET: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
const WRAP_PREFIX = /^[\s<(["'`「『（【《〈]*$/;
const WRAP_SUFFIX = /^[\s>\])}"'`」』）】》〉.,;:!?、。]*$/;

function countChar(text: string, target: string): number {
  let count = 0;
  for (const ch of text) if (ch === target) count += 1;
  return count;
}

function trimUrlCandidate(raw: string): string {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1]!;
    if (TRAILING_PUNCTUATION.has(ch)) {
      end -= 1;
      continue;
    }
    const open = MATCHING_OPEN_BRACKET[ch];
    if (open) {
      const slice = raw.slice(0, end);
      if (countChar(slice, ch) > countChar(slice, open)) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return raw.slice(0, end);
}

export function findUrls(text: string): UrlMatch[] {
  const results: UrlMatch[] = [];
  for (const match of text.matchAll(URL_CANDIDATE)) {
    const candidate = trimUrlCandidate(match[0]);
    const parsed = URL.parse(candidate);
    if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.hostname.length === 0) continue;
    results.push({ index: match.index, length: candidate.length, url: candidate });
  }
  return results;
}

export function extractUrl(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return null;
  const matches = findUrls(trimmed);
  if (matches.length !== 1) return null;
  const match = matches[0]!;
  const prefix = trimmed.slice(0, match.index);
  const suffix = trimmed.slice(match.index + match.length);
  return WRAP_PREFIX.test(prefix) && WRAP_SUFFIX.test(suffix) ? match.url : null;
}

function splitSegmentBounds<T extends { index: number; length: number }>(
  text: string,
  items: readonly T[],
  matches: readonly Match[],
): Array<{ start: number; end: number; item: T | null; marked: boolean }> {
  if (!text) return [];
  const points = new Set<number>([0, text.length]);
  for (const item of items) {
    points.add(item.index);
    points.add(item.index + item.length);
  }
  for (const m of matches) {
    const start = Math.max(0, Math.min(text.length, m.index));
    const end = Math.max(start, Math.min(text.length, m.index + m.length));
    points.add(start);
    points.add(end);
  }
  const sorted = [...points].sort((a, b) => a - b);
  const segments: Array<{ start: number; end: number; item: T | null; marked: boolean }> = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const start = sorted[i]!;
    const end = sorted[i + 1]!;
    if (start >= end) continue;
    const item = items.find((u) => start >= u.index && end <= u.index + u.length) ?? null;
    const marked = matches.some((m) => start >= m.index && end <= m.index + m.length);
    segments.push({ start, end, item, marked });
  }
  return segments;
}

export function buildTextSegments(text: string, matches: readonly Match[]): TextSegment[] {
  return splitSegmentBounds(text, findUrls(text), matches).map(({ start, end, item, marked }) => ({
    text: text.slice(start, end),
    url: item?.url ?? null,
    marked,
  }));
}

export function findLinks(text: string): LinkMatch[] {
  const urls = findUrls(text);
  const excluded = urls.map((u) => ({ start: u.index, end: u.index + u.length }));
  const files = findFilePaths(text, excluded);
  const links: LinkMatch[] = [
    ...urls.map((u) => ({ kind: "url" as const, url: u.url, index: u.index, length: u.length })),
    ...files.map((f) => ({ kind: "file" as const, path: f.path, line: f.line, column: f.column, index: f.index, length: f.length })),
  ];
  links.sort((a, b) => a.index - b.index);
  return links;
}

export function extractLink(text: string): ExtractedLink | null {
  const url = extractUrl(text);
  if (url !== null) return { kind: "url", url };
  const file = extractFilePath(text);
  return file ? { kind: "file", ...file } : null;
}

function toExtractedLink(match: LinkMatch): ExtractedLink {
  return match.kind === "url"
    ? { kind: "url", url: match.url }
    : { kind: "file", path: match.path, line: match.line, column: match.column };
}

export function buildLinkSegments(text: string, matches: readonly Match[]): LinkTextSegment[] {
  return splitSegmentBounds(text, findLinks(text), matches).map(({ start, end, item, marked }) => ({
    text: text.slice(start, end),
    link: item ? toExtractedLink(item) : null,
    marked,
  }));
}
