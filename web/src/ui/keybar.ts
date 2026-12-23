import { tryCapturePointer, tryReleasePointer, tryVibrate } from "../dom.ts";
import {
  classifyKeyGesture,
  createTrackpadState,
  DEFAULT_TEXT_KEYS,
  resolvePageSwipe,
  resolveTextKeys,
  rubberBandOffset,
  stepTrackpad,
  type ArrowKey,
  type KeyGestureKind,
} from "../core/keybar-gesture";
import {
  isKeybarExpanded,
  keyboardWasDismissed,
  type KeyboardSighting,
} from "../core/keybar-state";
import { app, store } from "../app";
import {
  FILE_VIEWER_FLAVOR,
  FS_BROWSER_FLAVOR,
} from "../core/rex-capabilities";
import { $, cx, h } from "../dom";
import { t } from "../i18n";
import type { Mods } from "../input";
import { isStringArray, readJson, writeJson } from "../settings";
import { imeField, input, pressKey } from "../terminal-input";
import { previewSelectedFsItem } from "./block-actions";
import { isTouchScreen, keyboardVisible, onViewportChange } from "./layout";

const LONG_PRESS_MS = 500;
const REPEAT_DELAY_MS = 320;
const REPEAT_INTERVAL_MS = 65;
const POPUP_MARGIN_PX = 8;
const POPUP_GAP_PX = 8;
const CTRL_C = { key: "key_c", mods: "ctrl", codepoint: "c".codePointAt(0)! };
const CTRL_D = { key: "key_d", mods: "ctrl", codepoint: "d".codePointAt(0)! };
const CTRL_R = { key: "key_r", mods: "ctrl", codepoint: "r".codePointAt(0)! };
const CTRL_L = { key: "key_l", mods: "ctrl", codepoint: "l".codePointAt(0)! };
const WORD_LABEL = /^[A-Z][a-z]+$/;
const SVG_NS = "http://www.w3.org/2000/svg";

const ICONS = {
  keyboard: [
    "M4 6h16a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 18H4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 6Z",
    "M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8",
  ],
  left: ["M19 12H5M11 6l-6 6 6 6"],
  up: ["M12 19V5M6 11l6-6 6 6"],
  right: ["M5 12h14M13 6l6 6-6 6"],
  down: ["M12 5v14M6 13l6 6 6-6"],
  enter: ["M19 5v7a3 3 0 0 1-3 3H5", "M9 11l-4 4 4 4"],
  chevronLeft: ["M15 6l-6 6 6 6"],
  chevronRight: ["M9 6l6 6-6 6"],
};

const ARROW_SYMBOL: Record<ArrowKey, string> = {
  arrow_up: "↑",
  arrow_down: "↓",
  arrow_left: "←",
  arrow_right: "→",
};

const ARROW_DIR_ATTR: Record<ArrowKey, string> = {
  arrow_up: "up",
  arrow_down: "down",
  arrow_left: "left",
  arrow_right: "right",
};

type FlickSpec = {
  hint: string;
  popup?: string;
  run: () => void;
};

type ActionKeyDef = {
  kind: "action" | "text";
  area: string;
  label: string;
  ariaLabel?: string;
  popupLabel?: string;
  hidesTapPopup?: boolean;
  icon?: keyof typeof ICONS;
  flick?: FlickSpec;
  tap: () => void;
  longPress?: () => void;
};

type ModKeyDef = {
  kind: "mod";
  area: string;
  label: string;
  mod: keyof Mods;
};

type KeyDef = ActionKeyDef | ModKeyDef;

let currentPage: 0 | 1 = 0;
let keyboardOpen = false;
let viewportEl: HTMLElement | null = null;
let trackEl: HTMLElement | null = null;
let dotsBtnEl: HTMLButtonElement | null = null;
const modButtons = new Map<keyof Mods, HTMLButtonElement>();
let keyboardBtnEl: HTMLButtonElement | null = null;

function icon(name: keyof typeof ICONS) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ICONS[name]) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function toggleSoftKeyboard() {
  if (keyboardVisible()) imeField().blur();
  else input.focus();
}

export function textKeys(): [string, string, string, string] {
  return resolveTextKeys(readJson("textkeys", isStringArray));
}

