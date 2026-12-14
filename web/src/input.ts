// Turns keyboard, IME, and the on-screen key bar into Rex input.
//
// Text goes to the terminal as typed text (the terminal's write method).
// Keys that type nothing, or that carry Ctrl/Alt, go through client.key, so
// the server encodes them for the terminal's current modes.

export type KeySpec = {
  key: string; // Rex physical key name, e.g. key_c, arrow_up
  mods: string; // e.g. "ctrl", "shift+alt"
  text: string;
  unshifted_codepoint: number;
};

export type InputSink = {
  text(s: string): void;
  key(k: KeySpec): void;
  paste(s: string): void;
};

export function codeToKey(code: string): string {
  if (!code) return "unidentified";
  return code.replace(/([a-z])([A-Z0-9])/g, "$1_$2").toLowerCase();
}

const CHAR_KEYS: Record<string, string> = {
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

// The physical key that types a character on a US layout, for chords such
// as Ctrl+C made with the on-screen Ctrl and the soft keyboard.
export function charToKey(ch: string): string | null {
  const c = ch.toLowerCase();
  if (c >= "a" && c <= "z" && c.length === 1) return `key_${c}`;
  if (c >= "0" && c <= "9" && c.length === 1) return `digit_${c}`;
  return CHAR_KEYS[c] ?? null;
}

function modsOf(e: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }, extra: Mods): string {
  const m: string[] = [];
  if (e.shiftKey || extra.shift) m.push("shift");
  if (e.ctrlKey || extra.ctrl) m.push("ctrl");
  if (e.altKey || extra.alt) m.push("alt");
  if (e.metaKey) m.push("super");
  return m.join("+");
}

type Mods = { ctrl: boolean; alt: boolean; shift: boolean };

// Keys that never type text on their own.
const NON_TEXT = new Set([
  "Enter",
  "Backspace",
  "Tab",
  "Escape",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Insert",
  "Delete",
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
  "F7",
  "F8",
  "F9",
  "F10",
  "F11",
  "F12",
]);

