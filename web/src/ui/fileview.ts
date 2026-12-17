import { app, errorText } from "../app";
import {
  INLINE_TEXT_PREVIEW_BYTES,
  classifyFile,
  fileExtension,
  formatByteSize,
  splitTextAroundLine,
  type ClassifiedFile,
} from "../core/file-preview";
import { downloadFile, type DownloadedFile } from "../downloads";
import { $, h } from "../dom";
import { t } from "../i18n";
import { RexRequestError } from "../rex";
import { DownloadError } from "../rex-bytes";
import { settings } from "../settings";
import { imeField } from "../terminal-input";
import { copyOrShow, toast } from "./overlay";

const ACTIVE_CONTENT_EXTENSIONS = new Set(["svg", "html", "htm", "xml", "xhtml"]);
const REVOKE_SAVE_URL_MS = 60_000;

const fileView = () => $<HTMLDialogElement>("#fileview");
const nameEl = () => $("#fileview-name");
const pathEl = () => $<HTMLButtonElement>("#fileview-path");
const bodyEl = () => $("#fileview-body");
const copyBtn = () => $<HTMLButtonElement>("#fileview-copy");
const shareBtn = () => $<HTMLButtonElement>("#fileview-share");
const saveBtn = () => $<HTMLButtonElement>("#fileview-save");

let loadGeneration = 0;
let activeAbort: AbortController | null = null;
let activeBlobUrl: string | null = null;
let currentFile: DownloadedFile | null = null;
let currentClassified: ClassifiedFile | null = null;
let currentRawPath = "";
let currentLine: number | null = null;

function revokeBlobUrl() {
  if (!activeBlobUrl) return;
  URL.revokeObjectURL(activeBlobUrl);
  activeBlobUrl = null;
}

function cleanupState() {
  loadGeneration += 1;
  activeAbort?.abort();
  activeAbort = null;
  revokeBlobUrl();
  currentFile = null;
  currentClassified = null;
}

function pathBasename(rawPath: string): string {
  const idx = rawPath.lastIndexOf("/");
  return idx >= 0 && idx + 1 < rawPath.length ? rawPath.slice(idx + 1) : rawPath;
}

function safeShareMime(name: string, classified: ClassifiedFile): string {
  if (classified.kind === "image" || classified.kind === "binary") return classified.mime;
  return ACTIVE_CONTENT_EXTENSIONS.has(fileExtension(name)) ? "application/octet-stream" : "text/plain";
}

function createShareableFile(file: DownloadedFile, classified: ClassifiedFile): File | null {
  if (typeof navigator.share !== "function" || typeof navigator.canShare !== "function") return null;
  try {
    const shareable = new File([file.bytes], file.name, { type: safeShareMime(file.name, classified) });
    return navigator.canShare({ files: [shareable] }) ? shareable : null;
  } catch {
    return null;
  }
}

function saveCurrentFile() {
  if (!currentFile) return;
  const blob = new Blob([currentFile.bytes], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const link = h("a", { href: url, download: currentFile.name, style: "display:none" });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_SAVE_URL_MS);
}

async function shareCurrentFile() {
  if (!currentFile || !currentClassified) return;
  const shareable = createShareableFile(currentFile, currentClassified);
  if (!shareable) return;
  try {
    await navigator.share({ files: [shareable], title: currentFile.name });
  } catch (error) {
    if ((error as Error | null)?.name === "AbortError") return;
    toast(t(`共有に失敗しました: ${errorText(error)}`, `Share failed: ${errorText(error)}`));
  }
}

async function copyCurrentText() {
  if (currentClassified?.kind !== "text") return;
  const selected = getSelection()?.toString() ?? "";
  const text = selected || currentClassified.text;
  if (!text) return;
  await copyOrShow(text, {
    copied: selected ? t("選択部分をコピーしました", "Copied the selection") : t("すべてコピーしました", "Copied all"),
    title: currentFile?.name ?? t("ファイル", "File"),
  });
}

async function copyDisplayedPath() {
  const path = currentFile?.path ?? currentRawPath;
  if (!path) return;
  await copyOrShow(path, {
    copied: t("パスをコピーしました", "Copied the path"),
    title: t("パス", "Path"),
  });
}

function formatErrorDetail(error: unknown): string {
  if (error instanceof RexRequestError) {
    if (error.code === "not_found") return t("ファイルが見つかりませんでした。", "File not found.");
    if (error.code === "bad_request" && /directory/i.test(error.message)) {
      return t("ディレクトリは開けません。", "Cannot open a directory.");
    }
    return error.message;
  }
  if (error instanceof DownloadError && error.code === "too_large") {
    return t("ファイルが大きすぎます（上限 100 MB）。", "File is too large (limit: 100 MB).");
  }
  return errorText(error);
}

function renderLoading(received = 0, total = 0) {
  const progressText =
    total > 0
      ? `${formatByteSize(received)} / ${formatByteSize(total)}`
      : t("準備しています…", "Preparing…");
  bodyEl().replaceChildren(
    h(
      "div",
      { className: "fileview-state" },
      h("p", { className: "fileview-state-title" }, t("読み込み中…", "Loading…")),
      h("p", { className: "fileview-state-detail" }, progressText),
    ),
  );
}

