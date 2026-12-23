import {
  parseHexColor,
  parsePaletteEntry,
  type TerminalTheme,
} from "./core/theme";
import {
  canJoinWrappedTokenBoundary,
  findLinks,
  findUrls,
  linkFromUri,
  type ExtractedLink,
} from "./core/url";

export const HEADER_WORDS = 16;
export const CELL_WORDS = 4;

export const Header = {
  cols: 0,
  rows: 1,
  cursorFlags: 2,
  cursorX: 3,
  cursorY: 4,
  cursorStyle: 5,
  background: 6,
  foreground: 7,
  cursorColor: 8,
  poolWords: 9,
  atBottom: 10,
  linkTable: 11,
  linkCount: 12,
} as const;
export const CellWord = {
  text: 0,
  foreground: 1,
  background: 2,
  attrs: 3,
} as const;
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
const LINK_SHIFT = 20;
const linkIndexOf = (attrs: number) => attrs >>> LINK_SHIFT;

export const WIDE = {
  narrow: 0,
  wide: 1,
  spacerTail: 2,
  spacerHead: 3,
} as const;
export const widthOf = (attrs: number) => (attrs >> 16) & 3;
export const underlineOf = (attrs: number) => (attrs >> 8) & 7;
export const isSpacer = (attrs: number) =>
  widthOf(attrs) === WIDE.spacerTail || widthOf(attrs) === WIDE.spacerHead;
export const colorOf = (word: number) =>
  word & HAS_COLOR ? word & RGB_MASK : null;

const SUCCESS = 0;
const U32_SLOT_BYTES = 8;
const SCRATCH_BYTES = 64 * 1024;
const utf8Decoder = new TextDecoder();

type Exports = {
  memory: WebAssembly.Memory;
  ghostty_wasm_alloc(length: number): number;
  ghostty_wasm_free(pointer: number, length: number): void;
  rv_new(): number;
  rv_free(rv: number): void;
  rv_restore(
    rv: number,
    pointer: number,
    length: number,
    consumedPointer: number,
  ): number;
  rv_init_blank(rv: number, cols: number, rows: number): number;
  rv_write(rv: number, pointer: number, length: number): void;
  rv_resize(
    rv: number,
    cols: number,
    rows: number,
    cellWidth: number,
    cellHeight: number,
  ): number;
  rv_scroll(rv: number, delta: number): void;
  rv_mode(rv: number, mode: number, ansi: boolean): number;
  rv_render(rv: number): number;
  rv_render_with_tail?(rv: number, maxTailRows: number): number;
  rv_format_vt(rv: number, lengthPointer: number): number;
  rv_scrollback_rows(rv: number): number;
  rv_has_clipboard?(rv: number): number;
  rv_take_clipboard?(rv: number, lengthPointer: number): number;
  rv_set_theme?(
    rv: number,
    fg: number,
    bg: number,
    cursor: number,
    palette: number,
    paletteLen: number,
  ): number;
  rv_has_default_colors?(rv: number): number;
  rv_colors?(rv: number, outPointer: number): number;
};

let compiled: Promise<WebAssembly.Module> | null = null;

export const loadVtModule = (source: () => Promise<Response | ArrayBuffer>) =>
  (compiled ??= source()
    .then(async (resOrBuf) => {
      if (resOrBuf instanceof Response) {
        if (typeof WebAssembly.compileStreaming === "function") {
          try {
            return await WebAssembly.compileStreaming(
              Promise.resolve(resOrBuf.clone()),
            );
          } catch {
            // Fall back to ArrayBuffer compilation when streaming isn't accepted.
          }
        }
        return WebAssembly.compile(await resOrBuf.arrayBuffer());
      }
      return WebAssembly.compile(resOrBuf);
    })
    .catch((error) => {
      compiled = null;
      throw error;
    }));

export type Cursor = {
  visible: boolean;
  blinking: boolean;
  x: number;
  y: number;
  style: number;
  color: number | null;
};

