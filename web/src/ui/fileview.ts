import { tryCapturePointer, tryReleasePointer } from "../dom.ts";
import { app, errorText, rex, store } from "../app";
import {
  FS_BROWSER_FLAVOR,
  blockHasMethod,
  hasExtendedBlocks,
  supportsOpenItems,
} from "../core/rex-capabilities";
import {
  INLINE_TEXT_PREVIEW_BYTES,
  classifyFile,
  fileExtension,
  formatByteSize,
  splitTextAroundLine,
  type ClassifiedFile,
} from "../core/file-preview";
import {
  HTML_PREVIEW_FRAME_PATH,
  HTML_PREVIEW_READY,
  HTML_PREVIEW_SANDBOX,
  defaultFileViewMode,
  isHtmlFile,
  type FileViewMode,
} from "../core/html-preview";
import {
  detectSyntaxLanguage,
  splitTokensAroundLine,
  tokenizeCode,
  type SyntaxToken,
} from "../core/syntax-highlight";
import { deriveSyntaxPalette, type TerminalTheme } from "../core/theme";
import {
  distanceAndMidpoint,
  settledZoom,
  ZOOM_RANGE,
  type Point,
} from "../core/zoom";
import {
  downloadFile,
  downloadFsFile,
  type DownloadedFile,
} from "../downloads";
import { openBlock, openItemsInRex } from "../actions";
import { $, h } from "../dom";
import { t } from "../i18n";
import { RexRequestError } from "../rex";
import { DownloadError } from "../rex-bytes";
import { settings } from "../settings";
import { imeField } from "../terminal-input";
import { getPreferredTheme, onThemeChange } from "../theme";
import { copyOrShow, toast } from "./overlay";

const SVG_NS = "http://www.w3.org/2000/svg";
const ACTIVE_CONTENT_EXTENSIONS = new Set([
  "svg",
  "html",
  "htm",
  "xml",
  "xhtml",
]);
const ARCHIVE_EXTENSIONS = new Set([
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
]);
const MEDIA_EXTENSIONS = new Set([
  "mp3",
  "wav",
  "m4a",
  "ogg",
  "mp4",
  "mov",
  "webm",
]);
const REVOKE_SAVE_URL_MS = 60_000;
const DOUBLE_TAP_MS = 280;
const DOUBLE_TAP_RADIUS_PX = 28;
const TAP_SLOP_PX = 8;
const DOUBLE_TAP_ZOOM = 2.5;
const DISMISS_DRAG_PX = 96;
const DISMISS_VELOCITY_PX_MS = 0.45;
const ZOOM_BADGE_HIDE_MS = 900;

const fileView = () => $<HTMLDialogElement>("#fileview");
const headerBar = () => $(".fileview-bar");
const nameEl = () => $("#fileview-name");
const subEl = () => $("#fileview-sub");
const wrapBtn = () => $<HTMLButtonElement>("#fileview-wrap");
const zoomBtn = () => $<HTMLButtonElement>("#fileview-zoom");
const bodyEl = () => $("#fileview-body");
const dockEl = () => $("#fileview-dock");
const copyPathBtn = () => $<HTMLButtonElement>("#fileview-copy-path");
const showSourceBtn = () => $<HTMLButtonElement>("#fileview-show-source");
const showPreviewBtn = () => $<HTMLButtonElement>("#fileview-show-preview");
const copyBtn = () => $<HTMLButtonElement>("#fileview-copy");
const shareBtn = () => $<HTMLButtonElement>("#fileview-share");
const saveBtn = () => $<HTMLButtonElement>("#fileview-save");
const openRexBtn = () => $<HTMLButtonElement>("#fileview-open-rex");

let loadGeneration = 0;
let activeAbort: AbortController | null = null;
let activeBlobUrl: string | null = null;
let currentFile: DownloadedFile | null = null;
let currentClassified: ClassifiedFile | null = null;
let currentRawPath = "";
let currentLine: number | null = null;
let currentSource: "terminal" | "fs" = "terminal";
let currentMode: FileViewMode = "source";
let stopWaitingForPreviewFrame: (() => void) | null = null;
let textWrapped = true;
let activePre: HTMLPreElement | null = null;
let loadingView: { progress: HTMLProgressElement; detail: HTMLElement } | null =
  null;
let imageController: ImageController | null = null;

type DismissSession = {
  startY: number;
  lastY: number;
  lastTime: number;
  velocityY: number;
  active: boolean;
};

let dismissSession: DismissSession | null = null;

function beginDismiss(clientY: number, timeStamp: number) {
  dismissSession = {
    startY: clientY,
    lastY: clientY,
    lastTime: timeStamp || performance.now(),
    velocityY: 0,
    active: false,
  };
}

