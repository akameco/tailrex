export const HEADER_WORDS = 16;
export const CELL_WORDS = 4;

export const Header = { cols: 0, rows: 1, cursorFlags: 2, cursorX: 3, cursorY: 4, cursorStyle: 5, background: 6, foreground: 7, cursorColor: 8, poolWords: 9, atBottom: 10 } as const;
export const CellWord = { text: 0, foreground: 1, background: 2, attrs: 3 } as const;
const CursorFlag = { visible: 1, blinking: 2 } as const;

export const TEXT_POOL = 0x80000000;
export const HAS_COLOR = 0x01000000;
const RGB_MASK = 0xffffff;

export const ATTR = {
  bold: 1 << 0,
  italic: 1 << 1,
  faint: 1 << 2,
  blink: 1 << 3,
  inverse: 1 << 4,
  invisible: 1 << 5,
  strike: 1 << 6,
  overline: 1 << 7,
} as const;
export const SELECTED = 1 << 18;
export const SOFT_WRAP = 1 << 19;

export const WIDE = { narrow: 0, wide: 1, spacerTail: 2, spacerHead: 3 } as const;
export const widthOf = (attrs: number) => (attrs >> 16) & 3;
export const underlineOf = (attrs: number) => (attrs >> 8) & 7;
export const isSpacer = (attrs: number) => widthOf(attrs) === WIDE.spacerTail || widthOf(attrs) === WIDE.spacerHead;
export const colorOf = (word: number) => (word & HAS_COLOR ? word & RGB_MASK : null);

const SUCCESS = 0;
const U32_SLOT_BYTES = 8;

type Exports = {
  memory: WebAssembly.Memory;
  ghostty_wasm_alloc(length: number): number;
  ghostty_wasm_free(pointer: number, length: number): void;
  rv_new(): number;
  rv_free(rv: number): void;
  rv_restore(rv: number, pointer: number, length: number, consumedPointer: number): number;
  rv_init_blank(rv: number, cols: number, rows: number): number;
  rv_write(rv: number, pointer: number, length: number): void;
  rv_resize(rv: number, cols: number, rows: number, cellWidth: number, cellHeight: number): number;
  rv_scroll(rv: number, delta: number): void;
  rv_mode(rv: number, mode: number, ansi: boolean): number;
  rv_render(rv: number): number;
  rv_format_vt(rv: number, lengthPointer: number): number;
  rv_scrollback_rows(rv: number): number;
};

let compiled: Promise<WebAssembly.Module> | null = null;

export const loadVtModule = (source: () => Promise<ArrayBuffer>) => (compiled ??= source().then((bytes) => WebAssembly.compile(bytes)));

export type Cursor = { visible: boolean; blinking: boolean; x: number; y: number; style: number; color: number | null };

export type Frame = { cols: number; rows: number; words: Uint32Array; cursor: Cursor; bg: number; fg: number; atBottom: boolean };

export const DecMode = {
  mouseClicks: 1000,
  mouseDrags: 1002,
  mouseMotion: 1003,
  sgrMouse: 1006,
  alternateScreen: 1049,
  alternateScreenLegacy: 1047,
  alternateScreenOriginal: 47,
} as const;

export class VtTerminal {
  restored = false;
  readonly #exports: Exports;
  readonly #rv: number;

  static async create(module: WebAssembly.Module): Promise<VtTerminal> {
    const instance = await WebAssembly.instantiate(module, { env: { log: () => {} } });
    return new VtTerminal(instance.exports as unknown as Exports);
  }

  private constructor(exports: Exports) {
    this.#exports = exports;
    this.#rv = exports.rv_new();
    if (!this.#rv) throw new Error("rv_new failed");
  }

  #withAllocation<T>(bytes: number, use: (pointer: number) => T): T {
    const pointer = this.#exports.ghostty_wasm_alloc(bytes);
    if (!pointer) throw new Error("out of memory");
    try {
      return use(pointer);
    } finally {
      this.#exports.ghostty_wasm_free(pointer, bytes);
    }
  }

