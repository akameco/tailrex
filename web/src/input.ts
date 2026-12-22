import { extractCompositionFromInput } from "./core/composition";

export type KeySpec = {
  key: string;
  mods: string;
  text: string;
  unshifted_codepoint: number;
};

export type InputSink = {
  text(text: string): void;
  key(key: KeySpec): void;
  paste(text: string): void;
};

export type Mods = { ctrl: boolean; alt: boolean; shift: boolean };
type ModifierState = Pick<
  KeyboardEvent,
  "shiftKey" | "ctrlKey" | "altKey" | "metaKey"
>;

const NO_MODS: Mods = { ctrl: false, alt: false, shift: false };
const MOD_ORDER = ["shift", "ctrl", "alt", "super"] as const;
const IME_PROCESS_KEY_CODE = 229;
const SENTINEL = " ";

export const codeToKey = (code: string) =>
  code
    ? code.replace(/([a-z])([A-Z0-9])/g, "$1_$2").toLowerCase()
    : "unidentified";

const PUNCTUATION_KEYS: Record<string, string> = {
  "`": "backquote",
  "\\": "backslash",
  "[": "bracket_left",
  "]": "bracket_right",
  ",": "comma",
  "=": "equal",
  "-": "minus",
  ".": "period",
  "'": "quote",
  ";": "semicolon",
  "/": "slash",
  " ": "space",
};

export function charToKey(char: string): string | null {
  const lower = char.toLowerCase();
  if (/^[a-z]$/.test(lower)) return `key_${lower}`;
  if (/^[0-9]$/.test(lower)) return `digit_${lower}`;
  return PUNCTUATION_KEYS[lower] ?? null;
}

const NAMED_KEYS: Record<string, string> = {
  Enter: "enter",
  Backspace: "backspace",
  Tab: "tab",
  Escape: "escape",
  ArrowUp: "arrow_up",
  ArrowDown: "arrow_down",
  ArrowLeft: "arrow_left",
  ArrowRight: "arrow_right",
  Home: "home",
  End: "end",
  PageUp: "page_up",
  PageDown: "page_down",
  Insert: "insert",
  Delete: "delete",
};
const FUNCTION_KEY = /^F([1-9]|1[0-2])$/;
const typesNothing = (key: string) =>
  key in NAMED_KEYS || FUNCTION_KEY.test(key);

function modsText(held: ModifierState, sticky: Mods) {
  const on = {
    shift: held.shiftKey || sticky.shift,
    ctrl: held.ctrlKey || sticky.ctrl,
    alt: held.altKey || sticky.alt,
    super: held.metaKey,
  };
  return MOD_ORDER.filter((mod) => on[mod]).join("+");
}