function updateDismiss(clientY: number, timeStamp: number): boolean {
  if (!dismissSession) return false;
  const dy = Math.max(0, clientY - dismissSession.startY);
  if (!dismissSession.active && dy < 4) return false;
  dismissSession.active = true;
  const now = timeStamp || performance.now();
  const dt = Math.max(1, now - dismissSession.lastTime);
  const instV = (clientY - dismissSession.lastY) / dt;
  dismissSession.velocityY = dismissSession.velocityY * 0.6 + instV * 0.4;
  dismissSession.lastY = clientY;
  dismissSession.lastTime = now;

  const dialog = fileView();
  dialog.classList.add("is-dismissing");
  dialog.style.transform = `translateY(${dy}px) scale(${Math.max(0.92, 1 - dy / 1800)})`;
  dialog.style.opacity = String(Math.max(0.35, 1 - dy / 520));
  return true;
}

function finishDismiss(clientY: number) {
  const session = dismissSession;
  dismissSession = null;
  if (!session?.active) return;
  const dialog = fileView();
  const dy = clientY - session.startY;
  dialog.classList.remove("is-dismissing");
  if (
    dy > DISMISS_DRAG_PX ||
    (dy > 32 && session.velocityY > DISMISS_VELOCITY_PX_MS)
  ) {
    dialog.style.transform = "";
    dialog.style.opacity = "";
    dialog.close();
  } else {
    dialog.style.transform = "";
    dialog.style.opacity = "";
  }
}

function cancelDismiss() {
  dismissSession = null;
  const dialog = fileView();
  dialog.classList.remove("is-dismissing");
  dialog.style.transform = "";
  dialog.style.opacity = "";
}

function revokeBlobUrl() {
  if (!activeBlobUrl) return;
  URL.revokeObjectURL(activeBlobUrl);
  activeBlobUrl = null;
}

function resetChrome() {
  const dialog = fileView();
  dialog.classList.remove(
    "is-image-mode",
    "is-text-mode",
    "is-chrome-hidden",
    "is-dismissing",
  );
  dialog.style.transform = "";
  dialog.style.opacity = "";
  dismissSession = null;
  imageController?.dispose();
  imageController = null;
  stopWaitingForPreviewFrame?.();
  stopWaitingForPreviewFrame = null;
  showSourceBtn().hidden = true;
  showPreviewBtn().hidden = true;
  activePre = null;
  loadingView = null;
}

function applyFileViewTheme(theme: TerminalTheme) {
  const palette = deriveSyntaxPalette(theme);
  const style = fileView().style;
  style.setProperty("--fileview-bg", palette.background);
  style.setProperty("--fileview-fg", palette.foreground);
  style.setProperty("--fileview-accent", palette.accent);
  style.setProperty("--syn-comment", palette.comment);
  style.setProperty("--syn-keyword", palette.keyword);
  style.setProperty("--syn-string", palette.string);
  style.setProperty("--syn-number", palette.number);
  style.setProperty("--syn-type", palette.type);
  style.setProperty("--syn-function", palette.function);
  style.setProperty("--syn-property", palette.property);
  style.setProperty("--syn-tag", palette.tag);
  style.setProperty("--syn-operator", palette.operator);
  style.setProperty("--syn-meta", palette.meta);
  style.setProperty("--syn-added", palette.added);
  style.setProperty("--syn-removed", palette.removed);
}

function cleanupState() {
  loadGeneration += 1;
  activeAbort?.abort();
  activeAbort = null;
  revokeBlobUrl();
  resetChrome();
  currentFile = null;
  currentClassified = null;
}

function pathBasename(rawPath: string): string {
  const idx = rawPath.lastIndexOf("/");
  return idx >= 0 && idx + 1 < rawPath.length
    ? rawPath.slice(idx + 1)
    : rawPath;
}

function safeShareMime(name: string, classified: ClassifiedFile): string {
  if (classified.kind === "image" || classified.kind === "binary")
    return classified.mime;
  return ACTIVE_CONTENT_EXTENSIONS.has(fileExtension(name))
    ? "application/octet-stream"
    : "text/plain";
}

function createShareableFile(
  file: DownloadedFile,
  classified: ClassifiedFile,
): File | null {
  if (
    typeof navigator.share !== "function" ||
    typeof navigator.canShare !== "function"
  )
    return null;
  try {
    const shareable = new File([file.bytes], file.name, {
      type: safeShareMime(file.name, classified),
    });
    return navigator.canShare({ files: [shareable] }) ? shareable : null;
  } catch {
    return null;
  }
}

function saveCurrentFile() {
  if (!currentFile) return;
  const blob = new Blob([currentFile.bytes], {
    type: "application/octet-stream",
  });
  const url = URL.createObjectURL(blob);
  const link = h("a", {
    href: url,
    download: currentFile.name,
    style: "display:none",
  });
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
    toast(
      t(
        `共有に失敗しました: ${errorText(error)}`,
        `Share failed: ${errorText(error)}`,
      ),
    );
  }
}

