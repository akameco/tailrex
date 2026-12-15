import { app } from "../app";
import { $ } from "../dom";
import { t } from "../i18n";
import { orderSelection, type Selection } from "../vt";
import { copyOrShow } from "./overlay";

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

export function showSelectionBar() {
  const { view } = app;
  const selection = view?.selection;
  const bar = selectionBar();
  bar.hidden = !selection;
  if (!view || !selection) return;
  const first = view.cellClientRect(selection.startCol, selection.startRow);
  const last = view.cellClientRect(selection.endCol, selection.endRow);
  const above = first.top - bar.offsetHeight - BAR_GAP_PX;
  const top = above > BAR_MIN_TOP_PX ? above : last.top + last.height + BAR_BELOW_OFFSET_PX;
  bar.style.top = `${Math.min(top, innerHeight - bar.offsetHeight - SCREEN_MARGIN_PX)}px`;
  bar.style.left = `${Math.min(Math.max(SCREEN_MARGIN_PX, first.left), innerWidth - bar.offsetWidth - SCREEN_MARGIN_PX)}px`;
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
  setSelection({ startCol: 0, startRow: 0, endCol: frame.cols - 1, endRow: frame.rows - 1 });
  showSelectionBar();
}

function dragHandle(end: (typeof ENDS)[number]) {
  const handle = $(`#sel-${end}`);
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
  handle.addEventListener("pointerup", (e) => {
    handle.releasePointerCapture(e.pointerId);
    showSelectionBar();
  });
}

const isCopyShortcut = (e: KeyboardEvent) =>
  e.key.toLowerCase() === "c" && ((e.metaKey && !e.ctrlKey) || (e.ctrlKey && e.shiftKey));

export function setUpSelection() {
  for (const end of ENDS) dragHandle(end);
  $("#sel-copy").addEventListener("click", () => void copySelection());
  $("#sel-all").addEventListener("click", selectWholeScreen);
  $("#sel-close").addEventListener("click", clearSelection);
  for (const button of selectionBar().querySelectorAll("button")) button.addEventListener("pointerdown", (e) => e.preventDefault());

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