function editTextKeys(pairIndex: 0 | 1) {
  const root = $<HTMLDialogElement>("#dialog");
  const keys = textKeys();
  const base = pairIndex * 2;
  const tapFallback = DEFAULT_TEXT_KEYS[base]!;
  const flickFallback = DEFAULT_TEXT_KEYS[base + 1]!;
  const tapField = h("input", {
    className: "field",
    name: "tap",
    value: keys[base],
    autocomplete: "off",
  });
  const flickField = h("input", {
    className: "field",
    name: "flick",
    value: keys[base + 1],
    autocomplete: "off",
  });

  if (root.open) root.close();
  root.replaceChildren(
    h(
      "form",
      {
        method: "dialog",
        className: "dialog-card",
        onsubmit: () => {
          const next = [...keys] as [string, string, string, string];
          next[base] = tapField.value || tapFallback;
          next[base + 1] = flickField.value || flickFallback;
          writeJson("textkeys", next);
          renderKeybar();
        },
      },
      h("h2", {}, t("キーの文字を変える", "Customize text key")),
      h(
        "p",
        {},
        t(
          `空にすると「${tapFallback}」「${flickFallback}」に戻ります。`,
          `Leave empty to reset to "${tapFallback}" and "${flickFallback}".`,
        ),
      ),
      h(
        "label",
        { className: "kb-edit-label" },
        h("span", {}, t("タップ", "Tap")),
        tapField,
      ),
      h(
        "label",
        { className: "kb-edit-label" },
        h("span", {}, t("上フリック", "Flick up")),
        flickField,
      ),
      h(
        "div",
        { className: "dialog-actions" },
        h(
          "button",
          { formnovalidate: true, value: "", className: "btn" },
          t("キャンセル", "Cancel"),
        ),
        h(
          "button",
          { value: "ok", className: "btn btn-primary" },
          t("保存", "Save"),
        ),
      ),
    ),
  );
  root.showModal();
  tapField.select();
}

function showPopup(anchor: HTMLElement, text: string, flick = false) {
  const popup = $("#kb-popup");
  const rect = anchor.getBoundingClientRect();
  popup.textContent = text;
  popup.classList.toggle("is-flick", flick);
  popup.classList.add("is-visible");
  const halfWidth = Math.max(22, popup.offsetWidth / 2);
  const center = Math.min(
    Math.max(rect.left + rect.width / 2, halfWidth + POPUP_MARGIN_PX),
    innerWidth - halfWidth - POPUP_MARGIN_PX,
  );
  popup.style.left = `${Math.round(center)}px`;
  popup.style.top = `${Math.round(rect.top - POPUP_GAP_PX)}px`;
}

function hidePopup() {
  const popup = $("#kb-popup");
  popup.classList.remove("is-visible", "is-flick");
}

function applyTrackPage(page: 0 | 1, dragDx = 0) {
  if (!trackEl) return;
  trackEl.style.transform = dragDx
    ? `translateX(calc(${-page * 50}% + ${dragDx}px))`
    : `translateX(${-page * 50}%)`;
}

export function goToPage(page: 0 | 1) {
  currentPage = page;
  trackEl?.classList.remove("is-dragging");
  applyTrackPage(page);
  if (dotsBtnEl) {
    dotsBtnEl.dataset.page = String(page);
    dotsBtnEl.setAttribute(
      "aria-label",
      page === 0
        ? t("拡張キーを表示", "Show extra keys")
        : t("基本キーに戻る", "Back to main keys"),
    );
  }
}

function syncModState() {
  const mods = input.mods;
  const locked = input.locked;
  for (const [mod, btn] of modButtons) {
    const isOn = mods[mod];
    btn.classList.toggle("on", isOn);
    btn.classList.toggle("locked", locked[mod]);
    btn.setAttribute("aria-pressed", String(isOn));
  }
  const hasActiveMod = mods.ctrl || mods.alt || mods.shift;
  dotsBtnEl?.classList.toggle("has-active-mod", hasActiveMod);
}

function syncKeyboardState() {
  $("#keybar").classList.toggle("is-keyboard-open", keyboardOpen);
  if (keyboardBtnEl) {
    keyboardBtnEl.classList.toggle("is-kb-open", keyboardOpen);
    keyboardBtnEl.setAttribute("aria-pressed", String(keyboardOpen));
  }
}

const labelContent = (label: string) =>
  WORD_LABEL.test(label)
    ? [
        h("span", { className: "kb-cap" }, label[0]),
        h("span", { className: "kb-rest" }, label.slice(1)),
      ]
    : [label];

