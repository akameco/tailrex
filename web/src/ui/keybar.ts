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
const DEFAULT_TEXT_KEYS = ["/", "-", "|", "~"];
const WORD_LABEL = /^[A-Z][a-z]+$/;

type Key =
  | { kind: "key"; label: string; key: string; area?: string }
  | { kind: "mod"; label: string; mod: keyof Mods }
  | { kind: "text"; slot: number }
  | { kind: "action"; label: string; run: () => unknown; area?: string; wide?: boolean };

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
  { kind: "action", label: "⌨", run: toggleSoftKeyboard },
  { kind: "key", label: "Esc", key: "escape" },
  { kind: "key", label: "Tab", key: "tab" },
  { kind: "mod", label: "Ctrl", mod: "ctrl" },
  { kind: "mod", label: "Alt", mod: "alt" },
  { kind: "mod", label: "Shift", mod: "shift" },
  { kind: "action", label: "^C", run: () => pressKey(CTRL_C.key, CTRL_C.mods, CTRL_C.codepoint) },
  ...DEFAULT_TEXT_KEYS.map((_, slot): Key => ({ kind: "text", slot })),
  { kind: "action", label: t("貼付", "Paste"), run: pasteClipboard, wide: true },
  { kind: "key", label: "←", key: "arrow_left", area: "kb-left" },
  { kind: "key", label: "↑", key: "arrow_up", area: "kb-up" },
  { kind: "key", label: "→", key: "arrow_right", area: "kb-right" },
  { kind: "key", label: "↓", key: "arrow_down", area: "kb-down" },
  { kind: "action", label: "+", run: pickFiles, area: "kb-attach" },
  { kind: "action", label: "★", run: openSnippets, area: "kb-snip" },
  { kind: "key", label: "⏎", key: "enter", area: "kb-enter" },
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
    key.kind === "action" && key.wide && "wide",
    "area" in key && key.area,
  );
  const button = h(
    "button",
    { className, onpointerdown: (e: Event) => e.preventDefault(), onclick: () => press(key, texts) },
    ...(key.kind === "text" ? [texts[key.slot]!] : labelContent(key.label)),
  );
  if (key.kind === "text") onLongPress(button, () => void editTextKey(key.slot));
  return button;
}

export function renderKeybar() {
  const texts = textKeys();
  $("#keybar").replaceChildren(...KEYS.map((key) => keyButton(key, texts)));
}

input.onModsChange = renderKeybar;
