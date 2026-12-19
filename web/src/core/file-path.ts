export type ParsedFilePath = {
  path: string;
  line: number | null;
  column: number | null;
};
export type FilePathMatch = ParsedFilePath & { index: number; length: number };
export type TextRange = { start: number; end: number };

export const KNOWN_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  // Images
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "ico",
  "avif",
  "heic",
  "heif",
  "svg",
  "tiff",
  "tif",
  // Documents & data
  "pdf",
  "md",
  "markdown",
  "txt",
  "csv",
  "tsv",
  "json",
  "jsonc",
  "jsonl",
  "yaml",
  "yml",
  "toml",
  "xml",
  "html",
  "htm",
  "css",
  "scss",
  "less",
  "sql",
  "env",
  "ini",
  "conf",
  "cfg",
  "diff",
  "patch",
  "log",
  // Code
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "py",
  "rb",
  "go",
  "rs",
  "zig",
  "c",
  "h",
  "cc",
  "cpp",
  "hpp",
  "java",
  "kt",
  "swift",
  "sh",
  "bash",
  "zsh",
  "fish",
  "svelte",
  "vue",
  "astro",
  "php",
  "lua",
  "ex",
  "exs",
  "dart",
  "r",
  // Archives, office, media
  "zip",
  "tar",
  "gz",
  "tgz",
  "bz2",
  "xz",
  "7z",
  "rar",
  "dmg",
  "pkg",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "mp3",
  "wav",
  "m4a",
  "ogg",
  "mp4",
  "mov",
  "webm",
]);

export const KNOWN_EXTENSIONLESS_FILES: ReadonlySet<string> = new Set([
  "makefile",
  "dockerfile",
  "readme",
  "license",
  "changelog",
  "procfile",
  "gemfile",
  "rakefile",
]);

const TOKEN_CANDIDATE = /[^\s<>"'`|│()[\]{}「」『』（）【】《》〈〉,;、。]+/g;
export const LINK_DELIMITER_CHAR =
  /[\s<>"'`|│()[\]{}「」『』（）【】《》〈〉,;、。]/;
const EDGE_PUNCTUATION = new Set([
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
  "・",
]);
const DELETE_CHAR_CODE = 0x7f;
const FIRST_PRINTABLE_CHAR_CODE = 0x20;

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < FIRST_PRINTABLE_CHAR_CODE || code === DELETE_CHAR_CODE)
      return true;
  }
  return false;
}
const DIGITS_AND_SLASHES = /^[\d/]+$/;
const EXTENSION_IN_NAME = /[^./]\.([A-Za-z0-9]{1,12})$/;
const EXTENSION_ANY_DOT = /[^.]\.([A-Za-z0-9]{1,12})$/;
const ONLY_DIGITS = /^\d+$/;
const LINE_COL_SUFFIX = /:(\d+):(\d+)$/;
const LINE_ONLY_SUFFIX = /:(\d+)$/;
const HASH_LINE_SUFFIX = /#L(\d+)$/;
const KEY_VALUE_PREFIX = /^(?:--?[A-Za-z0-9_-]+|[A-Za-z_][A-Za-z0-9_-]*)=/;

export function hasPathStartCue(token: string): boolean {
  return (
    token.includes("/") ||
    token.includes(".") ||
    token.startsWith("~") ||
    /^https?:|^file:/i.test(token)
  );
}

export function startsNewLink(token: string): boolean {
  return /^(?:https?:\/\/|file:\/\/|\/|\.\.?\/|~\/|[•◦▪▸>])/.test(token);
}

export function endsWithPathExtension(token: string): boolean {
  const lastSlash = token.lastIndexOf("/");
  const tail = lastSlash >= 0 ? token.slice(lastSlash + 1) : token;
  if (!tail || tail.endsWith("/") || tail.endsWith(".")) return false;
  const parsed = splitLocationSuffix(tail);
  return (
    hasValidExtension(parsed.path, false) ||
    KNOWN_EXTENSIONLESS_FILES.has(parsed.path.toLowerCase())
  );
}

const MULTILINE_END_PUNCTUATION = new Set([
  ",",
  ";",
  "、",
  "。",
  ")",
  "]",
  "}",
  "」",
  "』",
  "）",
  "】",
  "》",
  "〉",
]);

export function unwrapMultilineSelection(
  text: string,
  allowLineCount = 6,
): { joined: string; lines: string[] } | null {
  if (!/[\r\n]/.test(text)) return null;
  const rawLines = text.split(/\r?\n/);
  while (rawLines.length > 0 && rawLines[0]!.trim() === "") rawLines.shift();
  while (rawLines.length > 0 && rawLines[rawLines.length - 1]!.trim() === "")
    rawLines.pop();
  if (rawLines.length < 2 || rawLines.length > allowLineCount) return null;

  const trimmedLines: string[] = [];
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) return null;
    trimmedLines.push(trimmed);
  }

  for (let i = 0; i + 1 < trimmedLines.length; i++) {
    const curr = trimmedLines[i]!;
    const next = trimmedLines[i + 1]!;
    if (MULTILINE_END_PUNCTUATION.has(curr[curr.length - 1]!)) return null;
    if (startsNewLink(next) || /^(?:[-*]\s)/.test(next)) return null;
  }

  return { joined: trimmedLines.join(""), lines: trimmedLines };
}