function attachStandardKeyEvents(button: HTMLButtonElement, key: KeyDef) {
  let pointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastTime = 0;
  let velocityX = 0;
  let gesture: KeyGestureKind = "tap";
  let longPressTimer: ReturnType<typeof setTimeout> | undefined;
  let longPressFired = false;

  const tapAction = () => {
    if (key.kind === "mod") input.toggleMod(key.mod);
    else key.tap();
  };

  const clearTimers = () => {
    clearTimeout(longPressTimer);
    longPressTimer = undefined;
  };

  const cleanup = () => {
    clearTimers();
    button.classList.remove("is-pressed", "is-flick");
    hidePopup();
    if (pointerId !== null) {
      tryReleasePointer(button, pointerId);
    }
    pointerId = null;
  };

  const showTapPopup = () => {
    if (key.kind === "mod") showPopup(button, key.label);
    else if (key.hidesTapPopup) hidePopup();
    else showPopup(button, key.popupLabel ?? key.label);
  };

  const showFlickPopup = (flick: FlickSpec) =>
    showPopup(button, flick.popup ?? flick.hint, true);

  button.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    pointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    lastX = e.clientX;
    lastTime = e.timeStamp || performance.now();
    velocityX = 0;
    gesture = "tap";
    longPressFired = false;
    tryCapturePointer(button, e.pointerId);
    button.classList.add("is-pressed");
    showTapPopup();

    if (key.kind !== "mod" && key.longPress) {
      const runLongPress = key.longPress;
      longPressTimer = setTimeout(() => {
        longPressFired = true;
        cleanup();
        tryVibrate(10);
        runLongPress();
      }, LONG_PRESS_MS);
    }
  });

  button.addEventListener("pointermove", (e) => {
    if (e.pointerId !== pointerId) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const now = e.timeStamp || performance.now();
    const dt = Math.max(1, now - lastTime);
    velocityX = velocityX * 0.6 + ((e.clientX - lastX) / dt) * 0.4;
    lastX = e.clientX;
    lastTime = now;

    if (gesture === "page-swipe") {
      applyTrackPage(currentPage, rubberBandOffset(dx, currentPage));
      return;
    }

    const next = classifyKeyGesture(
      dx,
      dy,
      key.kind !== "mod" && Boolean(key.flick),
    );
    if (next === "page-swipe") {
      gesture = "page-swipe";
      clearTimers();
      button.classList.remove("is-pressed", "is-flick");
      hidePopup();
      trackEl?.classList.add("is-dragging");
      applyTrackPage(currentPage, rubberBandOffset(dx, currentPage));
      return;
    }

    if (next !== gesture) {
      gesture = next;
      if (next === "flick-up") {
        clearTimers();
        button.classList.add("is-flick");
        if (key.kind !== "mod" && key.flick) showFlickPopup(key.flick);
        tryVibrate(8);
      } else {
        button.classList.remove("is-flick");
        showTapPopup();
      }
    }
  });

  button.addEventListener("pointerup", (e) => {
    if (e.pointerId !== pointerId) return;
    const dx = e.clientX - startX;
    const finalGesture = gesture;
    const wasLongPress = longPressFired;
    cleanup();

    if (finalGesture === "page-swipe") {
      const width = viewportEl?.clientWidth || innerWidth;
      goToPage(resolvePageSwipe(currentPage, dx, velocityX, width));
      return;
    }
    if (wasLongPress) return;
    if (finalGesture === "flick-up" && key.kind !== "mod" && key.flick) {
      key.flick.run();
    } else {
      tapAction();
    }
  });

  button.addEventListener("pointercancel", (e) => {
    if (e.pointerId !== pointerId) return;
    const wasSwiping = gesture === "page-swipe";
    cleanup();
    if (wasSwiping) goToPage(currentPage);
  });

  button.addEventListener("contextmenu", (e) => e.preventDefault());

  button.addEventListener("click", (e) => {
    if (e.detail !== 0) return;
    tapAction();
  });
}

function keyButton(key: KeyDef): HTMLButtonElement {
  const isMod = key.kind === "mod";
  const spokenLabel =
    key.kind !== "mod"
      ? (key.ariaLabel ?? (key.icon ? key.label : null))
      : null;
  const button = h(
    "button",
    {
      type: "button",
      className: cx("kb", key.kind === "text" && "kb-text", key.area),
      "aria-label": spokenLabel,
      title: spokenLabel,
    },
    ...(key.kind !== "mod" && key.icon
      ? [icon(key.icon)]
      : labelContent(key.label)),
    key.kind !== "mod" && key.flick
      ? h(
          "span",
          { className: "kb-sub", "aria-hidden": "true" },
          key.flick.hint,
        )
      : null,
  );
  if (isMod) modButtons.set(key.mod, button);
  if (key.area === "kb-keyboard") keyboardBtnEl = button;
  attachStandardKeyEvents(button, key);
  return button;
}

