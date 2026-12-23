import { app } from "../app";
import { isHtmlFile, type FileViewMode } from "../core/html-preview";
import {
  isLoopbackHost,
  parseLoopbackLink,
  showsDestination,
  type LoopbackLink,
} from "../core/loopback-link";
import { extractLink, type ExtractedLink } from "../core/url";
import { $ } from "../dom";
import { t } from "../i18n";
import { isCurrentPaneRemote, openLoopbackPreview } from "../preview";
import {
  orderSelection,
  wholeScreenSelection,
  type LinkHit,
  type Point,
  type Selection,
} from "../vt";
import { sendDrag } from "./app-drag";
import { openFilePreview } from "./fileview";
import { onViewportChange } from "./layout";
import { copyOrShow, dialog, toast } from "./overlay";

const BAR_GAP_PX = 10;
const BAR_MIN_TOP_PX = 60;
const BAR_BELOW_OFFSET_PX = 28;
const SCREEN_MARGIN_PX = 8;

const selectionBar = () => $("#sel-bar");
const ENDS = ["start", "end"] as const;

// A range selected inside a program by a forwarded drag; the handles re-drag it.
let appRange: { anchor: Point; head: Point } | null = null;
let selectedLink: ExtractedLink | null = null;
// The link a tap selected: an OSC 8 link's text is not its URL.
let selectedHit: LinkHit | null = null;

const appSelection = () =>
  appRange ? orderSelection(appRange.anchor, appRange.head) : null;
const selectionCopyText = () =>
  selectedHit?.uri ?? app.view?.selectedText() ?? "";

export function setSelection(selection: Selection | null) {
  const view = app.view;
  if (!view) return;
  appRange = null;
  selectedLink = null;
  selectedHit = null;
  view.setSelection(selection);
  placeHandles();
  selectionBar().hidden = true;
}

export function clearSelection() {
  clearAppRange();
  if (app.view?.selection) setSelection(null);
}

export function showAppRange(anchor: Point, head: Point) {
  if (app.view?.selection) setSelection(null);
  appRange = { anchor, head };
  placeHandles();
}

export function clearAppRange() {
  if (!appRange) return;
  appRange = null;
  placeHandles();
}

function placeHandles() {
  const { view } = app;
  const selection = view?.selection ?? appSelection();
  const rects =
    view && selection
      ? ENDS.map((end) => ({
          end,
          handle: $(`#sel-${end}`),
          cell:
            end === "start"
              ? view.cellClientRect(selection.startCol, selection.startRow)
              : view.cellClientRect(selection.endCol, selection.endRow),
        }))
      : ENDS.map((end) => ({ end, handle: $(`#sel-${end}`), cell: null }));
  for (const { end, handle, cell } of rects) {
    handle.hidden = !selection;
    if (!cell) continue;
    handle.style.left = `${end === "start" ? cell.left : cell.left + cell.width}px`;
    handle.style.top = `${cell.top + cell.height}px`;
    handle.style.setProperty("--line-h", `${cell.height}px`);
  }
}

const currentClickToFinish = () =>
  new Promise<void>((resolve) => setTimeout(resolve));

async function confirmHiddenDestination(url: string) {
  // Cmd+click opens links on pointerup; the rest of that click would land
  // outside a dialog opened now and dismiss it.
  await currentClickToFinish();
  return dialog({
    title: t("この URL を開きますか？", "Open this URL?"),
    message: url,
    ok: t("開く", "Open"),
  });
}

async function openOnMac(link: LoopbackLink, url: string, shownText?: string) {
  const destinationIsHidden =
    shownText !== undefined && !showsDestination(shownText, url);
  if (destinationIsHidden && !(await confirmHiddenDestination(url))) return;
  await openLoopbackPreview(link, url);
}

