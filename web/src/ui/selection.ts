import { app } from "../app";
import { extractUrl } from "../core/url";
import { $ } from "../dom";
import { t } from "../i18n";
import { orderSelection, wholeScreenSelection, type Selection } from "../vt";
import { copyOrShow, toast } from "./overlay";

const HANDLE_AIM_ABOVE_CELLS = 1.2;
const BAR_GAP_PX = 10;
const BAR_MIN_TOP_PX = 60;
const BAR_BELOW_OFFSET_PX = 28;
const SCREEN_MARGIN_PX = 8;

const selectionBar = () => $("#sel-bar");
const ENDS = ["start", "end"] as const;

export function setSelection(selection: Selection | null) {
  const view = app.view;
  if (!view) return;
  view.setSelection(selection);
  placeHandles();
  if (!selection) selectionBar().hidden = true;
}

export function clearSelection() {
  if (app.view?.selection) setSelection(null);
}

function placeHandles() {
  const { view } = app;
  const selection = view?.selection;
  for (const end of ENDS) {
    const handle = $(`#sel-${end}`);
    handle.hidden = !selection;
    if (!view || !selection) continue;
    const cell = end === "start" ? view.cellClientRect(selection.startCol, selection.startRow) : view.cellClientRect(selection.endCol, selection.endRow);
    handle.style.left = `${end === "start" ? cell.left : cell.left + cell.width}px`;
    handle.style.top = `${cell.top + cell.height}px`;
  }
}

export function openUrl(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

export function finishSelection() {
  showSelectionBar();
  const text = app.view?.selectedText() ?? "";
  if (text) void copyOnSelect(text);
}

async function copyOnSelect(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(t("コピーしました", "Copied"));
  } catch {}
}

function showSelectionBar() {
  const { view } = app;
  const selection = view?.selection;
  const bar = selectionBar();
  bar.hidden = !selection;
  if (!view || !selection) return;
  const openButton = $("#sel-open");
  const url = extractUrl(view.selectedText());
  openButton.hidden = url === null;
  openButton.dataset.url = url ?? "";

  const viewportW = visualViewport?.width ?? innerWidth;
  const viewportH = visualViewport?.height ?? innerHeight;
  const first = view.cellClientRect(selection.startCol, selection.startRow);
  const last = view.cellClientRect(selection.endCol, selection.endRow);
  const above = first.top - bar.offsetHeight - BAR_GAP_PX;
  const below = last.top + last.height + BAR_BELOW_OFFSET_PX;
  const top = above > BAR_MIN_TOP_PX ? above : Math.min(below, viewportH - bar.offsetHeight - SCREEN_MARGIN_PX);
  const anchorLeft =
    selection.startRow === selection.endRow ? first.left + (last.left + last.width - first.left - bar.offsetWidth) / 2 : first.left;
  bar.style.top = `${Math.max(BAR_MIN_TOP_PX, top)}px`;
  bar.style.left = `${Math.min(Math.max(SCREEN_MARGIN_PX, anchorLeft), Math.max(SCREEN_MARGIN_PX, viewportW - bar.offsetWidth - SCREEN_MARGIN_PX))}px`;
}

export async function copySelection() {
  const text = app.view?.selectedText() ?? "";
  if (!text) return;
  clearSelection();
  await copyOrShow(text, { copied: t("コピーしました", "Copied"), title: t("選択したテキスト", "Selected text") });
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
    if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
    finishSelection();
  };
  handle.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    selectionBar().hidden = true;
  });
  handle.addEventListener("pointermove", (e) => {
    const { view } = app;
    const selection = view?.selection;
    if (!handle.hasPointerCapture(e.pointerId) || !view || !selection) return;
    const fixedEnd = end === "start" ? { col: selection.endCol, row: selection.endRow } : { col: selection.startCol, row: selection.startRow };
    setSelection(orderSelection(fixedEnd, view.cellAt(e.clientX, e.clientY - view.cellHeight * HANDLE_AIM_ABOVE_CELLS)));
  });
  handle.addEventListener("pointerup", finishDrag);
  handle.addEventListener("pointercancel", finishDrag);
}

const isCopyShortcut = (e: KeyboardEvent) =>
  e.key.toLowerCase() === "c" && ((e.metaKey && !e.ctrlKey) || (e.ctrlKey && e.shiftKey));

export function setUpSelection() {
  for (const end of ENDS) dragHandle(end);
  $("#sel-open").addEventListener("click", () => {
    const url = $("#sel-open").dataset.url;
    if (!url) return;
    clearSelection();
    openUrl(url);
  });
  $("#sel-copy").addEventListener("click", () => void copySelection());
  $("#sel-all").addEventListener("click", selectWholeScreen);
  $("#sel-close").addEventListener("click", clearSelection);
  for (const button of selectionBar().querySelectorAll("button")) button.addEventListener("pointerdown", (e) => e.preventDefault());

  document.addEventListener("copy", (e) => {
    if (document.querySelector("dialog[open]")) return;
    const text = app.view?.selectedText() ?? "";
    if (!text || !e.clipboardData) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", text);
    clearSelection();
    toast(t("コピーしました", "Copied"));
  });

  visualViewport?.addEventListener("resize", () => {
    if (!app.view?.selection) return;
    placeHandles();
    if (!selectionBar().hidden) showSelectionBar();
  });

  document.addEventListener(
    "keydown",
    (e) => {
      if (!app.view?.selection || document.querySelector("dialog[open]")) return;
      if (isCopyShortcut(e)) void copySelection();
      else if (e.key === "Escape") clearSelection();
      else return;
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true },
  );
}
