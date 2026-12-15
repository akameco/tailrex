// JS side of vt/src/rexvt.c: libghostty-vt compiled to wasm.
//
// rv_render's buffer, in u32 words:
//   header (16): cols, rows, cursorFlags, cursorX, cursorY, cursorStyle,
//                bg, fg, cursorColor, poolWords, viewportAtBottom, ...
//   cells (cols*rows*4): text, fg, bg, attrs
//     text  0 = empty, a code point, or TEXT_POOL|index into the pool
//           (pool[index] = n, then n code points)
//     fg/bg HAS_COLOR|rgb when the cell sets its own color, else 0
//     attrs bits 0-7 style flags, 8-10 underline, 16-17 wide, 18 selected
//   pool

export const HEADER_WORDS = 16;
export const CELL_WORDS = 4;
export const TEXT_POOL = 0x80000000;
export const HAS_COLOR = 0x01000000;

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

export const WIDE = { narrow: 0, wide: 1, spacerTail: 2, spacerHead: 3 } as const;

const SUCCESS = 0;

type Exports = {
  memory: WebAssembly.Memory;
  ghostty_wasm_alloc(len: number): number;
  ghostty_wasm_free(ptr: number, len: number): void;
  rv_new(): number;
  rv_free(rv: number): void;
  rv_restore(rv: number, ptr: number, len: number, consumedPtr: number): number;
  rv_init_blank(rv: number, cols: number, rows: number): number;
  rv_write(rv: number, ptr: number, len: number): void;
  rv_resize(rv: number, cols: number, rows: number, cw: number, ch: number): number;
  rv_scroll(rv: number, delta: number): void;
  rv_mode(rv: number, mode: number, ansi: boolean): number;
  rv_render(rv: number): number;
  rv_format_vt(rv: number, lenPtr: number): number;
  rv_scrollback_rows(rv: number): number;
};

let modulePromise: Promise<WebAssembly.Module> | null = null;

export function loadVtModule(source: () => Promise<ArrayBuffer>): Promise<WebAssembly.Module> {
  modulePromise ??= source().then((bytes) => WebAssembly.compile(bytes));
  return modulePromise;
}

export type Frame = {
  cols: number;
  rows: number;
  words: Uint32Array; // a copy, safe to keep
  cursor: { visible: boolean; blinking: boolean; x: number; y: number; style: number; color: number | null };
  bg: number;
  fg: number;
  atBottom: boolean;
};

// One terminal mirror. Each instance has its own wasm instance, so memory
// growth in one never invalidates another's views.
export class VtTerminal {
  private ex: Exports;
  private rv: number;
  restored = false;

  static async create(module: WebAssembly.Module): Promise<VtTerminal> {
    const instance = await WebAssembly.instantiate(module, {
      env: { log: () => {} },
    });
    return new VtTerminal(instance.exports as unknown as Exports);
  }

  private constructor(ex: Exports) {
    this.ex = ex;
    this.rv = ex.rv_new();
    if (!this.rv) throw new Error("rv_new failed");
  }

  private withBytes<T>(data: Uint8Array, fn: (ptr: number) => T): T {
    const len = Math.max(1, data.length);
    const ptr = this.ex.ghostty_wasm_alloc(len);
    if (!ptr) throw new Error("out of memory");
    new Uint8Array(this.ex.memory.buffer, ptr, data.length).set(data);
    try {
      return fn(ptr);
    } finally {
      this.ex.ghostty_wasm_free(ptr, len);
    }
  }

  // Restores from a buffer that starts with a snapshot. Returns the number
  // of snapshot bytes, or null when the snapshot is incomplete or invalid.
  restore(data: Uint8Array): number | null {
    const slot = this.ex.ghostty_wasm_alloc(8);
    try {
      const r = this.withBytes(data, (ptr) => this.ex.rv_restore(this.rv, ptr, data.length, slot));
      if (r !== SUCCESS) return null;
      this.restored = true;
      return new DataView(this.ex.memory.buffer).getUint32(slot, true);
    } finally {
      this.ex.ghostty_wasm_free(slot, 8);
    }
  }

  initBlank(cols: number, rows: number) {
    this.ex.rv_init_blank(this.rv, cols, rows);
    this.restored = true;
  }

  write(data: Uint8Array) {
    if (data.length === 0) return;
    this.withBytes(data, (ptr) => this.ex.rv_write(this.rv, ptr, data.length));
  }

  resize(cols: number, rows: number, cellW = 0, cellH = 0) {
    this.ex.rv_resize(this.rv, cols, rows, cellW, cellH);
  }

  scroll(delta: number) {
    if (delta !== 0) this.ex.rv_scroll(this.rv, delta);
  }

  scrollToBottom() {
    this.ex.rv_scroll(this.rv, 0);
  }

  // How many rows the view can scroll up from the bottom.
  scrollbackRows(): number {
    return this.ex.rv_scrollback_rows(this.rv) >>> 0;
  }

  // The screen and scrollback as VT bytes with wrapped rows joined, for
  // writing into a terminal of another width (see rv_format_vt).
  formatVt(): Uint8Array {
    const slot = this.ex.ghostty_wasm_alloc(8);
    try {
      const ptr = this.ex.rv_format_vt(this.rv, slot);
      const len = new DataView(this.ex.memory.buffer).getUint32(slot, true);
      if (!ptr || !len) return new Uint8Array(0);
      return new Uint8Array(this.ex.memory.buffer, ptr, len).slice();
    } finally {
      this.ex.ghostty_wasm_free(slot, 8);
    }
  }

  // DEC private mode (ansi=false) or ANSI mode value; -1 when unknown.
  mode(mode: number, ansi = false): number {
    return this.ex.rv_mode(this.rv, mode, ansi);
  }

