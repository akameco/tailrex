import {
  LINK_DELIMITER_CHAR,
  endsWithPathExtension,
  extractFilePath,
  findFilePaths,
  hasPathStartCue,
  startsNewLink,
  unwrapMultilineSelection,
} from "./file-path";

export type UrlMatch = { index: number; length: number; url: string };

export type ExtractedLink =
  | { kind: "url"; url: string }
  | { kind: "file"; path: string; line: number | null; column: number | null };
export type LinkMatch = ExtractedLink & { index: number; length: number };

const URL_CANDIDATE = /https?:\/\/[^\s<>"'`|│\u3000]+/g;
const TRAILING_PUNCTUATION = new Set([
  ".",
  ",",
  ";",
  ":",
  "!",
  "?",
  "'",
  '"',
  "、",
  "。",
  "「",
  "」",
  "（",
  "）",
  "【",
  "】",
  "『",
  "』",
  "《",
  "》",
  "〈",
  "〉",
  "・",
]);
const MATCHING_OPEN_BRACKET: Record<string, string> = {
  ")": "(",
  "]": "[",
  "}": "{",
};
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
    if (
      !parsed ||
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.hostname.length === 0
    )
      continue;
    results.push({
      index: match.index,
      length: candidate.length,
      url: candidate,
    });
  }
  return results;
}

function extractSingleLineUrl(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return null;
  const matches = findUrls(trimmed);
  if (matches.length !== 1) return null;
  const match = matches[0]!;
  const prefix = trimmed.slice(0, match.index);
  const suffix = trimmed.slice(match.index + match.length);
  return WRAP_PREFIX.test(prefix) && WRAP_SUFFIX.test(suffix)
    ? match.url
    : null;
}

export function extractUrl(text: string): string | null {
  if (!text) return null;
  if (!/[\r\n]/.test(text)) return extractSingleLineUrl(text);

  const unwrapped = unwrapMultilineSelection(text);
  if (!unwrapped) return null;
  if (unwrapped.lines.every((line) => extractSingleLineUrl(line) !== null))
    return null;

  const first = unwrapped.lines[0]!.replace(/^[\s<(["'`「『（【《〈]+/, "");
  if (!/^https?:\/\//i.test(first)) return null;
  return extractSingleLineUrl(unwrapped.joined);
}

function findLinksInLine(text: string): LinkMatch[] {
  const urls = findUrls(text);
  const excluded = urls.map((u) => ({
    start: u.index,
    end: u.index + u.length,
  }));
  const files = findFilePaths(text, excluded);
  const links: LinkMatch[] = [
    ...urls.map((u) => ({
      kind: "url" as const,
      url: u.url,
      index: u.index,
      length: u.length,
    })),
    ...files.map((f) => ({
      kind: "file" as const,
      path: f.path,
      line: f.line,
      column: f.column,
      index: f.index,
      length: f.length,
    })),
  ];
  links.sort((a, b) => a.index - b.index);
  return links;
}

function trailingDelimiterSplit(text: string): string {
  for (let i = text.length - 1; i >= 0; i--) {
    if (LINK_DELIMITER_CHAR.test(text[i]!)) return text.slice(i + 1);
  }
  return text;
}

function leadingDelimiterHead(text: string): string {
  for (let i = 0; i < text.length; i++) {
    if (LINK_DELIMITER_CHAR.test(text[i]!)) return text.slice(0, i);
  }
  return text;
}

export function canJoinWrappedTokenBoundary(
  upper: string,
  lowerTrimmedStart: string,
): boolean {
  if (!upper || !lowerTrimmedStart) return false;
  if (LINK_DELIMITER_CHAR.test(upper[upper.length - 1]!)) return false;
  if (LINK_DELIMITER_CHAR.test(lowerTrimmedStart[0]!)) return false;

  const upperTail = trailingDelimiterSplit(upper);
  const lowerHead = leadingDelimiterHead(lowerTrimmedStart);
  if (!upperTail || !lowerHead) return false;
  if (!hasPathStartCue(upperTail) || startsNewLink(lowerHead)) return false;

  if (/^https?:\/\//i.test(upperTail)) {
    const parsed = URL.parse(upperTail);
    const hasPath = parsed
      ? parsed.pathname.length > 1 || upperTail.endsWith("/")
      : false;
    return hasPath || upperTail.endsWith("/") || upperTail.endsWith(".");
  }

  if (endsWithPathExtension(upperTail) && !/^\.[A-Za-z0-9]/.test(lowerHead)) {
    return false;
  }
  return true;
}

export function findLinks(text: string): LinkMatch[] {
  if (!text.includes("\n")) return findLinksInLine(text);

  type LineSpan = {
    start: number;
    text: string;
    afterIndentStart: number;
    trimmedLeftText: string;
  };
  const spans: LineSpan[] = [];
  let cursor = 0;
  for (const part of text.split("\n")) {
    const rawLine = part.endsWith("\r") ? part.slice(0, -1) : part;
    const indentLen = rawLine.length - rawLine.replace(/^[ \t]*/, "").length;
    spans.push({
      start: cursor,
      text: rawLine,
      afterIndentStart: cursor + indentLen,
      trimmedLeftText: rawLine.slice(indentLen),
    });
    cursor += part.length + 1;
  }

  const results: LinkMatch[] = [];
  let i = 0;
  while (i < spans.length) {
    let chunk = spans[i]!.text;
    const origIndices: number[] = [];
    for (let k = 0; k < spans[i]!.text.length; k++)
      origIndices.push(spans[i]!.start + k);

    let j = i;
    while (
      j + 1 < spans.length &&
      canJoinWrappedTokenBoundary(spans[j]!.text, spans[j + 1]!.trimmedLeftText)
    ) {
      const next = spans[j + 1]!;
      chunk += next.trimmedLeftText;
      for (let k = 0; k < next.trimmedLeftText.length; k++)
        origIndices.push(next.afterIndentStart + k);
      j += 1;
    }

    for (const match of findLinksInLine(chunk)) {
      const origStart = origIndices[match.index];
      const origLast = origIndices[match.index + match.length - 1];
      if (origStart === undefined || origLast === undefined) continue;
      results.push({
        ...match,
        index: origStart,
        length: origLast - origStart + 1,
      });
    }
    i = j + 1;
  }
  return results;
}

export function extractLink(text: string): ExtractedLink | null {
  const url = extractUrl(text);
  if (url !== null) return { kind: "url", url };
  const file = extractFilePath(text);
  return file ? { kind: "file", ...file } : null;
}

// An OSC 8 URI, which the program chose and the screen may not show: only
// web pages and files open, never javascript: or other schemes.
export function linkFromUri(uri: string): ExtractedLink | null {
  const parsed = URL.parse(uri);
  if (!parsed) return null;
  if (parsed.protocol === "http:" || parsed.protocol === "https:")
    return parsed.hostname ? { kind: "url", url: parsed.href } : null;
  if (parsed.protocol !== "file:") return null;
  try {
    const path = decodeURIComponent(parsed.pathname);
    return path ? { kind: "file", path, line: null, column: null } : null;
  } catch {
    return null;
  }
}
