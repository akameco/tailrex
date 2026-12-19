import { dropIndex, moveItem, shiftDirection } from "../core/reorder";
import { $, cx, h } from "../dom";
import { t } from "../i18n";
import { isStringArray, readJson, writeJson } from "../settings";
import { pressKey, sink } from "../terminal-input";
import { dialog, toast } from "./overlay";

const DEFAULT_SNIPPETS = [
  "/clear",
  "/compact",
  "yes",
  "continue",
  "git status",
];
const ENTER_CODEPOINT = 13;

const LONG_PRESS_MS = 350;
const LONG_PRESS_VIBRATION_MS = 10;
const TOUCH_SLOP_PX = 8;
const MOUSE_SLOP_PX = 4;
const AUTOSCROLL_EDGE_PX = 28;
const AUTOSCROLL_STEP_PX = 6;

type Drag = {
  rows: HTMLElement[];
  mids: number[];
  step: number;
  minDy: number;
  maxDy: number;
  startY: number;
  startScroll: number;
  to: number;
  raf: number;
  listTop: number;
  listBottom: number;
};

type Press = {
  row: HTMLElement;
  from: number;
  pointerId: number;
  isMouse: boolean;
  downX: number;
  downY: number;
  lastY: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  drag: Drag | undefined;
};

let editMode = false;
let press: Press | undefined;
let cachedSnippets: string[] | null = null;

const loadSnippets = () =>
  (cachedSnippets ??= readJson("snippets", isStringArray) ?? [
    ...DEFAULT_SNIPPETS,
  ]);
const saveSnippets = (snippets: string[]) => {
  cachedSnippets = [...snippets];
  writeJson("snippets", snippets);
};

function sendSnippet(text: string) {
  sink.text(text);
  pressKey("enter", "", ENTER_CODEPOINT);
}

function closeSnippetsPopover() {
  const popover = $("#snippets-popover");
  if (popover.matches(":popover-open")) popover.hidePopover();
}

function clearPress() {
  if (!press) return;
  clearTimeout(press.timer);
  if (press.drag) cancelAnimationFrame(press.drag.raf);
  if (press.row.hasPointerCapture(press.pointerId))
    press.row.releasePointerCapture(press.pointerId);
  $("#snippets-list").classList.remove("is-reordering");
  press = undefined;
}

function updateDrag() {
  if (!press?.drag) return;
  const { from, drag } = press;
  const scrolled = $("#snippets-list").scrollTop - drag.startScroll;
  const dy = Math.min(
    drag.maxDy,
    Math.max(drag.minDy, press.lastY - drag.startY + scrolled),
  );
  drag.to = dropIndex(drag.mids, from, drag.mids[from]! + dy);
  drag.rows.forEach((row, i) => {
    const offset =
      i === from ? dy : shiftDirection(i, from, drag.to) * drag.step;
    row.style.transform = `translateY(${offset}px)`;
  });
}

function autoScroll() {
  if (!press?.drag) return;
  const list = $("#snippets-list");
  const step =
    press.lastY < press.drag.listTop + AUTOSCROLL_EDGE_PX
      ? -AUTOSCROLL_STEP_PX
      : press.lastY > press.drag.listBottom - AUTOSCROLL_EDGE_PX
        ? AUTOSCROLL_STEP_PX
        : 0;
  if (step !== 0) {
    const before = list.scrollTop;
    list.scrollTop += step;
    if (list.scrollTop !== before) updateDrag();
  }
  press.drag.raf = requestAnimationFrame(autoScroll);
}

function beginDrag() {
  if (!press || press.drag) return;
  clearTimeout(press.timer);
  const list = $("#snippets-list");
  const rows = [...list.children] as HTMLElement[];
  const rects = rows.map((row) => row.getBoundingClientRect());
  const origin = rects[press.from]!;
  const listRect = list.getBoundingClientRect();
  press.drag = {
    rows,
    mids: rects.map((rect) => rect.top + rect.height / 2),
    step: rects.length > 1 ? rects[1]!.top - rects[0]!.top : 0,
    minDy: rects[0]!.top - origin.top,
    maxDy: rects.at(-1)!.top - origin.top,
    startY: press.downY,
    startScroll: list.scrollTop,
    to: press.from,
    raf: requestAnimationFrame(autoScroll),
    listTop: listRect.top,
    listBottom: listRect.bottom,
  };
  list.classList.add("is-reordering");
  press.row.classList.add("is-dragging");
  try {
    navigator.vibrate?.(LONG_PRESS_VIBRATION_MS);
  } catch {}
  updateDrag();
}

function onRowPointerDown(e: PointerEvent, from: number) {
  if (press || (e.pointerType === "mouse" && e.button !== 0)) return;
  const target = e.target as Element;
  if (target.closest(".snippet-remove-btn")) return;
  e.preventDefault();
  const row = e.currentTarget as HTMLElement;
  row.setPointerCapture(e.pointerId);
  press = {
    row,
    from,
    pointerId: e.pointerId,
    isMouse: e.pointerType === "mouse",
    downX: e.clientX,
    downY: e.clientY,
    lastY: e.clientY,
    timer: undefined,
    drag: undefined,
  };
  if (target.closest(".snippet-grip")) beginDrag();
  else press.timer = setTimeout(beginDrag, LONG_PRESS_MS);
}