const isBrowserPaste = (e: KeyboardEvent) =>
  (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "v";
const isBrowserCopy = (e: KeyboardEvent) =>
  e.metaKey && e.key.toLowerCase() === "c";

const KEY_FOR_INPUT_TYPE: Record<
  string,
  [key: string, mods?: string, char?: string]
> = {
  insertLineBreak: ["enter"],
  insertParagraph: ["enter"],
  deleteContentBackward: ["backspace"],
  deleteContentForward: ["delete"],
  deleteWordBackward: ["key_w", "ctrl", "w"],
};

export class InputController {
  sticky: Mods = { ...NO_MODS };
  locked: Mods = { ...NO_MODS };
  onModsChange: () => void = () => {};
  onComposition: (text: string | null) => void = () => {};
  #composing = false;
  #compositionText = "";
  #lastEmittedComposition: string | null = null;
  #committedByUs = false;
  #ac = new AbortController();

  constructor(
    private readonly field: HTMLTextAreaElement,
    private readonly sink: InputSink,
  ) {
    const { signal } = this.#ac;
    field.addEventListener("keydown", (e) => this.#onKeyDown(e), { signal });
    field.addEventListener("beforeinput", (e) => this.#onBeforeInput(e), {
      signal,
    });
    field.addEventListener("input", (e) => this.#onInput(e), {
      signal,
    });
    field.addEventListener(
      "compositionstart",
      (e) => {
        this.#composing = true;
        this.#committedByUs = false;
        this.#emitComposition(e.data ?? "");
      },
      { signal },
    );
    field.addEventListener(
      "compositionupdate",
      (e) => {
        this.#composing = true;
        this.#emitComposition(e.data ?? "");
      },
      { signal },
    );
    field.addEventListener(
      "compositionend",
      (e) => {
        this.#composing = false;
        this.#emitComposition(null);
        if (e.data && !this.#committedByUs) this.typeText(e.data);
        this.#committedByUs = false;
        this.#keepSentinel();
      },
      { signal },
    );
    field.addEventListener(
      "blur",
      () => {
        if (!this.#composing) return;
        this.#composing = false;
        this.#committedByUs = false;
        this.#emitComposition(null);
      },
      { signal },
    );
    field.addEventListener(
      "paste",
      (e) => {
        const text = e.clipboardData?.getData("text/plain");
        if (!text) return;
        e.preventDefault();
        this.sink.paste(text);
      },
      { signal },
    );
  }

  [Symbol.dispose]() {
    this.dispose();
  }

  dispose() {
    this.#ac.abort();
  }

  #emitComposition(text: string | null) {
    this.#compositionText = text ?? "";
    if (this.#lastEmittedComposition === text) return;
    this.#lastEmittedComposition = text;
    this.onComposition(text);
  }

  #keepSentinel() {
    this.field.value = SENTINEL;
    this.field.setSelectionRange(1, 1);
  }

  commitComposition(keepKeyboard = true) {
    if (!this.#composing) return;
    const text = this.#compositionText;
    this.#composing = false;
    this.#committedByUs = true;
    this.#emitComposition(null);
    if (text) this.typeText(text);
    this.#keepSentinel();
    if (keepKeyboard) this.focus();
    else this.field.blur();
  }

  focus() {
    if (document.activeElement === this.field) this.field.blur();
    this.#keepSentinel();
    this.field.focus({ preventScroll: true });
  }

  get mods(): Mods {
    return {
      ctrl: this.sticky.ctrl || this.locked.ctrl,
      alt: this.sticky.alt || this.locked.alt,
      shift: this.sticky.shift || this.locked.shift,
    };
  }

  toggleMod(mod: keyof Mods) {
    if (this.locked[mod]) [this.locked[mod], this.sticky[mod]] = [false, false];
    else if (this.sticky[mod])
      [this.locked[mod], this.sticky[mod]] = [true, false];
    else this.sticky[mod] = true;
    this.onModsChange();
  }

  #releaseSticky() {
    if (!Object.values(this.sticky).some(Boolean)) return;
    this.sticky = { ...NO_MODS };
    this.onModsChange();
  }

  #onKeyDown(e: KeyboardEvent) {
    if (e.isComposing || e.keyCode === IME_PROCESS_KEY_CODE || this.#composing)
      return;
    if (isBrowserPaste(e) || isBrowserCopy(e)) return;
    const sticky = this.mods;
    const isChord =
      e.ctrlKey || e.altKey || e.metaKey || sticky.ctrl || sticky.alt;
    const isSingleChar = e.key.length === 1;
    if (!typesNothing(e.key) && !(isChord && isSingleChar)) return;

    e.preventDefault();
    this.sink.key({
      key:
        NAMED_KEYS[e.key] ??
        (e.code ? codeToKey(e.code) : (charToKey(e.key) ?? "unidentified")),
      mods: modsText(e, sticky),
      text: "",
      unshifted_codepoint: isSingleChar
        ? e.key.toLowerCase().codePointAt(0)!
        : 0,
    });
    this.#releaseSticky();
    this.#keepSentinel();
  }

  #onBeforeInput(e: InputEvent) {
    if (this.#composing || e.isComposing) return;
    if (
      e.inputType === "insertText" ||
      e.inputType === "insertReplacementText"
    ) {
      if (!e.data) return;
      e.preventDefault();
      return this.typeText(e.data);
    }
    const key = KEY_FOR_INPUT_TYPE[e.inputType];
    if (!key) return;
    e.preventDefault();
    this.pressKey(...key);
  }

  #onInput(e: Event) {
    if (this.#composing) {
      const inputEvent = e as InputEvent;
      const text = extractCompositionFromInput({
        inputType: inputEvent.inputType ?? "",
        data: inputEvent.data,
        fieldValue: this.field.value,
        sentinel: SENTINEL,
      });
      this.#emitComposition(text);
      return;
    }
    const value = this.field.value;
    if (value.length > 1 && value.startsWith(SENTINEL))
      this.typeText(value.slice(1));
    else if (!value) this.pressKey("backspace");
    this.#keepSentinel();
  }

  typeText(text: string) {
    const sticky = this.mods;
    const chordKey =
      (sticky.ctrl || sticky.alt) && [...text].length === 1
        ? charToKey(text)
        : null;
    if (chordKey) {
      const released: ModifierState = {
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
      };
      this.sink.key({
        key: chordKey,
        mods: modsText(released, sticky),
        text: "",
        unshifted_codepoint: text.toLowerCase().codePointAt(0)!,
      });
    } else {
      this.sink.text(sticky.shift ? text.toUpperCase() : text);
    }
    this.#releaseSticky();
  }

  pressKey(key: string, mods = "", char = "") {
    const sticky = this.mods;
    const all = new Set(mods ? mods.split("+") : []);
    for (const mod of ["shift", "ctrl", "alt"] as const)
      if (sticky[mod]) all.add(mod);
    this.sink.key({
      key,
      mods: MOD_ORDER.filter((mod) => all.has(mod)).join("+"),
      text: "",
      unshifted_codepoint: char ? char.codePointAt(0)! : 0,
    });
    this.#releaseSticky();
  }
}