async function copyCurrentText() {
  if (currentClassified?.kind !== "text") return;
  const selected = getSelection()?.toString() ?? "";
  const text = selected || currentClassified.text;
  if (!text) return;
  await copyOrShow(text, {
    copied: selected
      ? t("選択部分をコピーしました", "Copied the selection")
      : t("すべてコピーしました", "Copied all"),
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
    if (error.code === "not_found")
      return t("ファイルが見つかりませんでした。", "File not found.");
    if (error.code === "bad_request" && /directory/i.test(error.message)) {
      return t("ディレクトリは開けません。", "Cannot open a directory.");
    }
    return error.message;
  }
  if (error instanceof DownloadError && error.code === "too_large") {
    return t(
      "ファイルが大きすぎます（上限 100 MB）。",
      "File is too large (limit: 100 MB).",
    );
  }
  return errorText(error);
}

function makeBadgeSvg(paths: readonly string[]): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "26");
  svg.setAttribute("height", "26");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", "currentColor");
    p.setAttribute("stroke-width", "1.8");
    p.setAttribute("stroke-linecap", "round");
    p.setAttribute("stroke-linejoin", "round");
    svg.append(p);
  }
  return svg;
}

function createFileTypeBadge(name: string, isError = false): HTMLElement {
  const ext = fileExtension(name);
  let paths: readonly string[];
  if (isError) {
    paths = [
      "M12 9v4m0 4h.01",
      "M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
    ];
  } else if (ARCHIVE_EXTENSIONS.has(ext)) {
    paths = [
      "M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7Z",
      "M12 5v14M10 9h4M10 13h4",
    ];
  } else if (MEDIA_EXTENSIONS.has(ext)) {
    paths = [
      "M9 18V6l10-2v12",
      "M6.5 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM16.5 16a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
    ];
  } else {
    paths = [
      "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z",
      "M14 3v5h5",
    ];
  }
  return h(
    "div",
    {
      className: isError
        ? "fileview-file-badge is-error"
        : "fileview-file-badge",
    },
    makeBadgeSvg(paths),
    !isError && ext
      ? h(
          "span",
          { className: "fileview-file-ext" },
          ext.toUpperCase().slice(0, 5),
        )
      : null,
  );
}

function renderLoading(received = 0, total = 0) {
  const detailText =
    total > 0
      ? `${formatByteSize(received)} / ${formatByteSize(total)}`
      : t("準備しています…", "Preparing…");
  const pct =
    total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
  if (loadingView) {
    loadingView.progress.value = pct;
    loadingView.detail.textContent = detailText;
    return;
  }
  const progress = h("progress", {
    className: "fileview-progress",
    max: 100,
    value: pct,
  });
  const detail = h("p", { className: "fileview-state-detail" }, detailText);
  loadingView = { progress, detail };
  bodyEl().replaceChildren(
    h(
      "div",
      { className: "fileview-state" },
      h("div", { className: "fileview-spinner", "aria-hidden": "true" }),
      h(
        "p",
        { className: "fileview-state-title" },
        t("読み込み中…", "Loading…"),
      ),
      progress,
      detail,
    ),
  );
}

function canOpenInRex(): boolean {
  const path = currentFile?.path ?? currentRawPath;
  return Boolean(
    app.current &&
    path &&
    path.startsWith("/") &&
    supportsOpenItems(rex.negotiatedApiRevision, store.catalog),
  );
}

function syncOpenRexButton() {
  openRexBtn().hidden = !canOpenInRex();
}

async function openCurrentInRex() {
  const target = app.current;
  const path = currentFile?.path ?? currentRawPath;
  if (!target || !path) return;
  fileView().close();
  await openItemsInRex(target, [
    {
      kind: "file",
      path,
      name: currentFile?.name ?? pathBasename(path),
      ...(currentFile && { size: currentFile.size }),
    },
  ]);
}