function onRowPointerMove(e: PointerEvent) {
  if (e.pointerId !== press?.pointerId) return;
  press.lastY = e.clientY;
  if (press.drag) {
    updateDrag();
    return;
  }
  const moved = Math.hypot(e.clientX - press.downX, e.clientY - press.downY);
  if (press.isMouse) {
    if (moved > MOUSE_SLOP_PX) beginDrag();
  } else if (moved > TOUCH_SLOP_PX) {
    clearPress();
  }
}

function onRowPointerEnd(e: PointerEvent) {
  if (e.pointerId !== press?.pointerId) return;
  const { from, drag } = press;
  clearPress();
  if (!drag) return;
  if (e.type === "pointerup" && drag.to !== from)
    saveSnippets(moveItem(loadSnippets(), from, drag.to));
  renderSnippetsSheet();
}

async function addSnippet(): Promise<boolean> {
  const text = await dialog({
    title: t("よく使う入力を追加", "Add a snippet"),
    message: t(
      "タップすると、この文字と Enter を送ります。",
      "A tap sends this text and Enter.",
    ),
    value: "",
    ok: t("追加", "Add"),
  });
  const trimmed = text?.trim();
  if (!trimmed) return false;
  saveSnippets([...loadSnippets(), trimmed]);
  return true;
}

export function renderSnippetsSheet(resetEdit = false) {
  clearPress();
  if (resetEdit) editMode = false;
  const snippets = loadSnippets();
  if (snippets.length === 0) editMode = false;

  const editBtn = $<HTMLButtonElement>("#snippets-edit-btn");
  editBtn.hidden = snippets.length === 0;
  editBtn.setAttribute("aria-pressed", String(editMode));
  editBtn.textContent = editMode ? t("完了", "Done") : t("編集", "Edit");

  const list = $("#snippets-list");
  if (snippets.length === 0) {
    list.replaceChildren(
      h(
        "div",
        { className: "snippets-empty" },
        t("よく使うコマンドを追加できます", "Add frequently used commands"),
      ),
    );
    return;
  }

  list.replaceChildren(
    ...snippets.map((text, index) => {
      const isSlash = text.startsWith("/");
      const prefix = h(
        "span",
        {
          className: cx("snippet-prefix", isSlash && "is-slash"),
          "aria-hidden": "true",
        },
        isSlash ? "/" : "›",
      );
      const labelText = isSlash ? text.slice(1) : text;
      const body = h(
        "span",
        { className: "snippet-text", title: text },
        prefix,
        h("span", { className: "snippet-label" }, labelText),
      );

      if (editMode) {
        return h(
          "div",
          {
            className: "snippet-row is-editing",
            onpointerdown: (e: PointerEvent) => onRowPointerDown(e, index),
            onpointermove: onRowPointerMove,
            onpointerup: onRowPointerEnd,
            onpointercancel: onRowPointerEnd,
          },
          h("span", { className: "snippet-grip", "aria-hidden": "true" }),
          body,
          h(
            "button",
            {
              type: "button",
              className: "snippet-remove-btn",
              "aria-label": t(`削除: ${text}`, `Remove: ${text}`),
              onpointerdown: (e: Event) => e.preventDefault(),
              onclick: () => {
                saveSnippets(snippets.toSpliced(index, 1));
                renderSnippetsSheet();
              },
            },
            "✕",
          ),
        );
      }

      return h(
        "button",
        {
          type: "button",
          className: "snippet-row snippet-item",
          onpointerdown: (e: Event) => e.preventDefault(),
          onclick: () => {
            sendSnippet(text);
            try {
              navigator.vibrate?.(8);
            } catch {}
            closeSnippetsPopover();
          },
        },
        body,
        h("span", { className: "snippet-enter", "aria-hidden": "true" }, "↵"),
      );
    }),
  );
}

export function setUpSnippetsSheet() {
  const editBtn = $("#snippets-edit-btn");
  const addBtn = $("#snippets-add-btn");
  const list = $("#snippets-list");
  list.addEventListener(
    "touchmove",
    (e) => {
      if (press?.drag) e.preventDefault();
    },
    { passive: false },
  );
  list.addEventListener("contextmenu", (e) => {
    if (press) e.preventDefault();
  });
  editBtn.addEventListener("pointerdown", (e) => e.preventDefault());
  addBtn.addEventListener("pointerdown", (e) => e.preventDefault());
  editBtn.addEventListener("click", () => {
    editMode = !editMode;
    renderSnippetsSheet();
  });
  addBtn.addEventListener("click", () => {
    closeSnippetsPopover();
    void addSnippet().then((added) => {
      if (added) toast(t("追加しました", "Added"));
    });
  });
}

export function openSnippets() {
  renderSnippetsSheet(true);
  $("#snippets-popover").showPopover({ source: $("#dock-snippets") });
}