export function stripGitDiffPrefix(path: string): string | null {
  if ((path.startsWith("a/") || path.startsWith("b/")) && path.length > 2) {
    return path.slice(2);
  }
  return null;
}

function overlapsExcluded(
  start: number,
  end: number,
  excluded: readonly TextRange[],
): boolean {
  for (const range of excluded) {
    if (start < range.end && end > range.start) return true;
  }
  return false;
}

function trimToken(raw: string): { text: string; offset: number } {
  let start = 0;
  let end = raw.length;
  while (start < end) {
    const ch = raw[start]!;
    // Keep ./ and ../ prefixes intact when trimming leading punctuation
    if (
      ch === "." &&
      (raw.startsWith("./", start) || raw.startsWith("../", start))
    )
      break;
    if (!EDGE_PUNCTUATION.has(ch)) break;
    start += 1;
  }
  while (end > start && EDGE_PUNCTUATION.has(raw[end - 1]!)) {
    end -= 1;
  }
  return { text: raw.slice(start, end), offset: start };
}

function splitLocationSuffix(raw: string): ParsedFilePath {
  const hashMatch = HASH_LINE_SUFFIX.exec(raw);
  if (hashMatch) {
    const line = Number(hashMatch[1]);
    if (line >= 1) {
      return { path: raw.slice(0, hashMatch.index), line, column: null };
    }
  }
  const lineColMatch = LINE_COL_SUFFIX.exec(raw);
  if (lineColMatch) {
    const line = Number(lineColMatch[1]);
    const column = Number(lineColMatch[2]);
    if (line >= 1 && column >= 1) {
      return { path: raw.slice(0, lineColMatch.index), line, column };
    }
  }
  const lineOnlyMatch = LINE_ONLY_SUFFIX.exec(raw);
  if (lineOnlyMatch) {
    const line = Number(lineOnlyMatch[1]);
    if (line >= 1) {
      return { path: raw.slice(0, lineOnlyMatch.index), line, column: null };
    }
  }
  return { path: raw, line: null, column: null };
}

function decodeFileUrl(raw: string): ParsedFilePath | null {
  if (!raw.startsWith("file://")) return null;
  const parsed = URL.parse(raw);
  if (
    !parsed ||
    parsed.protocol !== "file:" ||
    (parsed.hostname !== "" && parsed.hostname !== "localhost")
  ) {
    return null;
  }
  let pathname = parsed.pathname;
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    // Keep raw pathname if percent-decoding fails
  }
  const loc = splitLocationSuffix(pathname);
  let line = loc.line;
  const column = loc.column;
  if (line === null && parsed.hash) {
    const hashMatch = HASH_LINE_SUFFIX.exec(parsed.hash);
    if (hashMatch) {
      const n = Number(hashMatch[1]);
      if (n >= 1) line = n;
    }
  }
  if (
    !loc.path ||
    loc.path === "/" ||
    loc.path.endsWith("/") ||
    hasControlChar(loc.path)
  )
    return null;
  return { path: loc.path, line, column };
}

function hasValidExtension(name: string, allowKnownOnly: boolean): boolean {
  const match = EXTENSION_ANY_DOT.exec(name);
  if (!match) return false;
  const ext = match[1]!;
  if (ONLY_DIGITS.test(ext)) return false;
  if (allowKnownOnly) return KNOWN_FILE_EXTENSIONS.has(ext.toLowerCase());
  return (
    EXTENSION_IN_NAME.test(name) || KNOWN_FILE_EXTENSIONS.has(ext.toLowerCase())
  );
}

function validateParsedPath(
  parsed: ParsedFilePath,
  allowBareCallCheck: boolean,
  followedByOpenParen: boolean,
): boolean {
  const { path } = parsed;
  if (
    !path ||
    path.endsWith("/") ||
    path === "." ||
    path === ".." ||
    hasControlChar(path)
  )
    return false;
  if (path.includes("://") || DIGITS_AND_SLASHES.test(path)) return false;

  if (path.startsWith("/")) {
    const segments = path.slice(1).split("/");
    if (segments.length < 2) return false;
    const last = segments.at(-1)!;
    return Boolean(last) && last !== "." && last !== "..";
  }

  if (
    path.startsWith("./") ||
    path.startsWith("../") ||
    path.startsWith("~/")
  ) {
    const segments = path.split("/").filter((s) => s.length > 0);
    if (segments.length < 2) return false;
    const last = segments.at(-1)!;
    return last !== "." && last !== "..";
  }

  if (path.includes("/")) {
    const segments = path.split("/");
    if (segments.some((s) => s.length === 0)) return false;
    const last = segments.at(-1)!;
    if (last === "." || last === "..") return false;
    if (hasValidExtension(last, false)) return true;
    if (KNOWN_EXTENSIONLESS_FILES.has(last.toLowerCase())) return true;
    return segments.length >= 3 && !path.startsWith("@");
  }

  if (allowBareCallCheck && followedByOpenParen) return false;
  return hasValidExtension(path, true);
}