function renderError(rawPath: string, error: unknown) {
  resetChrome();
  dockEl().hidden = true;
  wrapBtn().hidden = true;
  zoomBtn().hidden = true;
  subEl().textContent = t("読み込み失敗", "Failed to load");
  const isDirError =
    error instanceof RexRequestError &&
    error.code === "bad_request" &&
    /directory/i.test(error.message);
  const actions: Node[] = [
    h(
      "button",
      {
        type: "button",
        className: "btn btn-primary",
        onclick: () =>
          void openFilePreview(rawPath, {
            line: currentLine,
            source: currentSource,
            mode: currentMode,
          }),
      },
      t("再試行", "Retry"),
    ),
  ];
  if (
    isDirError &&
    rawPath.startsWith("/") &&
    store.catalog.flavors.has(FS_BROWSER_FLAVOR)
  ) {
    actions.push(
      h(
        "button",
        {
          type: "button",
          className: "btn",
          onclick: () => {
            fileView().close();
            void openBlock({
              flavor: FS_BROWSER_FLAVOR,
              placement: "horizontal",
              options: { working_dir: rawPath },
            });
          },
        },
        t("ファイルブラウザで開く", "Open in file browser"),
      ),
    );
  } else if (
    rawPath.startsWith("/") &&
    app.current &&
    supportsOpenItems(rex.negotiatedApiRevision, store.catalog)
  ) {
    actions.push(
      h(
        "button",
        {
          type: "button",
          className: "btn",
          onclick: () => {
            const target = app.current;
            if (!target) return;
            fileView().close();
            void openItemsInRex(target, [
              { kind: isDirError ? "directory" : "file", path: rawPath },
            ]);
          },
        },
        t("Rex ペインで開く", "Open in Rex pane"),
      ),
    );
  } else if (hasExtendedBlocks(store.catalog) && isDirError) {
    actions.push(
      h(
        "button",
        {
          type: "button",
          className: "btn",
          onclick: () => {
            fileView().close();
            void openBlock({
              flavor: FS_BROWSER_FLAVOR,
              placement: "horizontal",
            });
          },
        },
        t("ファイルブラウザで開く", "Open in file browser"),
      ),
    );
  }
  actions.push(
    h(
      "button",
      {
        type: "button",
        className: "btn",
        onclick: () => void copyDisplayedPath(),
      },
      t("パスをコピー", "Copy path"),
    ),
  );
  bodyEl().replaceChildren(
    h(
      "div",
      { className: "fileview-state" },
      createFileTypeBadge(rawPath, true),
      h(
        "p",
        { className: "fileview-state-title" },
        t("ファイルを開けませんでした", "Couldn't open file"),
      ),
      h("p", { className: "fileview-state-detail" }, formatErrorDetail(error)),
      h(
        "p",
        { className: "fileview-state-path" },
        currentLine ? `${rawPath}:${currentLine}` : rawPath,
      ),
      h("div", { className: "fileview-state-actions" }, ...actions),
    ),
  );
}

type ImageController = {
  toggleZoomCenter(): void;
  dispose(): void;
};