  #withBytes<T>(data: Uint8Array, use: (pointer: number) => T): T {
    return this.#withAllocation(Math.max(1, data.length), (pointer) => {
      new Uint8Array(this.#exports.memory.buffer, pointer, data.length).set(data);
      return use(pointer);
    });
  }

  #readU32(pointer: number) {
    return new DataView(this.#exports.memory.buffer).getUint32(pointer, true);
  }

  restore(data: Uint8Array): number | null {
    return this.#withAllocation(U32_SLOT_BYTES, (consumed) => {
      const result = this.#withBytes(data, (pointer) => this.#exports.rv_restore(this.#rv, pointer, data.length, consumed));
      if (result !== SUCCESS) return null;
      this.restored = true;
      return this.#readU32(consumed);
    });
  }

  initBlank(cols: number, rows: number) {
    this.#exports.rv_init_blank(this.#rv, cols, rows);
    this.restored = true;
  }

  write(data: Uint8Array) {
    if (data.length) this.#withBytes(data, (pointer) => this.#exports.rv_write(this.#rv, pointer, data.length));
  }

  resize(cols: number, rows: number, cellWidth = 0, cellHeight = 0) {
    this.#exports.rv_resize(this.#rv, cols, rows, cellWidth, cellHeight);
  }

  scroll(delta: number) {
    if (delta) this.#exports.rv_scroll(this.#rv, delta);
  }

  scrollToBottom() {
    this.#exports.rv_scroll(this.#rv, 0);
  }

  scrollbackRows(): number {
    return this.#exports.rv_scrollback_rows(this.#rv) >>> 0;
  }

  formatVt(): Uint8Array {
    return this.#withAllocation(U32_SLOT_BYTES, (lengthSlot) => {
      const pointer = this.#exports.rv_format_vt(this.#rv, lengthSlot);
      const length = this.#readU32(lengthSlot);
      return pointer && length ? new Uint8Array(this.#exports.memory.buffer, pointer, length).slice() : new Uint8Array(0);
    });
  }

  isModeOn(mode: number, ansi = false): boolean {
    return this.#exports.rv_mode(this.#rv, mode, ansi) === 1;
  }

  render(): Frame | null {
    const pointer = this.#exports.rv_render(this.#rv);
    if (!pointer) return null;
    const header = new Uint32Array(this.#exports.memory.buffer, pointer, HEADER_WORDS);
    const cols = header[Header.cols]!;
    const rows = header[Header.rows]!;
    const totalWords = HEADER_WORDS + cols * rows * CELL_WORDS + header[Header.poolWords]!;
    const words = new Uint32Array(this.#exports.memory.buffer, pointer, totalWords).slice();
    const cursorFlags = words[Header.cursorFlags]!;
    return {
      cols,
      rows,
      words,
      cursor: {
        visible: (cursorFlags & CursorFlag.visible) !== 0,
        blinking: (cursorFlags & CursorFlag.blinking) !== 0,
        x: words[Header.cursorX]!,
        y: words[Header.cursorY]!,
        style: words[Header.cursorStyle]!,
        color: colorOf(words[Header.cursorColor]!),
      },
      bg: words[Header.background]!,
      fg: words[Header.foreground]!,
      atBottom: words[Header.atBottom] === 1,
    };
  }

  dispose() {
    this.#exports.rv_free(this.#rv);
  }
}

export const cellBase = (f: Frame, col: number, row: number) => HEADER_WORDS + (row * f.cols + col) * CELL_WORDS;

export function cellText(words: Uint32Array, text: number): string {
  if (text === 0) return "";
  if (!(text & TEXT_POOL)) return String.fromCodePoint(text);
  const start = text & ~TEXT_POOL;
  return String.fromCodePoint(...words.subarray(start + 1, start + 1 + words[start]!));
}

const cell = (f: Frame, col: number, row: number) => {
  const base = cellBase(f, col, row);
  return { text: f.words[base + CellWord.text]!, attrs: f.words[base + CellWord.attrs]! };
};

const rowSoftWraps = (f: Frame, row: number) => row >= 0 && row < f.rows && (cell(f, f.cols - 1, row).attrs & SOFT_WRAP) !== 0;

export type Selection = { startCol: number; startRow: number; endCol: number; endRow: number };
export type Point = { col: number; row: number };

export function orderSelection(a: Point, b: Point): Selection {
  const aFirst = a.row < b.row || (a.row === b.row && a.col <= b.col);
  const [start, end] = aFirst ? [a, b] : [b, a];
  return { startCol: start.col, startRow: start.row, endCol: end.col, endRow: end.row };
}

export const isSelected = (sel: Selection, col: number, row: number) =>
  row >= sel.startRow && row <= sel.endRow && !(row === sel.startRow && col < sel.startCol) && !(row === sel.endRow && col > sel.endCol);

function rowText(f: Frame, row: number, fromCol = 0, toCol = f.cols - 1) {
  let line = "";
  for (let col = fromCol; col <= toCol; col++) {
    const { text, attrs } = cell(f, col, row);
    if (!isSpacer(attrs)) line += cellText(f.words, text) || " ";
  }
  return line;
}

export function selectionText(f: Frame, sel: Selection): string {
  let out = "";
  const lastRow = Math.min(sel.endRow, f.rows - 1);
  for (let row = Math.max(0, sel.startRow); row <= lastRow; row++) {
    const fromCol = row === sel.startRow ? sel.startCol : 0;
    const toCol = row === sel.endRow ? Math.min(sel.endCol, f.cols - 1) : f.cols - 1;
    const line = rowText(f, row, fromCol, toCol);
    const continuesOnNextRow = row < lastRow && toCol === f.cols - 1 && rowSoftWraps(f, row);
    out += continuesOnNextRow ? line : line.trimEnd() + (row < lastRow ? "\n" : "");
  }
  return out;
}

const WORD_SEPARATOR = /^[\s()[\]{}<>"'`|│]$/;

export function wordAt(f: Frame, col: number, row: number): Selection {
  const isSeparator = (c: number, r: number) => {
    const text = cellText(f.words, cell(f, c, r).text);
    return text === "" || WORD_SEPARATOR.test(text);
  };
  if (col >= f.cols || row >= f.rows || isSeparator(col, row)) return { startCol: col, startRow: row, endCol: col, endRow: row };

  let start = { col, row };
  for (;;) {
    if (start.col > 0 && !isSeparator(start.col - 1, start.row)) start = { col: start.col - 1, row: start.row };
    else if (start.col === 0 && rowSoftWraps(f, start.row - 1) && !isSeparator(f.cols - 1, start.row - 1)) start = { col: f.cols - 1, row: start.row - 1 };
    else break;
  }
  let end = { col, row };
  for (;;) {
    if (end.col < f.cols - 1 && !isSeparator(end.col + 1, end.row)) end = { col: end.col + 1, row: end.row };
    else if (end.col === f.cols - 1 && rowSoftWraps(f, end.row) && end.row + 1 < f.rows && !isSeparator(0, end.row + 1)) end = { col: 0, row: end.row + 1 };
    else break;
  }
  return orderSelection(start, end);
}

export const frameToText = (f: Frame) => Array.from({ length: f.rows }, (_, row) => rowText(f, row).trimEnd()).join("\n");
