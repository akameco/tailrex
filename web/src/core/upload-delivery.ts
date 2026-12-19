import { pastedPaths, shellQuote } from "./shell";
import type { ToolId } from "./tool-icon";

export const AI_TUI_TOOLS: ReadonlySet<ToolId> = new Set<ToolId>([
  "claude",
  "antigravity",
  "codex",
  "gemini",
  "opencode",
  "copilot",
  "cursor",
  "aider",
  "amp",
]);

export const MAX_INLINE_TEXT_BYTES = 256 * 1024;

const IMAGE_EXTENSIONS =
  /\.(png|jpe?g|gif|webp|bmp|tiff?|avif|heic|heif|svg)$/i;
const TEXT_EXTENSIONS =
  /\.(txt|log|out|err|md|markdown|json|jsonl|ndjson|ya?ml|toml|ini|conf|cfg|env|csv|tsv|xml|html?|css|scss|less|js|mjs|cjs|jsx|ts|mts|cts|tsx|py|rb|go|rs|java|kt|kts|swift|c|cc|cpp|h|hpp|cs|php|sh|bash|zsh|fish|sql|graphql|gql|diff|patch|stacktrace|trace)$/i;

const INLINE_TEXT_MIMES = new Set([
  "application/json",
  "application/xml",
  "application/javascript",
  "application/typescript",
  "application/x-javascript",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/x-sh",
  "application/sql",
  "application/graphql",
  "application/x-ndjson",
]);

const BRACKETED_PASTE_MARKERS = ["\x1b[200~", "\x1b[201~"];
const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });

export type FilePickerOptions = {
  accept?: string;
  capture?: string;
  multiple?: boolean;
};

export const PHOTO_PICKER_OPTIONS: FilePickerOptions = {
  accept: "image/*",
  multiple: true,
};
export const CAMERA_PICKER_OPTIONS: FilePickerOptions = {
  accept: "image/*",
  capture: "environment",
  multiple: false,
};
export const FILE_PICKER_OPTIONS: FilePickerOptions = { multiple: true };

export type PreparedUpload =
  | { kind: "inline-text"; text: string }
  | { kind: "image-path"; path: string }
  | { kind: "file-path"; path: string };

export type DeliveryStep =
  { kind: "paste"; text: string } | { kind: "text"; text: string };

export const isAiTuiTool = (tool: ToolId): boolean => AI_TUI_TOOLS.has(tool);

export function isImageFile(file: Pick<File, "name" | "type">): boolean {
  return (
    file.type.toLowerCase().startsWith("image/") ||
    IMAGE_EXTENSIONS.test(file.name)
  );
}

export function isInlineTextCandidate(
  file: Pick<File, "name" | "type" | "size">,
  maxBytes = MAX_INLINE_TEXT_BYTES,
): boolean {
  if (file.size <= 0 || file.size > maxBytes) return false;
  if (isImageFile(file)) return false;
  const mime = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    mime.startsWith("text/") ||
    INLINE_TEXT_MIMES.has(mime) ||
    mime.endsWith("+json") ||
    mime.endsWith("+xml")
  )
    return true;
  return TEXT_EXTENSIONS.test(file.name);
}

export async function readInlineText(
  file: Pick<File, "name" | "type" | "size" | "arrayBuffer">,
  maxBytes = MAX_INLINE_TEXT_BYTES,
): Promise<string | null> {
  if (!isInlineTextCandidate(file, maxBytes)) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (
    bytes.byteLength === 0 ||
    bytes.byteLength > maxBytes ||
    bytes.includes(0)
  )
    return null;
  let text: string;
  try {
    text = utf8FatalDecoder.decode(bytes);
  } catch {
    return null;
  }
  if (BRACKETED_PASTE_MARKERS.some((marker) => text.includes(marker)))
    return null;
  return text.replace(/\r\n?/g, "\n");
}

export function buildDeliverySteps(
  tool: ToolId,
  items: readonly PreparedUpload[],
): DeliveryStep[] {
  if (items.length === 0) return [];
  if (!isAiTuiTool(tool)) {
    const steps: DeliveryStep[] = [];
    const paths: string[] = [];
    for (const item of items) {
      if (item.kind === "inline-text")
        steps.push({ kind: "paste", text: item.text });
      else paths.push(item.path);
    }
    if (paths.length) steps.push({ kind: "paste", text: pastedPaths(paths) });
    return steps;
  }
  const steps: DeliveryStep[] = [];
  for (const item of items) {
    if (item.kind === "inline-text")
      steps.push(
        { kind: "paste", text: item.text },
        { kind: "text", text: " " },
      );
    else if (item.kind === "image-path")
      steps.push(
        { kind: "paste", text: item.path },
        { kind: "text", text: " " },
      );
    else
      steps.push(
        { kind: "paste", text: shellQuote(item.path) },
        { kind: "text", text: " " },
      );
  }
  return steps;
}