function mountImageViewer(file: DownloadedFile, mime: string) {
  const dialog = fileView();
  dialog.classList.add("is-image-mode");
  subEl().textContent = formatByteSize(file.bytes.byteLength);
  zoomBtn().hidden = false;
  zoomBtn().setAttribute("aria-pressed", "false");
  wrapBtn().hidden = true;
  copyBtn().hidden = true;
  copyPathBtn().hidden = false;
  saveBtn().hidden = false;
  shareBtn().hidden =
    createShareableFile(file, { kind: "image", mime }) === null;
  syncOpenRexButton();
  dockEl().hidden = false;

  const blob = new Blob([file.bytes], { type: mime });
  activeBlobUrl = URL.createObjectURL(blob);
  const img = h("img", {
    className: "fileview-image",
    src: activeBlobUrl,
    alt: file.name,
    draggable: "false",
  });
  const frame = h("div", { className: "fileview-image-frame" }, img);
  const zoomBadge = h(
    "div",
    { className: "fileview-zoom-badge", "aria-hidden": "true" },
    "100%",
  );
  const stage = h(
    "div",
    { className: "fileview-image-stage" },
    frame,
    zoomBadge,
  );

  img.addEventListener("load", () => {
    if (currentFile !== file) return;
    subEl().textContent = `${img.naturalWidth} × ${img.naturalHeight} · ${formatByteSize(file.bytes.byteLength)}`;
  });

  let scale = 1;
  let tx = 0;
  let ty = 0;
  let badgeTimer: ReturnType<typeof setTimeout> | undefined;
  let singleTapTimer: ReturnType<typeof setTimeout> | undefined;
  let lastTap: { time: number; point: Point } | null = null;
  const pointers = new Map<number, Point>();
  let mode: "idle" | "pan" | "pinch" | "dismiss" = "idle";
  let downStart: Point = { x: 0, y: 0 };
  let moved = false;
  let lastPoint: Point = { x: 0, y: 0 };
  let pinchState: {
    startDist: number;
    startScale: number;
    lastMid: Point;
  } | null = null;

  const showZoomBadge = () => {
    zoomBadge.textContent = `${Math.round(scale * 100)}%`;
    zoomBadge.classList.add("is-visible");
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(
      () => zoomBadge.classList.remove("is-visible"),
      ZOOM_BADGE_HIDE_MS,
    );
  };

  let cachedBounds: {
    stageW: number;
    stageH: number;
    baseW: number;
    baseH: number;
  } | null = null;
  const measureBounds = () => {
    const bounds = {
      stageW: stage.clientWidth,
      stageH: stage.clientHeight,
      baseW: frame.offsetWidth || img.offsetWidth,
      baseH: frame.offsetHeight || img.offsetHeight,
    };
    if (bounds.stageW > 0 && bounds.baseW > 0) cachedBounds = bounds;
    return bounds;
  };
  const resizeObserver = new ResizeObserver(() => {
    cachedBounds = null;
  });
  resizeObserver.observe(stage);
  resizeObserver.observe(frame);

  const clampPan = (nextScale: number, nextTx: number, nextTy: number) => {
    const { stageW, stageH, baseW, baseH } = cachedBounds ?? measureBounds();
    const maxX = Math.max(0, (baseW * nextScale - stageW) / 2);
    const maxY = Math.max(0, (baseH * nextScale - stageH) / 2);
    return {
      tx: Math.max(-maxX, Math.min(maxX, nextTx)),
      ty: Math.max(-maxY, Math.min(maxY, nextTy)),
    };
  };

  const applyTransform = (animate: boolean) => {
    frame.classList.toggle("is-animating", animate);
    frame.style.transform =
      scale === 1 && tx === 0 && ty === 0
        ? ""
        : `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`;
    zoomBtn().setAttribute("aria-pressed", String(scale > 1.05));
  };

  const zoomAround = (
    nextScale: number,
    clientX: number,
    clientY: number,
    animate: boolean,
  ) => {
    const clampedScale = Math.max(
      ZOOM_RANGE.min,
      Math.min(ZOOM_RANGE.max, nextScale),
    );
    if (clampedScale <= 1.01) {
      scale = 1;
      tx = 0;
      ty = 0;
      applyTransform(animate);
      return;
    }
    const rect = stage.getBoundingClientRect();
    const px = clientX - (rect.left + rect.width / 2);
    const py = clientY - (rect.top + rect.height / 2);
    const lx = (px - tx) / scale;
    const ly = (py - ty) / scale;
    const clamped = clampPan(
      clampedScale,
      px - lx * clampedScale,
      py - ly * clampedScale,
    );
    scale = clampedScale;
    tx = clamped.tx;
    ty = clamped.ty;
    applyTransform(animate);
  };

  const toggleZoomAt = (clientX: number, clientY: number) => {
    if (scale > 1.05) {
      zoomAround(1, clientX, clientY, true);
    } else {
      zoomAround(DOUBLE_TAP_ZOOM, clientX, clientY, true);
    }
    showZoomBadge();
  };

  const startPinchIfReady = () => {
    const [a, b] = [...pointers.values()];
    if (!a || !b) return;
    clearTimeout(singleTapTimer);
    if (mode === "dismiss") cancelDismiss();
    mode = "pinch";
    moved = true;
    const pair = distanceAndMidpoint(a, b);
    pinchState = {
      startDist: Math.max(1, pair.distance),
      startScale: scale,
      lastMid: pair.midpoint,
    };
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    tryCapturePointer(stage, e.pointerId);
    if (pointers.size === 2) return startPinchIfReady();
    if (pointers.size > 2) return;
    mode = scale > 1.01 ? "pan" : "idle";
    downStart = { x: e.clientX, y: e.clientY };
    lastPoint = downStart;
    moved = false;
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size >= 2 && pinchState) {
      const [a, b] = [...pointers.values()];
      if (!a || !b) return;
      const pair = distanceAndMidpoint(a, b);
      const nextScale =
        pinchState.startScale * (pair.distance / pinchState.startDist);
      const dx = pair.midpoint.x - pinchState.lastMid.x;
      const dy = pair.midpoint.y - pinchState.lastMid.y;
      pinchState.lastMid = pair.midpoint;
      tx += dx;
      ty += dy;
      zoomAround(nextScale, pair.midpoint.x, pair.midpoint.y, false);
      showZoomBadge();
      return;
    }

    if (pointers.size !== 1) return;
    const dx = e.clientX - lastPoint.x;
    const dy = e.clientY - lastPoint.y;
    lastPoint = { x: e.clientX, y: e.clientY };

    if (!moved) {
      const distX = e.clientX - downStart.x;
      const distY = e.clientY - downStart.y;
      if (Math.hypot(distX, distY) < TAP_SLOP_PX) return;
      moved = true;
      if (scale <= 1.01 && distY > Math.abs(distX)) {
        mode = "dismiss";
        beginDismiss(downStart.y, e.timeStamp);
      }
    }

    if (mode === "dismiss") {
      updateDismiss(e.clientY, e.timeStamp);
      return;
    }

    if (scale > 1.01) {
      const clamped = clampPan(scale, tx + dx, ty + dy);
      tx = clamped.tx;
      ty = clamped.ty;
      applyTransform(false);
    }
  };

  const onPointerUpOrCancel = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    tryReleasePointer(stage, e.pointerId);

    if (mode === "dismiss") {
      finishDismiss(e.clientY);
      mode = "idle";
      return;
    }

    if (mode === "pinch") {
      if (pointers.size < 2) {
        pinchState = null;
        const settled = settledZoom(scale);
        if (settled !== scale) {
          const rect = stage.getBoundingClientRect();
          zoomAround(
            settled,
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
            true,
          );
        }
        mode = pointers.size === 1 && scale > 1.01 ? "pan" : "idle";
        if (pointers.size === 1) {
          const remaining = [...pointers.values()][0]!;
          lastPoint = remaining;
        }
      }
      return;
    }

    mode = "idle";
    if (moved || e.type === "pointercancel") return;

    const now = performance.now();
    const point = { x: e.clientX, y: e.clientY };
    if (
      lastTap &&
      now - lastTap.time <= DOUBLE_TAP_MS &&
      Math.hypot(point.x - lastTap.point.x, point.y - lastTap.point.y) <=
        DOUBLE_TAP_RADIUS_PX
    ) {
      clearTimeout(singleTapTimer);
      singleTapTimer = undefined;
      lastTap = null;
      toggleZoomAt(point.x, point.y);
      return;
    }

    lastTap = { time: now, point };
    clearTimeout(singleTapTimer);
    singleTapTimer = setTimeout(() => {
      singleTapTimer = undefined;
      dialog.classList.toggle("is-chrome-hidden");
    }, DOUBLE_TAP_MS);
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const factor = Math.exp(-e.deltaY * 0.01);
      zoomAround(scale * factor, e.clientX, e.clientY, false);
      showZoomBadge();
      return;
    }
    if (scale > 1.01) {
      const clamped = clampPan(scale, tx - e.deltaX, ty - e.deltaY);
      tx = clamped.tx;
      ty = clamped.ty;
      applyTransform(false);
    }
  };

  const ac = new AbortController();
  stage.addEventListener("pointerdown", onPointerDown, { signal: ac.signal });
  stage.addEventListener("pointermove", onPointerMove, { signal: ac.signal });
  stage.addEventListener("pointerup", onPointerUpOrCancel, {
    signal: ac.signal,
  });
  stage.addEventListener("pointercancel", onPointerUpOrCancel, {
    signal: ac.signal,
  });
  stage.addEventListener("wheel", onWheel, {
    passive: false,
    signal: ac.signal,
  });

  bodyEl().replaceChildren(stage);

  imageController = {
    toggleZoomCenter() {
      const rect = stage.getBoundingClientRect();
      toggleZoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
    },
    dispose() {
      clearTimeout(badgeTimer);
      clearTimeout(singleTapTimer);
      resizeObserver.disconnect();
      ac.abort();
    },
  };
}