function createCursorPad(): HTMLDivElement {
  const upZone = h(
    "span",
    { className: "kb-pad-half", "data-zone": "up" },
    icon("up"),
  );
  const downZone = h(
    "span",
    { className: "kb-pad-half", "data-zone": "down" },
    icon("down"),
  );
  const leftEdge = h(
    "span",
    { className: "kb-pad-edge kb-pad-left", "aria-hidden": "true" },
    icon("chevronLeft"),
  );
  const rightEdge = h(
    "span",
    { className: "kb-pad-edge kb-pad-right", "aria-hidden": "true" },
    icon("chevronRight"),
  );
  const pad = h(
    "div",
    {
      className: "kb kb-cursor-pad",
      role: "group",
      "aria-label": t(
        "カーソルパッド（タップで上下、ドラッグで全方向）",
        "Cursor pad (tap for up/down, drag for all directions)",
      ),
    },
    leftEdge,
    upZone,
    h("span", { className: "kb-pad-divider", "aria-hidden": "true" }),
    downZone,
    rightEdge,
  );

  let pointerId: number | null = null;
  let tapKey: "arrow_up" | "arrow_down" = "arrow_up";
  let trackpad = createTrackpadState(0, 0);
  let repeatDelay: ReturnType<typeof setTimeout> | undefined;
  let repeatInterval: ReturnType<typeof setInterval> | undefined;
  let repeated = false;

  const stopRepeat = () => {
    clearTimeout(repeatDelay);
    clearInterval(repeatInterval);
    repeatDelay = undefined;
    repeatInterval = undefined;
  };

  const cleanup = () => {
    stopRepeat();
    upZone.classList.remove("is-pressed");
    downZone.classList.remove("is-pressed");
    pad.classList.remove("is-scrubbing");
    delete pad.dataset.dir;
    hidePopup();
    if (pointerId !== null) {
      tryReleasePointer(pad, pointerId);
    }
    pointerId = null;
  };

  pad.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    pointerId = e.pointerId;
    const rect = pad.getBoundingClientRect();
    const isLeftHalf = e.clientX < rect.left + rect.width / 2;
    tapKey = isLeftHalf ? "arrow_up" : "arrow_down";
    trackpad = createTrackpadState(e.clientX, e.clientY);
    repeated = false;

    tryCapturePointer(pad, e.pointerId);

    const activeZone = isLeftHalf ? upZone : downZone;
    activeZone.classList.add("is-pressed");
    showPopup(activeZone, ARROW_SYMBOL[tapKey], false);

    repeatDelay = setTimeout(() => {
      repeated = true;
      input.pressKey(tapKey);
      tryVibrate(4);
      repeatInterval = setInterval(() => {
        input.pressKey(tapKey);
        tryVibrate(4);
      }, REPEAT_INTERVAL_MS);
    }, REPEAT_DELAY_MS);
  });

  pad.addEventListener("pointermove", (e) => {
    if (e.pointerId !== pointerId) return;
    const step = stepTrackpad(trackpad, e.clientX, e.clientY);
    trackpad = step.state;
    if (!trackpad.active) return;

    stopRepeat();
    upZone.classList.remove("is-pressed");
    downZone.classList.remove("is-pressed");
    pad.classList.add("is-scrubbing");

    for (const k of step.keys) input.pressKey(k);
    if (step.keys.length > 0) tryVibrate(6);
    if (step.lastDirection) {
      pad.dataset.dir = ARROW_DIR_ATTR[step.lastDirection];
      showPopup(pad, ARROW_SYMBOL[step.lastDirection], true);
    }
  });

  pad.addEventListener("pointerup", (e) => {
    if (e.pointerId !== pointerId) return;
    const shouldTap = !trackpad.active && !repeated;
    const key = tapKey;
    cleanup();
    if (shouldTap) input.pressKey(key);
  });

  pad.addEventListener("pointercancel", (e) => {
    if (e.pointerId !== pointerId) return;
    cleanup();
  });

  pad.addEventListener("contextmenu", (e) => e.preventDefault());
  return pad;
}