const KEY_TO_CODE: Record<string, string> = {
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

export class InputController {
  // One-shot modifiers from the key bar. Tap once for the next key, twice to lock.
  sticky: Mods = { ctrl: false, alt: false, shift: false };
  locked: Mods = { ctrl: false, alt: false, shift: false };
  private composing = false;
  onModsChange: () => void = () => {};
  onComposition: (text: string | null) => void = () => {};

  constructor(
    private ta: HTMLTextAreaElement,
    private sink: InputSink,
  ) {
    ta.addEventListener("keydown", (e) => this.onKeyDown(e));
    ta.addEventListener("beforeinput", (e) => this.onBeforeInput(e as InputEvent));
    ta.addEventListener("input", () => this.onInput());
    ta.addEventListener("compositionstart", () => {
      this.composing = true;
      this.onComposition("");
    });
    ta.addEventListener("compositionupdate", (e) => this.onComposition((e as CompositionEvent).data ?? ""));
    ta.addEventListener("compositionend", (e) => {
      this.composing = false;
      this.onComposition(null);
      const data = (e as CompositionEvent).data ?? "";
      if (data) this.typeText(data);
      this.reset();
    });
    ta.addEventListener("paste", (e) => {
      const text = e.clipboardData?.getData("text/plain");
      if (text) {
        e.preventDefault();
        this.sink.paste(text);
      }
    });
  }

  private reset() {
    // Leave a character in the textarea so that Backspace on an empty field
    // still produces events on Android keyboards.
    this.ta.value = " ";
    this.ta.setSelectionRange(1, 1);
  }

  // Show the soft keyboard. After Android's back button hides the keyboard,
  // the textarea keeps focus and focus() alone does nothing, so blur first.
  focus() {
    if (document.activeElement === this.ta) this.ta.blur();
    this.reset();
    this.ta.focus({ preventScroll: true });
  }

  get mods(): Mods {
    return {
      ctrl: this.sticky.ctrl || this.locked.ctrl,
      alt: this.sticky.alt || this.locked.alt,
      shift: this.sticky.shift || this.locked.shift,
    };
  }

  toggleMod(m: keyof Mods) {
    if (this.locked[m]) {
      this.locked[m] = false;
      this.sticky[m] = false;
    } else if (this.sticky[m]) {
      this.locked[m] = true;
      this.sticky[m] = false;
    } else {
      this.sticky[m] = true;
    }
    this.onModsChange();
  }

  private consumeSticky() {
    if (this.sticky.ctrl || this.sticky.alt || this.sticky.shift) {
      this.sticky = { ctrl: false, alt: false, shift: false };
      this.onModsChange();
    }
  }

  private onKeyDown(e: KeyboardEvent) {
    if (e.isComposing || e.keyCode === 229 || this.composing) return;
    const extra = this.mods;
    // Let the browser handle Cmd/Ctrl+V so the paste event fires.
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "v") return;
    if (e.metaKey && e.key.toLowerCase() === "c") return;
    const chord = e.ctrlKey || e.altKey || e.metaKey || extra.ctrl || extra.alt;
    if (NON_TEXT.has(e.key) || (chord && e.key.length === 1)) {
      e.preventDefault();
      const key = KEY_TO_CODE[e.key] ?? (e.code ? codeToKey(e.code) : (charToKey(e.key) ?? "unidentified"));
      const lower = e.key.length === 1 ? e.key.toLowerCase() : "";
      this.sink.key({
        key,
        mods: modsOf(e, extra),
        text: "",
        unshifted_codepoint: lower ? lower.codePointAt(0)! : 0,
      });
      this.consumeSticky();
      this.reset();
    }
  }

  private onBeforeInput(e: InputEvent) {
    if (this.composing || e.isComposing) return;
    switch (e.inputType) {
      case "insertText":
      case "insertReplacementText":
        if (e.data) {
          e.preventDefault();
          this.typeText(e.data);
        }
        return;
      case "insertLineBreak":
      case "insertParagraph":
        e.preventDefault();
        this.pressKey("enter");
        return;
      case "deleteContentBackward":
        e.preventDefault();
        this.pressKey("backspace");
        return;
      case "deleteContentForward":
        e.preventDefault();
        this.pressKey("delete");
        return;
      case "deleteWordBackward":
        e.preventDefault();
        this.pressKey("key_w", "ctrl", "w");
        return;
    }
  }

  // Some Android keyboards skip beforeinput; catch what they left behind.
  private onInput() {
    if (this.composing) return;
    const v = this.ta.value;
    if (v.length > 1 && v.startsWith(" ")) this.typeText(v.slice(1));
    else if (v.length === 0) this.pressKey("backspace");
    this.reset();
  }

  typeText(s: string) {
    const m = this.mods;
    if ((m.ctrl || m.alt) && [...s].length === 1) {
      const key = charToKey(s);
      if (key) {
        const lower = s.toLowerCase();
        this.sink.key({ key, mods: modsOf({ shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }, m), text: "", unshifted_codepoint: lower.codePointAt(0)! });
        this.consumeSticky();
        return;
      }
    }
    this.sink.text(m.shift ? s.toUpperCase() : s);
    this.consumeSticky();
  }

  // A key from the key bar or a gesture.
  pressKey(key: string, mods = "", ch = "") {
    const m = this.mods;
    const all = new Set(mods ? mods.split("+") : []);
    if (m.shift) all.add("shift");
    if (m.ctrl) all.add("ctrl");
    if (m.alt) all.add("alt");
    const order = ["shift", "ctrl", "alt", "super"];
    this.sink.key({
      key,
      mods: order.filter((o) => all.has(o)).join("+"),
      text: "",
      unshifted_codepoint: ch ? ch.codePointAt(0)! : 0,
    });
    this.consumeSticky();
  }
}