function openUrl(url: string, shownText?: string) {
  const loopback = parseLoopbackLink(url);
  const browserReachesLoopback = isLoopbackHost(location.hostname);
  if (loopback && !browserReachesLoopback && !isCurrentPaneRemote()) {
    void openOnMac(loopback, url, shownText);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export function openLink(
  link: ExtractedLink,
  { mode, shownText }: { mode?: FileViewMode; shownText?: string } = {},
) {
  if (link.kind === "url") openUrl(link.url, shownText);
  else void openFilePreview(link.path, { line: link.line, mode });
}

function openSelectedLink(mode?: FileViewMode) {
  const link = selectedLink;
  if (!link) return;
  const shownText = selectedHit?.shownText;
  clearSelection();
  openLink(link, { mode, shownText });
}

export function finishSelection(hit: LinkHit | null = null) {
  selectedHit = hit;
  showSelectionBar();
  const text = selectionCopyText();
  if (text) void copyOnSelect(text);
}

async function copyOnSelect(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    toast(t("コピーしました", "Copied"));
    return true;
  } catch {
    return false;
  }
}

const REPEATED_APP_COPY_MS = 1000;

let pendingAppCopy: string | null = null;
let appCopyInFlight = false;
let lastAppCopy = { text: "", at: 0 };

export function copyFromApp(text: string) {
  if (
    text === lastAppCopy.text &&
    performance.now() - lastAppCopy.at < REPEATED_APP_COPY_MS
  )
    return;
  pendingAppCopy = text;
  void flushAppCopy();
}

async function flushAppCopy() {
  const text = pendingAppCopy;
  if (appCopyInFlight || text === null) return;
  appCopyInFlight = true;
  const copied = await copyOnSelect(text);
  appCopyInFlight = false;
  if (!copied) return;
  lastAppCopy = { text, at: performance.now() };
  if (pendingAppCopy === text) pendingAppCopy = null;
  else void flushAppCopy();
}

function retryAppCopy() {
  void flushAppCopy();
}

function showSelectionBar() {
  const { view } = app;
  const selection = view?.selection;
  const bar = selectionBar();
  bar.hidden = !selection;
  if (!view || !selection) return;
  const openButton = $("#sel-open");
  selectedLink = selectedHit?.link ?? extractLink(view.selectedText());
  const isHtml = selectedLink?.kind === "file" && isHtmlFile(selectedLink.path);
  openButton.hidden = selectedLink === null || isHtml;
  $("#sel-preview").hidden = !isHtml;
  $("#sel-source").hidden = !isHtml;
  openButton.dataset.url = selectedLink?.kind === "url" ? selectedLink.url : "";
  // A phone's width cannot hold every action next to both ways to open HTML.
  bar.dataset.layout = isHtml ? "overflow" : "inline";
  placeSelectionBar();
}

function switchBarLayout(layout: "overflow" | "menu") {
  const bar = selectionBar();
  const { top, right } = bar.getBoundingClientRect();
  bar.dataset.layout = layout;
  placeSelectionBar(layout === "menu" ? { top, right } : undefined);
}

function placeSelectionBar(openedFrom?: { top: number; right: number }) {
  const { view } = app;
  const selection = view?.selection;
  if (!view || !selection) return;
  const bar = selectionBar();
  const viewportW = visualViewport?.width ?? innerWidth;
  const viewportH = visualViewport?.height ?? innerHeight;
  const first = view.cellClientRect(selection.startCol, selection.startRow);
  const last = view.cellClientRect(selection.endCol, selection.endRow);
  const above = first.top - bar.offsetHeight - BAR_GAP_PX;
  const below = openedFrom?.top ?? last.top + last.height + BAR_BELOW_OFFSET_PX;
  const top =
    above > BAR_MIN_TOP_PX
      ? above
      : Math.min(below, viewportH - bar.offsetHeight - SCREEN_MARGIN_PX);
  const selectionLeft =
    selection.startRow === selection.endRow
      ? first.left + (last.left + last.width - first.left - bar.offsetWidth) / 2
      : first.left;
  const anchorLeft = openedFrom
    ? openedFrom.right - bar.offsetWidth
    : selectionLeft;
  bar.style.top = `${Math.max(BAR_MIN_TOP_PX, top)}px`;
  bar.style.left = `${Math.min(Math.max(SCREEN_MARGIN_PX, anchorLeft), Math.max(SCREEN_MARGIN_PX, viewportW - bar.offsetWidth - SCREEN_MARGIN_PX))}px`;
}

export async function copySelection() {
  const text = selectionCopyText();
  if (!text) return;
  clearSelection();
  await copyOrShow(text, {
    copied: t("コピーしました", "Copied"),
    title: t("選択したテキスト", "Selected text"),
  });
}

function selectWholeScreen() {
  const frame = app.view?.frame;
  if (!frame) return;
  const whole = wholeScreenSelection(frame);
  if (!whole) return;
  setSelection(whole);
  finishSelection();
}

function dragHandle(end: (typeof ENDS)[number]) {
  const handle = $(`#sel-${end}`);
  const finishDrag = (e: PointerEvent) => {
    const captured = handle.hasPointerCapture(e.pointerId);
    if (captured) handle.releasePointerCapture(e.pointerId);
    if (!appRange) finishSelection();
    else if (captured) sendDrag("release", appRange.head);
  };
  const fixedEndOf = (selection: Selection): Point =>
    end === "start"
      ? { col: selection.endCol, row: selection.endRow }
      : { col: selection.startCol, row: selection.startRow };
  const movingEndOf = (selection: Selection): Point =>
    end === "start"
      ? { col: selection.startCol, row: selection.startRow }
      : { col: selection.endCol, row: selection.endRow };
  let grabOffset = { x: 0, y: 0 };
  handle.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    selectionBar().hidden = true;
    const { view } = app;
    const shown = view?.selection ?? appSelection();
    if (!view || !shown) return;
    const moving = movingEndOf(shown);
    const target = view.cellClientRect(moving.col, moving.row);
    grabOffset = {
      x: target.left + target.width / 2 - e.clientX,
      y: target.top + target.height / 2 - e.clientY,
    };
    if (!appRange) return;
    const anchor = fixedEndOf(shown);
    appRange = { anchor, head: moving };
    sendDrag("press", anchor);
    sendDrag("move", moving);
  });
  handle.addEventListener("pointermove", (e) => {
    const { view } = app;
    if (!handle.hasPointerCapture(e.pointerId) || !view) return;
    const cell = view.cellAt(
      e.clientX + grabOffset.x,
      e.clientY + grabOffset.y,
    );
    if (appRange) {
      if (cell.col === appRange.head.col && cell.row === appRange.head.row)
        return;
      appRange.head = cell;
      sendDrag("move", cell);
      return placeHandles();
    }
    const selection = view.selection;
    if (selection) setSelection(orderSelection(fixedEndOf(selection), cell));
  });
  handle.addEventListener("pointerup", finishDrag);
  handle.addEventListener("pointercancel", finishDrag);
}