function buildPages(texts: [string, string, string, string]): {
  main: KeyDef[];
  extra: KeyDef[];
} {
  const main: KeyDef[] = [
    {
      kind: "action",
      area: "kb-keyboard",
      label: t("キーボード", "Keyboard"),
      hidesTapPopup: true,
      icon: "keyboard",
      flick: { hint: "⋯", popup: t("拡張", "More"), run: () => goToPage(1) },
      tap: toggleSoftKeyboard,
    },
    {
      kind: "action",
      area: "kb-esc",
      label: "Esc",
      flick: {
        hint: "^C",
        run: () => pressKey(CTRL_C.key, CTRL_C.mods, CTRL_C.codepoint),
      },
      tap: () => input.pressKey("escape"),
    },
    {
      kind: "action",
      area: "kb-tab",
      label: "Tab",
      flick: {
        hint: "⇧",
        popup: "⇧Tab",
        run: () => input.pressKey("tab", "shift"),
      },
      tap: () => input.pressKey("tab"),
    },
    {
      kind: "text",
      area: "kb-text",
      label: texts[0],
      ariaLabel: t(
        `文字入力 ${texts[0]}（上フリックで ${texts[1]}、長押しで変更）`,
        `Type ${texts[0]} (flick up for ${texts[1]}, hold to edit)`,
      ),
      flick: { hint: texts[1], run: () => input.typeText(texts[1]) },
      tap: () => input.typeText(texts[0]),
      longPress: () => editTextKeys(0),
    },
    {
      kind: "text",
      area: "kb-text-dash",
      label: texts[2],
      ariaLabel: t(
        `文字入力 ${texts[2]}（上フリックで ${texts[3]}、長押しで変更）`,
        `Type ${texts[2]} (flick up for ${texts[3]}, hold to edit)`,
      ),
      flick: { hint: texts[3], run: () => input.typeText(texts[3]) },
      tap: () => input.typeText(texts[2]),
      longPress: () => editTextKeys(1),
    },
    {
      kind: "action",
      area: "kb-enter",
      label: "Enter",
      popupLabel: "↵",
      icon: "enter",
      flick: {
        hint: "⇧",
        popup: "⇧↵",
        run: () => {
          input.commitComposition(keyboardVisible());
          input.pressKey("enter", "shift");
        },
      },
      tap: () => {
        input.commitComposition(keyboardVisible());
        input.pressKey("enter");
      },
    },
  ];

  const extra: KeyDef[] = [
    {
      kind: "action",
      area: "kb-back",
      label: t("戻る", "Back"),
      popupLabel: "‹",
      icon: "chevronLeft",
      tap: () => goToPage(0),
    },
    {
      kind: "action",
      area: "kb-ctrlc",
      label: "^C",
      flick: {
        hint: "^D",
        run: () => pressKey(CTRL_D.key, CTRL_D.mods, CTRL_D.codepoint),
      },
      tap: () => pressKey(CTRL_C.key, CTRL_C.mods, CTRL_C.codepoint),
    },
    {
      kind: "action",
      area: "kb-ctrlr",
      label: "^R",
      flick: {
        hint: "^L",
        run: () => pressKey(CTRL_L.key, CTRL_L.mods, CTRL_L.codepoint),
      },
      tap: () => pressKey(CTRL_R.key, CTRL_R.mods, CTRL_R.codepoint),
    },
    { kind: "mod", area: "kb-ctrl", label: "Ctrl", mod: "ctrl" },
    { kind: "mod", area: "kb-alt", label: "Alt", mod: "alt" },
    { kind: "mod", area: "kb-shift", label: "Shift", mod: "shift" },
    {
      kind: "action",
      area: "kb-pipe",
      label: "|",
      flick: { hint: "~", run: () => input.typeText("~") },
      tap: () => input.typeText("|"),
    },
  ];

  return { main, extra };
}