function tryParseToken(
  raw: string,
  followedByOpenParen: boolean,
): ParsedFilePath | null {
  const fileUrl = decodeFileUrl(raw);
  if (fileUrl) return fileUrl;
  const parsed = splitLocationSuffix(raw);
  return validateParsedPath(parsed, true, followedByOpenParen) ? parsed : null;
}

export function findFilePaths(
  text: string,
  excludedRanges: readonly TextRange[] = [],
): FilePathMatch[] {
  const results: FilePathMatch[] = [];
  for (const match of text.matchAll(TOKEN_CANDIDATE)) {
    const raw = match[0];
    const tokenStart = match.index;
    const trimmed = trimToken(raw);
    if (!trimmed.text) continue;

    let start = tokenStart + trimmed.offset;
    let candidateText = trimmed.text;
    const keyPrefix = KEY_VALUE_PREFIX.exec(candidateText);
    if (keyPrefix && keyPrefix[0].length < candidateText.length) {
      const subTrimmed = trimToken(candidateText.slice(keyPrefix[0].length));
      if (subTrimmed.text) {
        start += keyPrefix[0].length + subTrimmed.offset;
        candidateText = subTrimmed.text;
      }
    }
    let end = start + candidateText.length;

    if (overlapsExcluded(start, end, excludedRanges)) continue;

    let parsed = tryParseToken(candidateText, text[end] === "(");
    if (!parsed) {
      const eqIndex = candidateText.lastIndexOf("=");
      if (eqIndex >= 0 && eqIndex + 1 < candidateText.length) {
        const subStart = start + eqIndex + 1;
        const subText = candidateText.slice(eqIndex + 1);
        const subTrimmed = trimToken(subText);
        if (subTrimmed.text) {
          start = subStart + subTrimmed.offset;
          candidateText = subTrimmed.text;
          end = start + candidateText.length;
          if (!overlapsExcluded(start, end, excludedRanges)) {
            parsed = tryParseToken(candidateText, text[end] === "(");
          }
        }
      }
    }

    if (!parsed) continue;
    results.push({ ...parsed, index: start, length: candidateText.length });
  }
  return results;
}

const SELECTION_WRAP_START = /^[\s<(["'`「『（【《〈]+/;
const SELECTION_WRAP_END = /[\s>\])}"'`」』）】》〉.,;!?、。]+$/;

function extractSingleLineFilePath(text: string): ParsedFilePath | null {
  if (!text || /[\r\n]/.test(text)) return null;
  let trimmed = text
    .replace(SELECTION_WRAP_START, "")
    .replace(SELECTION_WRAP_END, "");
  while (trimmed.endsWith(":")) trimmed = trimmed.slice(0, -1);
  if (!trimmed) return null;

  const matches = findFilePaths(trimmed);
  if (
    matches.length === 1 &&
    matches[0]!.index === 0 &&
    matches[0]!.length === trimmed.length
  ) {
    const m = matches[0]!;
    return { path: m.path, line: m.line, column: m.column };
  }

  const fileUrl = decodeFileUrl(trimmed);
  if (fileUrl) return fileUrl;

  const parsed = splitLocationSuffix(trimmed);
  const { path } = parsed;
  if (
    !path ||
    path.endsWith("/") ||
    path === "." ||
    path === ".." ||
    hasControlChar(path)
  )
    return null;
  if (path.includes("://") || DIGITS_AND_SLASHES.test(path)) return null;

  if (path.startsWith("/")) {
    const segments = path.slice(1).split("/");
    const last = segments.at(-1);
    return segments.length >= 2 && last && last !== "." && last !== ".."
      ? parsed
      : null;
  }

  if (
    path.startsWith("./") ||
    path.startsWith("../") ||
    path.startsWith("~/")
  ) {
    const segments = path.split("/").filter((s) => s.length > 0);
    const last = segments.at(-1);
    return segments.length >= 2 && last && last !== "." && last !== ".."
      ? parsed
      : null;
  }

  const last = path.includes("/")
    ? path.slice(path.lastIndexOf("/") + 1)
    : path;
  if (!last || last === "." || last === "..") return null;
  if (
    hasValidExtension(last, true) ||
    KNOWN_EXTENSIONLESS_FILES.has(last.toLowerCase())
  ) {
    return parsed;
  }
  return null;
}

export function extractFilePath(text: string): ParsedFilePath | null {
  if (!text) return null;
  if (!/[\r\n]/.test(text)) return extractSingleLineFilePath(text);

  const unwrapped = unwrapMultilineSelection(text);
  if (!unwrapped) return null;
  if (unwrapped.lines.every((line) => extractSingleLineFilePath(line) !== null))
    return null;

  const first = unwrapped.lines[0]!.replace(SELECTION_WRAP_START, "");
  if (
    !first.includes("/") &&
    !first.includes(".") &&
    !first.startsWith("~") &&
    !/^file:\/\//i.test(first)
  ) {
    return null;
  }
  return extractSingleLineFilePath(unwrapped.joined);
}
