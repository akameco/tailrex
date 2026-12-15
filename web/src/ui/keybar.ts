import { $, cx, h } from "../dom";
import { t } from "../i18n";
import type { Mods } from "../input";
import { isStringArray, readJson, writeJson } from "../settings";
import { imeField, input, pressKey, sink } from "../terminal-input";
import { pickFiles } from "../uploads";
import { keyboardVisible } from "./layout";
import { dialog } from "./overlay";
import { openSnippets } from "./snippets";

const LONG_PRESS_MS = 500;
const CTRL_C = { key: "key_c", mods: "ctrl", codepoint: "c".codePointAt(0)! };
const DEFAULT_TEXT_KEYS = ["/", "-"];
const WORD_LABEL = /^[A-Z][a-z]+$/;
const SVG_NS = "http://www.w3.org/2000/svg";

const ICONS = {
  attach: ["M20.5 11.5 12 20a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4L15 7.5"],
  paste: ["M9 3.5h6v3H9z", "M9 5H5.5v15.5h13V5H15"],
  keyboard: [
    "M4 6h16a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 18H4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 6Z",
    "M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8",
  ],
  snippets: ["M9 6h11.5M9 12h11.5M9 18h11.5", "M4 6h.01M4 12h.01M4 18h.01"],
  left: ["M19 12H5M11 6l-6 6 6 6"],
  up: ["M12 19V5M6 11l6-6 6 6"],
  right: ["M5 12h14M13 6l6 6-6 6"],
  down: ["M12 5v14M6 13l6 6 6-6"],
  enter: ["M19 5v7a3 3 0 0 1-3 3H5", "M9 11l-4 4 4 4"],
};

type Key =
  | { kind: "key"; label: string; key: string; area?: string; icon?: keyof typeof ICONS }
  | { kind: "mod"; label: string; mod: keyof Mods }
  | { kind: "text"; slot: number }
  | { kind: "action"; label: string; run: () => unknown; area?: string; icon?: keyof typeof ICONS };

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

async function pasteClipboard() {
  const text = await navigator.clipboard.readText().catch(() =>
    dialog({
      title: t("貼り付け", "Paste"),
      message: t("クリップボードを読めませんでした。ここに貼り付けてください。", "Couldn't read the clipboard. Paste here instead."),
      value: "",
      ok: t("送る", "Send"),
    }),
  );
  if (text) sink.paste(text);
}

function toggleSoftKeyboard() {
  if (keyboardVisible()) imeField().blur();
  else input.focus();
}

const KEYS: Key[] = [
  { kind: "action", label: t("キーボード", "Keyboard"), run: toggleSoftKeyboard, area: "kb-keyboard", icon: "keyboard" },
  { kind: "key", label: "Esc", key: "escape" },
  { kind: "key", label: "Tab", key: "tab" },
  { kind: "mod", label: "Ctrl", mod: "ctrl" },
  { kind: "mod", label: "Alt", mod: "alt" },
  { kind: "action", label: t("ファイルを送る", "Attach a file"), run: pickFiles, area: "kb-attach", icon: "attach" },
  { kind: "action", label: "^C", run: () => pressKey(CTRL_C.key, CTRL_C.mods, CTRL_C.codepoint) },
  ...DEFAULT_TEXT_KEYS.map((_, slot): Key => ({ kind: "text", slot })),
  { kind: "mod", label: "Shift", mod: "shift" },
  { kind: "key", label: t("左", "Left"), key: "arrow_left", area: "kb-left", icon: "left" },
  { kind: "key", label: t("上", "Up"), key: "arrow_up", area: "kb-up", icon: "up" },
  { kind: "key", label: t("右", "Right"), key: "arrow_right", area: "kb-right", icon: "right" },
  { kind: "action", label: t("貼り付け", "Paste"), run: pasteClipboard, area: "kb-paste", icon: "paste" },
  { kind: "key", label: t("下", "Down"), key: "arrow_down", area: "kb-down", icon: "down" },
  { kind: "action", label: t("よく使う入力", "Snippets"), run: openSnippets, area: "kb-snip", icon: "snippets" },
  { kind: "key", label: "Enter", key: "enter", area: "kb-enter", icon: "enter" },
];

export function textKeys(): string[] {
  const saved = readJson("textkeys", isStringArray) ?? [];
  return DEFAULT_TEXT_KEYS.map((fallback, slot) => saved[slot] || fallback);
}

async function editTextKey(slot: number) {
  const keys = textKeys();
  const fallback = DEFAULT_TEXT_KEYS[slot]!;
  const text = await dialog({
    title: t("キーの文字を変える", "Change this key"),
    message: t(
      `タップでこの文字を入力します（Enter は送りません）。空にすると「${fallback}」に戻ります。`,
      `A tap types this text (no Enter). Leave it empty to go back to "${fallback}".`,
    ),
    value: keys[slot],
    ok: t("保存", "Save"),
  });
  if (text === null) return;
  keys[slot] = text || fallback;
  writeJson("textkeys", keys);
  renderKeybar();
}

function onLongPress(button: HTMLButtonElement, action: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fired = false;
  const cancel = () => clearTimeout(timer);
  button.addEventListener("pointerdown", () => {
    fired = false;
    timer = setTimeout(() => {
      fired = true;
      action();
    }, LONG_PRESS_MS);
  });
  for (const type of ["pointerup", "pointercancel", "pointerleave"] as const) button.addEventListener(type, cancel);
  button.addEventListener("contextmenu", (e) => e.preventDefault());
  button.addEventListener("click", (e) => fired && e.stopImmediatePropagation(), { capture: true });
}

const labelContent = (label: string) =>
  WORD_LABEL.test(label) ? [h("span", { className: "kb-cap" }, label[0]), h("span", { className: "kb-rest" }, label.slice(1))] : [label];

function press(key: Key, texts: string[]) {
  switch (key.kind) {
    case "key":
      if (key.key === "enter") input.commitComposition();
      return input.pressKey(key.key);
    case "mod":
      return input.toggleMod(key.mod);
    case "text":
      return input.typeText(texts[key.slot]!);
    case "action":
      return void key.run();
  }
}

function keyButton(key: Key, texts: string[]) {
  const isOn = key.kind === "mod" && input.mods[key.mod];
  const isLocked = key.kind === "mod" && input.locked[key.mod];
  const className = cx(
    "kb",
    isOn && "on",
    isLocked && "locked",
    key.kind === "text" && "kb-text",
    "area" in key && key.area,
  );
  const iconName = key.kind === "action" || key.kind === "key" ? key.icon : undefined;
  const spokenLabel = iconName && "label" in key ? key.label : null;
  const button = h(
    "button",
    {
      className,
      "aria-label": spokenLabel,
      title: spokenLabel,
      onpointerdown: (e: Event) => e.preventDefault(),
      onclick: () => press(key, texts),
    },
    ...(key.kind === "text" ? [texts[key.slot]!] : iconName ? [icon(iconName)] : labelContent(key.label)),
  );
  if (key.kind === "text") onLongPress(button, () => void editTextKey(key.slot));
  return button;
}

export function renderKeybar() {
  const texts = textKeys();
  $("#keybar").replaceChildren(...KEYS.map((key) => keyButton(key, texts)));
}

input.onModsChange = renderKeybar;