export type Frame = {
  cols: number;
  rows: number;
  words: Uint32Array;
  cursor: Cursor;
  bg: number;
  fg: number;
  atBottom: boolean;
};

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
  writeGeneration = 0;
  readonly #exports: Exports;
  readonly #rv: number;
  readonly #slotPtr: number;
  readonly #scratchPtr: number;
  #memBuf: ArrayBuffer | null = null;
  #u8!: Uint8Array;
  #u32!: Uint32Array;
  #dv!: DataView;
  #frameBuffers: [Uint32Array, Uint32Array] = [
    new Uint32Array(0),
    new Uint32Array(0),
  ];
  #frameBufIndex = 0;
  #disposed = false;

  static async create(module: WebAssembly.Module): Promise<VtTerminal> {
    const instance = await WebAssembly.instantiate(module, {
      env: { log: () => {} },
    });
    return new VtTerminal(instance.exports as unknown as Exports);
  }

  private constructor(exports: Exports) {
    this.#exports = exports;
    this.#rv = exports.rv_new();
    this.#slotPtr = exports.ghostty_wasm_alloc(U32_SLOT_BYTES);
    this.#scratchPtr = exports.ghostty_wasm_alloc(SCRATCH_BYTES);
    if (!this.#rv || !this.#slotPtr || !this.#scratchPtr) {
      if (this.#slotPtr)
        exports.ghostty_wasm_free(this.#slotPtr, U32_SLOT_BYTES);
      if (this.#scratchPtr)
        exports.ghostty_wasm_free(this.#scratchPtr, SCRATCH_BYTES);
      if (this.#rv) exports.rv_free(this.#rv);
      throw new Error("rv_new failed");
    }
    this.#syncMemory();
  }

  #syncMemory() {
    const buf = this.#exports.memory.buffer;
    if (this.#memBuf === buf) return;
    this.#memBuf = buf;
    this.#u8 = new Uint8Array(buf);
    this.#u32 = new Uint32Array(buf);
    this.#dv = new DataView(buf);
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
    if (data.length <= SCRATCH_BYTES) {
      this.#syncMemory();
      this.#u8.set(data, this.#scratchPtr);
      return use(this.#scratchPtr);
    }
    return this.#withAllocation(data.length, (pointer) => {
      this.#syncMemory();
      this.#u8.set(data, pointer);
      return use(pointer);
    });
  }

  #readU32(pointer: number) {
    this.#syncMemory();
    return this.#dv.getUint32(pointer, true);
  }

  restore(data: Uint8Array): number | null {
    if (this.#disposed) return null;
    const result = this.#withBytes(data, (pointer) =>
      this.#exports.rv_restore(this.#rv, pointer, data.length, this.#slotPtr),
    );
    if (result !== SUCCESS) return null;
    this.restored = true;
    this.writeGeneration++;
    return this.#readU32(this.#slotPtr);
  }

  initBlank(cols: number, rows: number) {
    if (this.#disposed) return;
    this.#exports.rv_init_blank(this.#rv, cols, rows);
    this.restored = true;
    this.writeGeneration++;
  }

  write(data: Uint8Array) {
    if (this.#disposed || !data.length) return;
    this.#withBytes(data, (pointer) =>
      this.#exports.rv_write(this.#rv, pointer, data.length),
    );
    this.writeGeneration++;
  }

  takeClipboard(): string | null {
    const take = this.#exports.rv_take_clipboard;
    if (this.#disposed || !take) return null;
    if (this.#exports.rv_has_clipboard?.(this.#rv) === 0) return null;
    const pointer = take(this.#rv, this.#slotPtr);
    if (!pointer) return null;
    const len = this.#readU32(this.#slotPtr);
    return utf8Decoder.decode(this.#u8.subarray(pointer, pointer + len));
  }

  resize(cols: number, rows: number, cellWidth = 0, cellHeight = 0) {
    if (this.#disposed) return;
    this.#exports.rv_resize(this.#rv, cols, rows, cellWidth, cellHeight);
    this.writeGeneration++;
  }

  scroll(delta: number) {
    if (this.#disposed) return;
    if (delta) this.#exports.rv_scroll(this.#rv, delta);
  }

  scrollToBottom() {
    if (this.#disposed) return;
    this.#exports.rv_scroll(this.#rv, 0);
  }

  scrollbackRows(): number {
    if (this.#disposed) return 0;
    return this.#exports.rv_scrollback_rows(this.#rv) >>> 0;
  }

  formatVt(): Uint8Array {
    if (this.#disposed) return new Uint8Array(0);
    const pointer = this.#exports.rv_format_vt(this.#rv, this.#slotPtr);
    const length = this.#readU32(this.#slotPtr);
    return pointer && length
      ? this.#u8.slice(pointer, pointer + length)
      : new Uint8Array(0);
  }

  isModeOn(mode: number, ansi = false): boolean {
    if (this.#disposed) return false;
    return this.#exports.rv_mode(this.#rv, mode, ansi) === 1;
  }

  hasDefaultColors(): boolean {
    return (
      !this.#disposed && this.#exports.rv_has_default_colors?.(this.#rv) === 1
    );
  }

  getColors(): { bg: number; fg: number } | null {
    const read = this.#exports.rv_colors;
    if (this.#disposed || !read) return null;
    if (read(this.#rv, this.#slotPtr) !== 1) return null;
    this.#syncMemory();
    return {
      bg: this.#dv.getUint32(this.#slotPtr, true),
      fg: this.#dv.getUint32(this.#slotPtr + 4, true),
    };
  }

  setTheme(theme: TerminalTheme) {
    const set = this.#exports.rv_set_theme;
    if (this.#disposed || !set) return;
    const encodeColor = (hex?: string) => {
      if (!hex) return 0;
      const rgb = parseHexColor(hex);
      return rgb === null ? 0 : HAS_COLOR | rgb;
    };
    const fg = encodeColor(theme.foreground);
    const bg = encodeColor(theme.background);
    const cursor = encodeColor(theme.cursor);
    const entries = (theme.palette ?? [])
      .map((entry) => parsePaletteEntry(entry))
      .filter(
        (entry): entry is { index: number; rgb: number } => entry !== null,
      );
    if (entries.length === 0) {
      set(this.#rv, fg, bg, cursor, 0, 0);
      this.writeGeneration++;
      return;
    }
    const words = new Uint32Array(entries.length * 2);
    for (let i = 0; i < entries.length; i++) {
      words[i * 2] = entries[i]!.index;
      words[i * 2 + 1] = entries[i]!.rgb;
    }
    this.#withAllocation(words.byteLength, (pointer) => {
      this.#syncMemory();
      this.#u32.set(words, pointer >>> 2);
      set(this.#rv, fg, bg, cursor, pointer, entries.length);
    });
    this.writeGeneration++;
  }

  render(maxTailRows = 0): Frame | null {
    if (this.#disposed) return null;
    const pointer =
      maxTailRows > 0 && this.#exports.rv_render_with_tail
        ? this.#exports.rv_render_with_tail(this.#rv, maxTailRows)
        : this.#exports.rv_render(this.#rv);
    if (!pointer) return null;
    this.#syncMemory();
    const wordOffset = pointer >>> 2;
    const cols = this.#u32[wordOffset + Header.cols]!;
    const rows = this.#u32[wordOffset + Header.rows]!;
    const totalWords =
      HEADER_WORDS +
      cols * rows * CELL_WORDS +
      this.#u32[wordOffset + Header.poolWords]!;
    let buffer = this.#frameBuffers[this.#frameBufIndex]!;
    if (buffer.length < totalWords) {
      buffer = new Uint32Array(totalWords);
      this.#frameBuffers[this.#frameBufIndex] = buffer;
    }
    buffer.set(this.#u32.subarray(wordOffset, wordOffset + totalWords));
    this.#frameBufIndex ^= 1;
    const words = buffer.subarray(0, totalWords);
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

  [Symbol.dispose]() {
    this.dispose();
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#exports.ghostty_wasm_free(this.#slotPtr, U32_SLOT_BYTES);
    this.#exports.ghostty_wasm_free(this.#scratchPtr, SCRATCH_BYTES);
    this.#exports.rv_free(this.#rv);
  }
}

export const cellBase = (f: Frame, col: number, row: number) =>
  HEADER_WORDS + (row * f.cols + col) * CELL_WORDS;

export function cellText(words: Uint32Array, text: number): string {
  if (text === 0) return "";
  if (!(text & TEXT_POOL)) return String.fromCodePoint(text);
  const start = text & ~TEXT_POOL;
  return String.fromCodePoint(
    ...words.subarray(start + 1, start + 1 + words[start]!),
  );
}

const cell = (f: Frame, col: number, row: number) => {
  const base = cellBase(f, col, row);
  return {
    text: f.words[base + CellWord.text]!,
    attrs: f.words[base + CellWord.attrs]!,
  };
};

const rowSoftWraps = (f: Frame, row: number) =>
  f.cols > 0 &&
  row >= 0 &&
  row < f.rows &&
  (cell(f, f.cols - 1, row).attrs & SOFT_WRAP) !== 0;

export type Selection = {
  startCol: number;
  startRow: number;
  endCol: number;
  endRow: number;
};
export type Point = { col: number; row: number };

export function orderSelection(a: Point, b: Point): Selection {
  const aFirst = a.row < b.row || (a.row === b.row && a.col <= b.col);
  const [start, end] = aFirst ? [a, b] : [b, a];
  return {
    startCol: start.col,
    startRow: start.row,
    endCol: end.col,
    endRow: end.row,
  };
}

function comparePoints(a: Point, b: Point): number {
  return a.row !== b.row ? a.row - b.row : a.col - b.col;
}

export function expandSelection(anchor: Selection, cell: Point): Selection {
  const start = { col: anchor.startCol, row: anchor.startRow };
  const end = { col: anchor.endCol, row: anchor.endRow };
  if (comparePoints(cell, start) < 0)
    return {
      startCol: cell.col,
      startRow: cell.row,
      endCol: end.col,
      endRow: end.row,
    };
  if (comparePoints(cell, end) > 0)
    return {
      startCol: start.col,
      startRow: start.row,
      endCol: cell.col,
      endRow: cell.row,
    };
  return anchor;
}

export const isSelected = (sel: Selection, col: number, row: number) =>
  row >= sel.startRow &&
  row <= sel.endRow &&
  !(row === sel.startRow && col < sel.startCol) &&
  !(row === sel.endRow && col > sel.endCol);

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
    const toCol =
      row === sel.endRow ? Math.min(sel.endCol, f.cols - 1) : f.cols - 1;
    const line = rowText(f, row, fromCol, toCol);
    const continuesOnNextRow =
      row < lastRow && toCol === f.cols - 1 && rowSoftWraps(f, row);
    out += continuesOnNextRow
      ? line
      : line.trimEnd() + (row < lastRow ? "\n" : "");
  }
  return out;
}

const WORD_SEPARATOR = /^[\s()[\]{}<>"'`|│]$/;

export function wordAt(f: Frame, col: number, row: number): Selection {
  if (col < 0 || row < 0 || col >= f.cols || row >= f.rows)
    return { startCol: col, startRow: row, endCol: col, endRow: row };
  const normalize = (c: number, r: number): Point | null => {
    const width = widthOf(cell(f, c, r).attrs);
    if (width === WIDE.spacerTail && c > 0) return { col: c - 1, row: r };
    if (width === WIDE.spacerHead) return null;
    return { col: c, row: r };
  };
  const isSeparator = (p: Point) => {
    const text = cellText(f.words, cell(f, p.col, p.row).text);
    return text === "" || WORD_SEPARATOR.test(text);
  };
  const anchor = normalize(col, row);
  if (!anchor || isSeparator(anchor))
    return { startCol: col, startRow: row, endCol: col, endRow: row };

  const prevPoint = (p: Point): Point | null => {
    if (p.col > 0) return normalize(p.col - 1, p.row);
    if (!rowSoftWraps(f, p.row - 1)) return null;
    let c = f.cols - 1;
    while (c >= 0) {
      const candidate = normalize(c, p.row - 1);
      if (candidate) return candidate;
      c -= 1;
    }
    return null;
  };
  const nextPoint = (p: Point): Point | null => {
    const step = widthOf(cell(f, p.col, p.row).attrs) === WIDE.wide ? 2 : 1;
    if (p.col + step < f.cols) {
      const candidate = normalize(p.col + step, p.row);
      if (candidate) return candidate;
    }
    if (rowSoftWraps(f, p.row) && p.row + 1 < f.rows)
      return normalize(0, p.row + 1);
    return null;
  };

  let start = anchor;
  for (
    let prev = prevPoint(start);
    prev && !isSeparator(prev);
    prev = prevPoint(start)
  )
    start = prev;
  let end = anchor;
  for (
    let next = nextPoint(end);
    next && !isSeparator(next);
    next = nextPoint(end)
  )
    end = next;
  if (
    widthOf(cell(f, end.col, end.row).attrs) === WIDE.wide &&
    end.col + 1 < f.cols
  )
    end = { col: end.col + 1, row: end.row };
  return orderSelection(start, end);
}

export const frameLines = (f: Frame): string[] =>
  Array.from({ length: f.rows }, (_, row) => rowText(f, row).trimEnd());

export const frameToText = (f: Frame) => frameLines(f).join("\n");

function logicalRowSpan(
  f: Frame,
  row: number,
): { startRow: number; endRow: number } {
  let startRow = row;
  while (startRow > 0 && rowSoftWraps(f, startRow - 1)) startRow -= 1;
  let endRow = row;
  while (endRow + 1 < f.rows && rowSoftWraps(f, endRow)) endRow += 1;
  return { startRow, endRow };
}

function firstNonBlankCol(f: Frame, row: number): number {
  for (let col = 0; col < f.cols; col++) {
    const { text, attrs } = cell(f, col, row);
    if (isSpacer(attrs)) continue;
    if (text !== 0 && cellText(f.words, text) !== " ") return col;
  }
  return -1;
}

function lastNonBlankCol(f: Frame, row: number): number {
  for (let col = f.cols - 1; col >= 0; col--) {
    const { text, attrs } = cell(f, col, row);
    if (isSpacer(attrs)) {
      if (
        widthOf(attrs) === WIDE.spacerTail &&
        col > 0 &&
        cell(f, col - 1, row).text !== 0
      )
        return col;
      continue;
    }
    if (text !== 0 && cellText(f.words, text) !== " ") return col;
  }
  return -1;
}

export function lineAt(f: Frame, row: number): Selection {
  if (f.cols <= 0 || f.rows <= 0)
    return { startCol: 0, startRow: 0, endCol: 0, endRow: 0 };
  const clampedRow = Math.max(0, Math.min(row, f.rows - 1));
  const { startRow, endRow } = logicalRowSpan(f, clampedRow);
  let nonBlankEndRow = endRow;
  let endCol = -1;
  while (nonBlankEndRow >= startRow) {
    endCol = lastNonBlankCol(f, nonBlankEndRow);
    if (endCol >= 0) break;
    nonBlankEndRow -= 1;
  }
  return endCol >= 0
    ? { startCol: 0, startRow, endCol, endRow: nonBlankEndRow }
    : { startCol: 0, startRow, endCol: 0, endRow: startRow };
}

export function wholeScreenSelection(f: Frame): Selection | null {
  if (f.cols <= 0 || f.rows <= 0) return null;
  for (let row = f.rows - 1; row >= 0; row--) {
    const endCol = lastNonBlankCol(f, row);
    if (endCol >= 0) return { startCol: 0, startRow: 0, endCol, endRow: row };
  }
  return null;
}

function canJoinHardWrap(
  f: Frame,
  upperRow: number,
  lowerRow: number,
): boolean {
  if (upperRow < 0 || lowerRow >= f.rows || rowSoftWraps(f, upperRow))
    return false;
  const upperEnd = lastNonBlankCol(f, upperRow);
  const lowerStart = firstNonBlankCol(f, lowerRow);
  if (upperEnd < 0 || lowerStart < 0) return false;
  const upperStart = firstNonBlankCol(f, upperRow);

  const bothUnderlined =
    underlineOf(cell(f, upperEnd, upperRow).attrs) !== 0 &&
    underlineOf(cell(f, lowerStart, lowerRow).attrs) !== 0;
  const marginCols = Math.min(12, Math.max(8, Math.floor(f.cols * 0.25)));
  const rightEdgeWrap =
    upperEnd >= f.cols - marginCols &&
    lowerStart <= Math.max(upperStart + 4, 8);
  if (!bothUnderlined && !rightEdgeWrap) return false;

  const lowerEnd = lastNonBlankCol(f, lowerRow);
  if (lowerEnd < lowerStart) return false;
  const upperText = rowText(f, upperRow, 0, upperEnd);
  const lowerText = rowText(f, lowerRow, lowerStart, lowerEnd);
  return canJoinWrappedTokenBoundary(upperText, lowerText);
}

type LineContext = {
  line: string;
  charCells: { start: Point; end: Point }[];
  targetCharIndex: number;
};

function buildLineContext(
  f: Frame,
  targetCol: number,
  targetRow: number,
  startRow: number,
  endRow: number,
  rowBounds: (r: number) => { from: number; to: number },
): LineContext | null {
  let line = "";
  const charCells: { start: Point; end: Point }[] = [];
  let targetCharIndex = -1;

  for (let r = startRow; r <= endRow; r++) {
    const { from, to } = rowBounds(r);
    for (let c = from; c <= to; c++) {
      const { text, attrs } = cell(f, c, r);
      if (isSpacer(attrs)) continue;
      const ch = cellText(f.words, text) || " ";
      const endCol = widthOf(attrs) === WIDE.wide && c + 1 < f.cols ? c + 1 : c;
      if (r === targetRow && c === targetCol) targetCharIndex = line.length;
      line += ch;
      for (let k = 0; k < ch.length; k++)
        charCells.push({
          start: { col: c, row: r },
          end: { col: endCol, row: r },
        });
    }
  }
  if (targetCharIndex < 0) return null;
  return { line, charCells, targetCharIndex };
}

function normalizeHitTarget(f: Frame, col: number, row: number): number | null {
  if (col < 0 || row < 0 || col >= f.cols || row >= f.rows) return null;
  let targetCol = col;
  const targetWidth = widthOf(cell(f, targetCol, row).attrs);
  if (targetWidth === WIDE.spacerTail && targetCol > 0) targetCol -= 1;
  else if (targetWidth === WIDE.spacerHead) return null;
  return targetCol;
}

function logicalLineAt(f: Frame, col: number, row: number): LineContext | null {
  const targetCol = normalizeHitTarget(f, col, row);
  if (targetCol === null) return null;
  const { startRow, endRow } = logicalRowSpan(f, row);
  return buildLineContext(f, targetCol, row, startRow, endRow, () => ({
    from: 0,
    to: f.cols - 1,
  }));
}

function wrappedLogicalLineAt(
  f: Frame,
  col: number,
  row: number,
): LineContext | null {
  const targetCol = normalizeHitTarget(f, col, row);
  if (targetCol === null) return null;

  let startRow = row;
  while (
    startRow > 0 &&
    (rowSoftWraps(f, startRow - 1) ||
      canJoinHardWrap(f, startRow - 1, startRow))
  ) {
    startRow -= 1;
  }
  let endRow = row;
  while (
    endRow + 1 < f.rows &&
    (rowSoftWraps(f, endRow) || canJoinHardWrap(f, endRow, endRow + 1))
  ) {
    endRow += 1;
  }

  return buildLineContext(f, targetCol, row, startRow, endRow, (r) => {
    const joinedFromPrev = r > startRow && !rowSoftWraps(f, r - 1);
    const joinedToNext = r < endRow && !rowSoftWraps(f, r);
    const from = joinedFromPrev ? Math.max(0, firstNonBlankCol(f, r)) : 0;
    const to = joinedToNext
      ? Math.max(from - 1, lastNonBlankCol(f, r))
      : f.cols - 1;
    return { from, to };
  });
}

function matchRangeAt<T extends { index: number; length: number }>(
  matches: readonly T[],
  charCells: readonly { start: Point; end: Point }[],
  targetCharIndex: number,
): { match: T; selection: Selection } | null {
  for (const match of matches) {
    if (
      targetCharIndex >= match.index &&
      targetCharIndex < match.index + match.length
    ) {
      const first = charCells[match.index];
      const last = charCells[match.index + match.length - 1];
      if (!first || !last) return null;
      return { match, selection: orderSelection(first.start, last.end) };
    }
  }
  return null;
}

export function urlAt(
  f: Frame,
  col: number,
  row: number,
): { url: string; selection: Selection } | null {
  const wrapped = wrappedLogicalLineAt(f, col, row);
  if (wrapped) {
    const hit = matchRangeAt(
      findUrls(wrapped.line),
      wrapped.charCells,
      wrapped.targetCharIndex,
    );
    if (hit) return { url: hit.match.url, selection: hit.selection };
  }
  const plain = logicalLineAt(f, col, row);
  if (!plain) return null;
  const hit = matchRangeAt(
    findUrls(plain.line),
    plain.charCells,
    plain.targetCharIndex,
  );
  return hit ? { url: hit.match.url, selection: hit.selection } : null;
}

function linkUri(f: Frame, index: number): string | null {
  if (index < 1 || index > f.words[Header.linkCount]!) return null;
  const entry = f.words[f.words[Header.linkTable]! + index - 1];
  if (entry === undefined) return null;
  const length = f.words[entry];
  if (
    length === undefined ||
    entry + 1 + Math.ceil(length / 4) > f.words.length
  )
    return null;
  return utf8Decoder.decode(
    new Uint8Array(
      f.words.buffer,
      f.words.byteOffset + (entry + 1) * 4,
      length,
    ),
  );
}

// The cells of one OSC 8 link around (col, row). A program that wraps the
// link's text itself breaks it into rows, so the run continues past the
// blank cells at a row's edges.
function hyperlinkRun(
  f: Frame,
  col: number,
  row: number,
  index: number,
): Selection {
  const inLink = (p: Point) => {
    const attrs = cell(f, p.col, p.row).attrs;
    if (widthOf(attrs) === WIDE.spacerTail && p.col > 0)
      return linkIndexOf(cell(f, p.col - 1, p.row).attrs) === index;
    return linkIndexOf(attrs) === index;
  };
  const before = (p: Point): Point | null => {
    if (p.col > 0 && p.col > firstNonBlankCol(f, p.row))
      return { col: p.col - 1, row: p.row };
    const prevCol = p.row > 0 ? lastNonBlankCol(f, p.row - 1) : -1;
    return prevCol >= 0 ? { col: prevCol, row: p.row - 1 } : null;
  };
  const after = (p: Point): Point | null => {
    if (p.col + 1 < f.cols && p.col < lastNonBlankCol(f, p.row))
      return { col: p.col + 1, row: p.row };
    const nextCol = p.row + 1 < f.rows ? firstNonBlankCol(f, p.row + 1) : -1;
    return nextCol >= 0 ? { col: nextCol, row: p.row + 1 } : null;
  };
  let start: Point = { col, row };
  for (let p = before(start); p && inLink(p); p = before(start)) start = p;
  let end: Point = { col, row };
  for (let p = after(end); p && inLink(p); p = after(end)) end = p;
  return orderSelection(start, end);
}

export type LinkHit = {
  link: ExtractedLink;
  selection: Selection;
  uri?: string;
  shownText?: string;
};

export function linkAt(f: Frame, col: number, row: number): LinkHit | null {
  const target = normalizeHitTarget(f, col, row);
  const index = target === null ? 0 : linkIndexOf(cell(f, target, row).attrs);
  const uri = linkUri(f, index);
  const hyperlink = uri === null ? null : linkFromUri(uri);
  if (uri !== null && hyperlink) {
    const selection = hyperlinkRun(f, target!, row, index);
    return {
      link: hyperlink,
      selection,
      uri,
      shownText: selectionText(f, selection),
    };
  }

  const wrapped = wrappedLogicalLineAt(f, col, row);
  let hit = wrapped
    ? matchRangeAt(
        findLinks(wrapped.line),
        wrapped.charCells,
        wrapped.targetCharIndex,
      )
    : null;
  if (!hit) {
    const plain = logicalLineAt(f, col, row);
    if (plain)
      hit = matchRangeAt(
        findLinks(plain.line),
        plain.charCells,
        plain.targetCharIndex,
      );
  }
  if (!hit) return null;
  const link: ExtractedLink =
    hit.match.kind === "url"
      ? { kind: "url", url: hit.match.url }
      : {
          kind: "file",
          path: hit.match.path,
          line: hit.match.line,
          column: hit.match.column,
        };
  return { link, selection: hit.selection };
}