function countLines(text: string): number {
  if (!text) return 0;
  let count = 1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") count += 1;
  }
  if (text.endsWith("\n")) count -= 1;
  return Math.max(1, count);
}

function appendSyntaxTokens(
  parent: ParentNode,
  tokens: readonly SyntaxToken[],
) {
  for (const token of tokens) {
    if (token.kind === "plain") {
      parent.append(token.text);
    } else {
      const span = document.createElement("span");
      span.className = `syn-${token.kind}`;
      span.textContent = token.text;
      parent.append(span);
    }
  }
}

function mountTextViewer(
  file: DownloadedFile,
  classified: Extract<ClassifiedFile, { kind: "text" }>,
  line: number | null,
) {
  fileView().classList.add("is-text-mode");
  const lines = countLines(classified.text);
  const lineText = t(`${lines} 行`, `${lines} lines`);
  const locText = line ? ` · L${line}` : "";
  subEl().textContent = `${lineText}${locText} · ${formatByteSize(file.bytes.byteLength)}`;

  textWrapped = true;
  wrapBtn().hidden = false;
  wrapBtn().setAttribute("aria-pressed", "true");
  zoomBtn().hidden = true;
  const isHtml = isHtmlFile(file.name);
  showPreviewBtn().hidden = !isHtml;
  // The dock has no room for a sixth button; tapping the file name copies the path.
  copyPathBtn().hidden = isHtml;
  copyBtn().hidden = false;
  saveBtn().hidden = false;
  shareBtn().hidden = createShareableFile(file, classified) === null;
  syncOpenRexButton();
  dockEl().hidden = false;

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
  activePre = pre;

  const language = detectSyntaxLanguage(file.name, classified.text);
  const tokens = language ? tokenizeCode(classified.text, language) : null;
  let highlight: HTMLSpanElement | null = null;
  if (tokens) {
    const fragment = document.createDocumentFragment();
    const tokenSplit = line ? splitTokensAroundLine(tokens, line) : null;
    if (tokenSplit) {
      appendSyntaxTokens(fragment, tokenSplit.before);
      highlight = h("span", { className: "fileview-line-highlight" });
      if (tokenSplit.target.length > 0) {
        appendSyntaxTokens(highlight, tokenSplit.target);
      } else {
        highlight.textContent = " ";
      }
      fragment.append(highlight);
      appendSyntaxTokens(fragment, tokenSplit.after);
    } else {
      appendSyntaxTokens(fragment, tokens);
    }
    pre.append(fragment);
  } else {
    const split = line ? splitTextAroundLine(classified.text, line) : null;
    if (split) {
      highlight = h(
        "span",
        { className: "fileview-line-highlight" },
        split.target || " ",
      );
      pre.append(split.before, highlight, split.after);
    } else {
      pre.textContent = classified.text;
    }
  }
  children.push(pre);
  bodyEl().replaceChildren(...children);
  if (highlight) {
    requestAnimationFrame(() => highlight.scrollIntoView({ block: "center" }));
  }
}

