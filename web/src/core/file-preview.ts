import { KNOWN_EXTENSIONLESS_FILES } from "./file-path";

export const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
export const MAX_INLINE_IMAGE_BYTES = 30 * 1024 * 1024;
export const MAX_INLINE_TEXT_BYTES = 2 * 1024 * 1024;
export const INLINE_TEXT_PREVIEW_BYTES = 256 * 1024;

// SVG and HTML are intentionally excluded from inline images to avoid rendering active content as images.
const SAFE_IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
  avif: "image/avif",
};

const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  "svg",
  "html",
  "htm",
  "xml",
  "json",
  "jsonc",
  "jsonl",
  "md",
  "markdown",
  "txt",
  "csv",
  "tsv",
  "yaml",
  "yml",
  "toml",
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
  "gitignore",
  "editorconfig",
]);

const SAFE_DOWNLOAD_MIME: Record<string, string> = {
  ...SAFE_IMAGE_MIME,
  pdf: "application/pdf",
  json: "application/json",
  txt: "text/plain;charset=utf-8",
  log: "text/plain;charset=utf-8",
  csv: "text/csv;charset=utf-8",
  md: "text/markdown;charset=utf-8",
  zip: "application/zip",
  gz: "application/gzip",
  tar: "application/x-tar",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
};

const TEXT_PROBE_BYTES = 8192;
const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });
const utf8LenientDecoder = new TextDecoder("utf-8", { fatal: false });

export type ClassifiedFile =
  | { kind: "image"; mime: string }
  | { kind: "text"; mime: string; text: string; truncated: boolean }
  | { kind: "binary"; mime: string };

export function fileExtension(name: string): string {
  const base = name.slice(name.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  if (dot < 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

function hasNullByte(bytes: Uint8Array, limit: number): boolean {
  const len = Math.min(bytes.byteLength, limit);
  for (let i = 0; i < len; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function looksLikeText(bytes: Uint8Array): boolean {
  const len = Math.min(bytes.byteLength, TEXT_PROBE_BYTES);
  if (len === 0) return true;
  let suspicious = 0;
  for (let i = 0; i < len; i++) {
    const b = bytes[i]!;
    if (b === 0) return false;
    if (
      (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x1b) ||
      b === 0x7f
    ) {
      suspicious += 1;
    }
  }
  return suspicious / len <= 0.1;
}

function utf8LeadByteLength(byte: number): number {
  if (byte < 0x80) return 1;
  if ((byte & 0xe0) === 0xc0) return 2;
  if ((byte & 0xf0) === 0xe0) return 3;
  if ((byte & 0xf8) === 0xf0) return 4;
  return 1;
}

function sliceUtf8Prefix(bytes: Uint8Array, maxBytes: number): Uint8Array {
  if (bytes.byteLength <= maxBytes) return bytes;
  let cut = maxBytes;
  let back = maxBytes - 1;
  while (back >= 0 && maxBytes - back <= 4 && (bytes[back]! & 0xc0) === 0x80) {
    back -= 1;
  }
  if (back >= 0 && maxBytes - back <= 4) {
    const expected = utf8LeadByteLength(bytes[back]!);
    if (back + expected > maxBytes) {
      cut = back;
    }
  }
  return bytes.subarray(0, cut);
}

function isKnownTextName(name: string, ext: string): boolean {
  if (TEXT_EXTENSIONS.has(ext)) return true;
  const base = name.slice(name.lastIndexOf("/") + 1).toLowerCase();
  return KNOWN_EXTENSIONLESS_FILES.has(base);
}

function safeDownloadMime(ext: string): string {
  return SAFE_DOWNLOAD_MIME[ext] ?? "application/octet-stream";
}

export function classifyFile(name: string, bytes: Uint8Array): ClassifiedFile {
  const ext = fileExtension(name);
  const imageMime = SAFE_IMAGE_MIME[ext];
  if (imageMime && bytes.byteLength <= MAX_INLINE_IMAGE_BYTES) {
    return { kind: "image", mime: imageMime };
  }

  const knownText = isKnownTextName(name, ext);
  const nullFree = !hasNullByte(bytes, TEXT_PROBE_BYTES);
  if ((knownText && nullFree) || looksLikeText(bytes)) {
    const truncated = bytes.byteLength > MAX_INLINE_TEXT_BYTES;
    const sample = truncated
      ? sliceUtf8Prefix(bytes, INLINE_TEXT_PREVIEW_BYTES)
      : bytes;
    try {
      const text = utf8FatalDecoder.decode(sample);
      return {
        kind: "text",
        mime: "text/plain;charset=utf-8",
        text,
        truncated,
      };
    } catch {
      if (knownText && nullFree) {
        const text = utf8LenientDecoder.decode(sample);
        return {
          kind: "text",
          mime: "text/plain;charset=utf-8",
          text,
          truncated,
        };
      }
    }
  }

  return { kind: "binary", mime: safeDownloadMime(ext) };
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
}

export function splitTextAroundLine(
  text: string,
  line: number,
): { before: string; target: string; after: string } | null {
  if (!Number.isInteger(line) || line < 1) return null;
  let currentLine = 1;
  let start = 0;
  while (currentLine < line) {
    const nextNewline = text.indexOf("\n", start);
    if (nextNewline < 0) return null;
    start = nextNewline + 1;
    currentLine += 1;
  }
  const endNewline = text.indexOf("\n", start);
  const rawEnd = endNewline < 0 ? text.length : endNewline;
  const targetEnd =
    rawEnd > start && text[rawEnd - 1] === "\r" ? rawEnd - 1 : rawEnd;
  return {
    before: text.slice(0, start),
    target: text.slice(start, targetEnd),
    after: text.slice(targetEnd),
  };
}