export function renderKeybar() {
  modButtons.clear();
  keyboardBtnEl = null;

  const texts = textKeys();
  const { main, extra } = buildPages(texts);
  const [kb, esc, tab, slashKey, dashKey, enter] = main;

  const mainPage = h(
    "div",
    { className: "kb-page kb-page-main" },
    keyButton(kb!),
    keyButton(esc!),
    keyButton(tab!),
    keyButton(slashKey!),
    keyButton(dashKey!),
    createCursorPad(),
    keyButton(enter!),
  );

  const extraPage = h(
    "div",
    { className: "kb-page kb-page-extra" },
    ...extra.map((def) => keyButton(def)),
  );

  trackEl = h("div", { className: "kb-track" }, mainPage, extraPage);
  viewportEl = h("div", { className: "kb-viewport" }, trackEl);
  dotsBtnEl = h(
    "button",
    {
      type: "button",
      className: "kb-dots",
      "data-page": String(currentPage),
      onpointerdown: (e: Event) => e.preventDefault(),
      onclick: () => goToPage(currentPage === 0 ? 1 : 0),
    },
    h("span", { className: "kb-dot" }),
    h("span", { className: "kb-dot kb-dot-extra" }),
  );

  $("#keybar").replaceChildren(viewportEl, dotsBtnEl);
  goToPage(currentPage);
  syncModState();
  syncKeyboardState();
}

// iPadOS は pointerdown を preventDefault しても、touchend のあとに mousedown を送ってくることがあり、既定の動作で入力欄のフォーカスが外れる。
function keepInputFocusOnKeybarTap() {
  $("#keybar").addEventListener("mousedown", (e) => e.preventDefault());
}

export function setUpKeybar() {
  keepInputFocusOnKeybarTap();
  const field = imeField();
  let composing = false;
  let seenOpen: KeyboardSighting = null;
  const syncExpanded = () => {
    const now = {
      imeFocused: document.activeElement === field,
      keyboardOpen: keyboardVisible(),
      touchScreen: isTouchScreen(),
      width: visualViewport?.width ?? innerWidth,
    };
    const dismissed = keyboardWasDismissed(seenOpen, now);
    seenOpen = now.keyboardOpen ? { width: now.width } : null;
    if (dismissed) return field.blur();
    keyboardOpen = isKeybarExpanded({ ...now, composing });
    syncKeyboardState();
  };
  field.addEventListener("focus", syncExpanded);
  field.addEventListener("blur", () => {
    composing = false;
    syncExpanded();
  });
  field.addEventListener("compositionstart", () => {
    composing = true;
    syncExpanded();
  });
  field.addEventListener("compositionend", () => {
    composing = false;
    syncExpanded();
  });
  onViewportChange(syncExpanded);
  syncExpanded();
}

let renderedContextFlavor = "";

export function renderContextKeybar() {
  const bar = $("#kb-context-bar");
  const block = app.current
    ? store.findBlock(app.current.blockId)?.block
    : undefined;
  const flavor =
    block?.flavor === FS_BROWSER_FLAVOR || block?.flavor === FILE_VIEWER_FLAVOR
      ? block.flavor
      : "";
  bar.hidden = !flavor;
  if (!flavor) {
    renderedContextFlavor = "";
    return;
  }
  if (flavor === renderedContextFlavor) return;
  renderedContextFlavor = flavor;

  const items: { label: string; run: () => void }[] =
    flavor === FS_BROWSER_FLAVOR
      ? [
          {
            label: t("開く ↵", "Open ↵"),
            run: () => pressKey("enter", "", 13),
          },
          {
            label: t("親 h", "Up h"),
            run: () => input.typeText("h"),
          },
          {
            label: t("検索 /", "Filter /"),
            run: () => input.typeText("/"),
          },
          {
            label: t("コピー y", "Copy y"),
            run: () => input.typeText("y"),
          },
          {
            label: t("隠し .", "Hidden ."),
            run: () => input.typeText("."),
          },
          {
            label: t("名前変更 r", "Rename r"),
            run: () => input.typeText("r"),
          },
          {
            label: t("プレビュー", "Preview"),
            run: () => void previewSelectedFsItem(),
          },
        ]
      : [
          {
            label: t("表示切替 Tab", "Mode Tab"),
            run: () => pressKey("tab", "", 9),
          },
          {
            label: t("Hex x", "Hex x"),
            run: () => input.typeText("x"),
          },
          {
            label: t("詳細 i", "Details i"),
            run: () => input.typeText("i"),
          },
          {
            label: t("ヘッダ t", "Header t"),
            run: () => input.typeText("t"),
          },
          {
            label: t("再読込 R", "Reload R"),
            run: () => input.typeText("R"),
          },
        ];

  bar.replaceChildren(
    ...items.map((item) =>
      h(
        "button",
        {
          type: "button",
          className: "kb-ctx-btn",
          onpointerdown: (e: Event) => e.preventDefault(),
          onclick: item.run,
        },
        item.label,
      ),
    ),
  );
}

input.onModsChange = syncModState;