const isCopyShortcut = (e: KeyboardEvent) =>
  e.key.toLowerCase() === "c" &&
  ((e.metaKey && !e.ctrlKey) || (e.ctrlKey && e.shiftKey));

const isIOS = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export function setUpSelection() {
  document.documentElement.dataset.platform = isIOS() ? "ios" : "android";
  for (const end of ENDS) dragHandle(end);
  $("#sel-open").addEventListener("click", () => openSelectedLink());
  $("#sel-preview").addEventListener("click", () =>
    openSelectedLink("preview"),
  );
  $("#sel-source").addEventListener("click", () => openSelectedLink("source"));
  $("#sel-copy").addEventListener("click", () => void copySelection());
  $("#sel-all").addEventListener("click", selectWholeScreen);
  $("#sel-close").addEventListener("click", clearSelection);
  $("#sel-more").addEventListener("click", () => switchBarLayout("menu"));
  $("#sel-back").addEventListener("click", () => switchBarLayout("overflow"));
  for (const button of selectionBar().querySelectorAll("button"))
    button.addEventListener("pointerdown", (e) => e.preventDefault());

  document.addEventListener("copy", (e) => {
    if (document.querySelector("dialog[open]")) return;
    const text = selectionCopyText();
    if (!text || !e.clipboardData) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", text);
    clearSelection();
    toast(t("コピーしました", "Copied"));
  });

  addEventListener("focus", retryAppCopy);
  document.addEventListener("pointerdown", retryAppCopy, { capture: true });

  onViewportChange(() => {
    if (!app.view?.selection && !appRange) return;
    placeHandles();
    if (!selectionBar().hidden) showSelectionBar();
  });

  document.addEventListener(
    "keydown",
    (e) => {
      if (!app.view?.selection || document.querySelector("dialog[open]"))
        return;
      if (isCopyShortcut(e)) void copySelection();
      else if (e.key === "Escape") clearSelection();
      else return;
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true },
  );
}
