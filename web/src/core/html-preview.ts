import { fileExtension } from "./file-preview";

export const HTML_PREVIEW_FRAME_PATH = "/api/html-preview/frame";
export const HTML_PREVIEW_READY = "tailrex:html-preview-ready";
export const HTML_PREVIEW_SANDBOX = "allow-scripts allow-popups";

const HTML_EXTENSIONS: ReadonlySet<string> = new Set(["html", "htm"]);

export type FileViewMode = "preview" | "source";

export const isHtmlFile = (name: string) =>
  HTML_EXTENSIONS.has(fileExtension(name));

export const defaultFileViewMode = (
  name: string,
  line: number | null,
): FileViewMode => (isHtmlFile(name) && line === null ? "preview" : "source");