  render(): Frame | null {
    const ptr = this.ex.rv_render(this.rv);
    if (!ptr) return null;
    const mem = new Uint32Array(this.ex.memory.buffer, ptr, HEADER_WORDS);
    const cols = mem[0]!;
    const rows = mem[1]!;
    const total = HEADER_WORDS + cols * rows * CELL_WORDS + mem[9]!;
    const words = new Uint32Array(this.ex.memory.buffer, ptr, total).slice();
    const cc = words[8]!;
    return {
      cols,
      rows,
      words,
      cursor: {
        visible: (words[2]! & 1) !== 0,
        blinking: (words[2]! & 2) !== 0,
        x: words[3]!,
        y: words[4]!,
        style: words[5]!,
        color: cc & HAS_COLOR ? cc & 0xffffff : null,
      },
      bg: words[6]!,
      fg: words[7]!,
      atBottom: words[10]! === 1,
    };
  }

  dispose() {
    this.ex.rv_free(this.rv);
  }
}

export function cellText(words: Uint32Array, text: number): string {
  if (text === 0) return "";
  if ((text & TEXT_POOL) === 0) return String.fromCodePoint(text);
  const at = text & ~TEXT_POOL;
  const n = words[at]!;
  let s = "";
  for (let i = 0; i < n; i++) s += String.fromCodePoint(words[at + 1 + i]!);
  return s;
}

export const SOFT_WRAP = 1 << 19;

// A selection in viewport cells, from (startCol, startRow) to (endCol, endRow)
// inclusive, in reading order.
export type Selection = { startCol: number; startRow: number; endCol: number; endRow: number };

export type Point = { col: number; row: number };

export function orderSelection(a: Point, b: Point): Selection {
  const aFirst = a.row < b.row || (a.row === b.row && a.col <= b.col);
  const [s, e] = aFirst ? [a, b] : [b, a];
  return { startCol: s.col, startRow: s.row, endCol: e.col, endRow: e.row };
}

export function isSelected(sel: Selection, col: number, row: number): boolean {
  if (row < sel.startRow || row > sel.endRow) return false;
  if (row === sel.startRow && col < sel.startCol) return false;
  if (row === sel.endRow && col > sel.endCol) return false;
  return true;
}

function cellAt(f: Frame, col: number, row: number) {
  const base = HEADER_WORDS + (row * f.cols + col) * CELL_WORDS;
  return { text: f.words[base]!, attrs: f.words[base + 3]! };
}

// The selected text. Rows that soft-wrap join without a newline, and
// trailing blanks on each line are dropped.
export function selectionText(f: Frame, sel: Selection): string {
  let out = "";
  const lastRow = Math.min(sel.endRow, f.rows - 1);
  for (let y = Math.max(0, sel.startRow); y <= lastRow; y++) {
    const from = y === sel.startRow ? sel.startCol : 0;
    const to = y === sel.endRow ? Math.min(sel.endCol, f.cols - 1) : f.cols - 1;
    let line = "";
    for (let x = from; x <= to; x++) {
      const { text, attrs } = cellAt(f, x, y);
      const wide = (attrs >> 16) & 3;
      if (wide === WIDE.spacerTail || wide === WIDE.spacerHead) continue;
      line += cellText(f.words, text) || " ";
    }
    const wraps = (cellAt(f, f.cols - 1, y).attrs & SOFT_WRAP) !== 0 && to === f.cols - 1;
    if (wraps && y < lastRow) out += line;
    else out += line.trimEnd() + (y < lastRow ? "\n" : "");
  }
  return out;
}

// The word (run of non-blank, non-separator cells) around a cell, for
// selecting with a long press. Follows soft wraps, so a wrapped URL is one word.
export function wordAt(f: Frame, col: number, row: number): Selection {
  const sep = (x: number, y: number) => {
    const t = cellText(f.words, cellAt(f, x, y).text);
    return t === "" || t === " " || /^[\s()[\]{}<>"'`|│]$/.test(t);
  };
  const wraps = (y: number) => y >= 0 && y < f.rows && (cellAt(f, f.cols - 1, y).attrs & SOFT_WRAP) !== 0;
  if (col >= f.cols || row >= f.rows || sep(col, row)) return { startCol: col, startRow: row, endCol: col, endRow: row };
  let sc = col;
  let sr = row;
  for (;;) {
    if (sc > 0 && !sep(sc - 1, sr)) sc--;
    else if (sc === 0 && wraps(sr - 1) && !sep(f.cols - 1, sr - 1)) {
      sr--;
      sc = f.cols - 1;
    } else break;
  }
  let ec = col;
  let er = row;
  for (;;) {
    if (ec < f.cols - 1 && !sep(ec + 1, er)) ec++;
    else if (ec === f.cols - 1 && wraps(er) && er + 1 < f.rows && !sep(0, er + 1)) {
      er++;
      ec = 0;
    } else break;
  }
  return { startCol: sc, startRow: sr, endCol: ec, endRow: er };
}

// The screen as plain text, one line per row. Used by tests.
export function frameToText(f: Frame): string {
  const lines: string[] = [];
  for (let y = 0; y < f.rows; y++) {
    let line = "";
    for (let x = 0; x < f.cols; x++) {
      const base = HEADER_WORDS + (y * f.cols + x) * CELL_WORDS;
      const wide = (f.words[base + 3]! >> 16) & 3;
      if (wide === WIDE.spacerTail || wide === WIDE.spacerHead) continue;
      line += cellText(f.words, f.words[base]!) || " ";
    }
    lines.push(line.trimEnd());
  }
  return lines.join("\n");
}