function mountHtmlPreview(
  file: DownloadedFile,
  classified: Extract<ClassifiedFile, { kind: "text" }>,
) {
  subEl().textContent = formatByteSize(file.bytes.byteLength);
  wrapBtn().hidden = true;
  zoomBtn().hidden = true;
  copyPathBtn().hidden = false;
  showSourceBtn().hidden = false;
  copyBtn().hidden = true;
  saveBtn().hidden = false;
  shareBtn().hidden = createShareableFile(file, classified) === null;
  syncOpenRexButton();
  dockEl().hidden = false;

  const frame = h("iframe", {
    className: "fileview-html",
    title: file.name,
    // The response's sandbox ends when the page navigates its frame, for
    // example to the app itself; the attribute outlives the navigation.
    sandbox: HTML_PREVIEW_SANDBOX,
    src: `.${HTML_PREVIEW_FRAME_PATH}`,
  });
  const sendHtmlOnceReady = (event: MessageEvent) => {
    if (
      event.source !== frame.contentWindow ||
      event.data !== HTML_PREVIEW_READY
    )
      return;
    removeEventListener("message", sendHtmlOnceReady);
    // The sandboxed frame's origin is opaque, so no target origin can name it.
    frame.contentWindow?.postMessage(new TextDecoder().decode(file.bytes), "*");
  };
  addEventListener("message", sendHtmlOnceReady);
  stopWaitingForPreviewFrame = () =>
    removeEventListener("message", sendHtmlOnceReady);
  bodyEl().replaceChildren(frame);
}

function mountBinaryViewer(
  file: DownloadedFile,
  classified: Extract<ClassifiedFile, { kind: "binary" }>,
) {
  subEl().textContent = formatByteSize(file.bytes.byteLength);
  wrapBtn().hidden = true;
  zoomBtn().hidden = true;
  dockEl().hidden = true;

  const shareable = createShareableFile(file, classified);
  const actions: Node[] = [
    h(
      "button",
      {
        type: "button",
        className: "btn btn-primary",
        onclick: saveCurrentFile,
      },
      t("保存", "Save"),
    ),
  ];
  if (shareable) {
    actions.push(
      h(
        "button",
        {
          type: "button",
          className: "btn",
          onclick: () => void shareCurrentFile(),
        },
        t("共有", "Share"),
      ),
    );
  }
  if (canOpenInRex()) {
    actions.push(
      h(
        "button",
        {
          type: "button",
          className: "btn",
          onclick: () => void openCurrentInRex(),
        },
        t("Rex ペインで開く", "Open in Rex pane"),
      ),
    );
  }
  actions.push(
    h(
      "button",
      {
        type: "button",
        className: "btn",
        onclick: () => void copyDisplayedPath(),
      },
      t("パスをコピー", "Copy path"),
    ),
  );

  bodyEl().replaceChildren(
    h(
      "div",
      { className: "fileview-state" },
      createFileTypeBadge(file.name),
      h("p", { className: "fileview-state-title" }, file.name),
      h(
        "p",
        { className: "fileview-state-detail" },
        t(
          `プレビューできない形式です（${formatByteSize(file.bytes.byteLength)}）`,
          `Preview is not available for this file (${formatByteSize(file.bytes.byteLength)})`,
        ),
      ),
      h("p", { className: "fileview-state-path" }, file.path),
      h("div", { className: "fileview-state-actions" }, ...actions),
    ),
  );
}

function renderFile(
  file: DownloadedFile,
  classified: ClassifiedFile,
  line: number | null,
) {
  resetChrome();
  nameEl().textContent = file.name;
  if (classified.kind === "image") {
    mountImageViewer(file, classified.mime);
  } else if (
    classified.kind === "text" &&
    currentMode === "preview" &&
    isHtmlFile(file.name)
  ) {
    mountHtmlPreview(file, classified);
  } else if (classified.kind === "text") {
    mountTextViewer(file, classified, line);
  } else {
    mountBinaryViewer(file, classified);
  }
}

function switchMode(mode: FileViewMode) {
  if (!currentFile || !currentClassified) return;
  currentMode = mode;
  renderFile(currentFile, currentClassified, currentLine);
}