function renderError(rawPath: string, error: unknown) {
  copyBtn().hidden = true;
  shareBtn().hidden = true;
  saveBtn().hidden = true;
  bodyEl().replaceChildren(
    h(
      "div",
      { className: "fileview-state" },
      h("p", { className: "fileview-state-title" }, t("ファイルを開けませんでした", "Couldn't open file")),
      h("p", { className: "fileview-state-detail" }, formatErrorDetail(error)),
      h(
        "div",
        { className: "fileview-state-actions" },
        h("button", { type: "button", className: "btn btn-primary", onclick: () => void openFilePreview(rawPath, { line: currentLine }) }, t("再試行", "Retry")),
        h("button", { type: "button", className: "btn", onclick: () => void copyDisplayedPath() }, t("パスをコピー", "Copy path")),
      ),
    ),
  );
}

function renderFile(file: DownloadedFile, classified: ClassifiedFile, line: number | null) {
  const locationLabel = line ? `:${line}` : "";
  nameEl().textContent = file.name;
  pathEl().textContent = `${file.path}${locationLabel} (${formatByteSize(file.bytes.byteLength)})`;

  saveBtn().hidden = false;
  shareBtn().hidden = createShareableFile(file, classified) === null;
  copyBtn().hidden = classified.kind !== "text";

  if (classified.kind === "image") {
    const blob = new Blob([file.bytes], { type: classified.mime });
    activeBlobUrl = URL.createObjectURL(blob);
    const img = h("img", { className: "fileview-image", src: activeBlobUrl, alt: file.name });
    img.addEventListener("click", () => img.classList.toggle("is-actual-size"));
    bodyEl().replaceChildren(h("div", { className: "fileview-image-wrap" }, img));
    return;
  }

  if (classified.kind === "text") {
    const children: Node[] = [];
    if (classified.truncated) {
      children.push(
        h(
          "div",
          { className: "fileview-notice" },
          t(
            `先頭 ${formatByteSize(INLINE_TEXT_PREVIEW_BYTES)} のみを表示しています（保存すると全体を取得できます）`,
            `Showing the first ${formatByteSize(INLINE_TEXT_PREVIEW_BYTES)} only (save to download the full file)`,
          ),
        ),
      );
    }
    const pre = h("pre", { className: "fileview-text" });
    pre.style.fontSize = `${settings.fontSize}px`;
    const split = line ? splitTextAroundLine(classified.text, line) : null;
    let highlight: HTMLSpanElement | null = null;
    if (split) {
      highlight = h("span", { className: "fileview-line-highlight" }, split.target || " ");
      pre.append(split.before, highlight, split.after);
    } else {
      pre.textContent = classified.text;
    }
    children.push(pre);
    bodyEl().replaceChildren(...children);
    if (highlight) {
      requestAnimationFrame(() => highlight.scrollIntoView({ block: "center" }));
    }
    return;
  }

  const actions: Node[] = [
    h("button", { type: "button", className: "btn btn-primary", onclick: saveCurrentFile }, t("保存", "Save")),
  ];
  if (!shareBtn().hidden) {
    actions.push(h("button", { type: "button", className: "btn", onclick: () => void shareCurrentFile() }, t("共有", "Share")));
  }
  bodyEl().replaceChildren(
    h(
      "div",
      { className: "fileview-state" },
      h("p", { className: "fileview-state-title" }, file.name),
      h(
        "p",
        { className: "fileview-state-detail" },
        t(
          `プレビューできない形式です（${formatByteSize(file.bytes.byteLength)}）`,
          `Preview is not available for this file (${formatByteSize(file.bytes.byteLength)})`,
        ),
      ),
      h("div", { className: "fileview-state-actions" }, ...actions),
    ),
  );
}

export async function openFilePreview(path: string, options: { line?: number | null } = {}) {
  const target = app.current;
  if (!target) {
    toast(t("ペインが選択されていません", "No active pane"));
    return;
  }

  cleanupState();
  const generation = loadGeneration;
  const controller = new AbortController();
  activeAbort = controller;
  currentRawPath = path;
  currentLine = options.line ?? null;

  nameEl().textContent = pathBasename(path);
  pathEl().textContent = currentLine ? `${path}:${currentLine}` : path;
  copyBtn().hidden = true;
  shareBtn().hidden = true;
  saveBtn().hidden = true;
  renderLoading();

  const dialogEl = fileView();
  if (!dialogEl.open) dialogEl.showModal();
  imeField().blur();

  try {
    const file = await downloadFile(target, path, {
      signal: controller.signal,
      onProgress: (received, total) => {
        if (generation === loadGeneration && dialogEl.open) renderLoading(received, total);
      },
    });
    if (generation !== loadGeneration || !dialogEl.open) return;
    currentFile = file;
    currentClassified = classifyFile(file.name, file.bytes);
    renderFile(file, currentClassified, currentLine);
  } catch (error) {
    if ((error as Error | null)?.name === "AbortError") return;
    if (generation !== loadGeneration || !dialogEl.open) return;
    renderError(path, error);
  }
}

export function setUpFileView() {
  copyBtn().addEventListener("click", () => void copyCurrentText());
  shareBtn().addEventListener("click", () => void shareCurrentFile());
  saveBtn().addEventListener("click", saveCurrentFile);
  pathEl().addEventListener("click", () => void copyDisplayedPath());
  for (const button of fileView().querySelectorAll("button")) {
    button.addEventListener("pointerdown", (e) => e.preventDefault());
  }
  fileView().addEventListener("close", () => {
    cleanupState();
    bodyEl().replaceChildren();
    getSelection()?.removeAllRanges();
  });
}