export async function openFilePreview(
  path: string,
  options: {
    line?: number | null;
    source?: "terminal" | "fs";
    mode?: FileViewMode;
  } = {},
) {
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
  currentMode = options.mode ?? defaultFileViewMode(path, currentLine);
  const block = store.findBlock(target.blockId)?.block;
  currentSource =
    options.source ??
    (block?.flavor === FS_BROWSER_FLAVOR &&
    blockHasMethod(block, "download_begin", store.catalog)
      ? "fs"
      : "terminal");

  nameEl().textContent = pathBasename(path);
  subEl().textContent = currentLine ? `${path}:${currentLine}` : path;
  wrapBtn().hidden = true;
  zoomBtn().hidden = true;
  openRexBtn().hidden = true;
  dockEl().hidden = true;
  renderLoading();

  const dialogEl = fileView();
  if (!dialogEl.open) dialogEl.showModal();
  imeField().blur();

  try {
    const fetcher = currentSource === "fs" ? downloadFsFile : downloadFile;
    const file = await fetcher(target, path, {
      signal: controller.signal,
      onProgress: (received, total) => {
        if (generation === loadGeneration && dialogEl.open)
          renderLoading(received, total);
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

function setUpHeaderDismiss() {
  const bar = headerBar();
  let pointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let dragging = false;
  let suppressMetaClick = false;

  bar.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest(".fileview-icon-btn")) return;
    pointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    dragging = false;
  });

  bar.addEventListener("pointermove", (e) => {
    if (e.pointerId !== pointerId) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!dragging) {
      if (dy < 8 || dy <= Math.abs(dx) * 1.2) return;
      dragging = true;
      suppressMetaClick = true;
      beginDismiss(startY, e.timeStamp);
      tryCapturePointer(bar, e.pointerId);
    }
    updateDismiss(e.clientY, e.timeStamp);
  });

  const end = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    pointerId = null;
    tryReleasePointer(bar, e.pointerId);
    if (dragging) {
      dragging = false;
      finishDismiss(e.clientY);
    }
  };

  bar.addEventListener(
    "click",
    (e) => {
      if (!suppressMetaClick) return;
      suppressMetaClick = false;
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true },
  );

  bar.addEventListener("pointerup", end);
  bar.addEventListener("pointercancel", end);
}

export function setUpFileView() {
  applyFileViewTheme(getPreferredTheme());
  onThemeChange(applyFileViewTheme);
  $("#fileview-meta").addEventListener("click", () => void copyDisplayedPath());
  copyPathBtn().addEventListener("click", () => void copyDisplayedPath());
  showSourceBtn().addEventListener("click", () => switchMode("source"));
  showPreviewBtn().addEventListener("click", () => switchMode("preview"));
  copyBtn().addEventListener("click", () => void copyCurrentText());
  shareBtn().addEventListener("click", () => void shareCurrentFile());
  saveBtn().addEventListener("click", saveCurrentFile);
  openRexBtn().addEventListener("click", () => void openCurrentInRex());
  wrapBtn().addEventListener("click", () => {
    if (!activePre) return;
    textWrapped = !textWrapped;
    activePre.classList.toggle("is-nowrap", !textWrapped);
    wrapBtn().setAttribute("aria-pressed", String(textWrapped));
  });
  zoomBtn().addEventListener("click", () =>
    imageController?.toggleZoomCenter(),
  );
  for (const button of fileView().querySelectorAll("button")) {
    button.addEventListener("pointerdown", (e) => e.preventDefault());
  }
  setUpHeaderDismiss();
  const dialog = fileView();
  let closeCleanupTimer: ReturnType<typeof setTimeout> | undefined;
  let closeListener: ((e: TransitionEvent) => void) | undefined;
  const finishClose = (closeGen: number) => {
    clearTimeout(closeCleanupTimer);
    closeCleanupTimer = undefined;
    if (closeListener) {
      dialog.removeEventListener("transitionend", closeListener);
      closeListener = undefined;
    }
    if (closeGen !== loadGeneration || dialog.open) return;
    cleanupState();
    dockEl().hidden = true;
    wrapBtn().hidden = true;
    zoomBtn().hidden = true;
    bodyEl().replaceChildren();
  };
  dialog.addEventListener("close", () => {
    activeAbort?.abort();
    activeAbort = null;
    getSelection()?.removeAllRanges();
    const closeGen = loadGeneration;
    clearTimeout(closeCleanupTimer);
    if (closeListener)
      dialog.removeEventListener("transitionend", closeListener);
    closeListener = (e) => {
      if (e.target === dialog) finishClose(closeGen);
    };
    dialog.addEventListener("transitionend", closeListener);
    closeCleanupTimer = setTimeout(() => finishClose(closeGen), 320);
  });
}
