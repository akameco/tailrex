import { drawBoxGlyph } from "./box-glyphs";
import { DEFAULT_FONT, fontFamilyFor } from "./core/fonts";
import { ATTR, CellWord, SELECTED, TEXT_POOL, WIDE, cellBase, cellText, colorOf, underlineOf, widthOf, type Frame, type Selection } from "./vt";

const FONT_SIZE_LIMITS = { min: 7, max: 32 } as const;
const MIN_GRID = { cols: 10, rows: 4 } as const;
const LINE_HEIGHT = 1.15;
const FAINT_ALPHA = 0.6;
const SQUEEZE_WIDER_THAN = 1.05;
const SELECTION_FILL = "rgba(122,162,247,0.38)";
const SEARCH_MATCH_FILL = "rgba(120,160,255,0.45)";
const HOVER_LINK_COLOR = "#7aa2f7";
const UNDERLINE = { single: 1, double: 2, curly: 3, dotted: 4, dashed: 5 } as const;

const CursorStyle = { bar: 0, block: 1, underline: 2, hollow: 3 } as const;

const css = (rgb: number, alpha = 1) => `rgb(${(rgb >> 16) & 0xff} ${(rgb >> 8) & 0xff} ${rgb & 0xff} / ${alpha})`;

type Cell = { text: number; attrs: number; fg: number; bg: number; columns: number };

function readCell(f: Frame, col: number, row: number): Cell {
  const base = cellBase(f, col, row);
  const attrs = f.words[base + CellWord.attrs]!;
  let fg = colorOf(f.words[base + CellWord.foreground]!) ?? f.fg;
  let bg = colorOf(f.words[base + CellWord.background]!) ?? f.bg;
  if (attrs & ATTR.inverse) [fg, bg] = [bg, fg];
  return { text: f.words[base + CellWord.text]!, attrs, fg, bg, columns: widthOf(attrs) === WIDE.wide ? 2 : 1 };
}

const isSpacerCell = ({ attrs }: Cell) => widthOf(attrs) === WIDE.spacerTail || widthOf(attrs) === WIDE.spacerHead;

function rowUnchanged(previous: Frame, f: Frame, row: number) {
  const start = cellBase(f, 0, row);
  const end = cellBase(f, 0, row + 1);
  for (let i = start; i < end; i++) if (previous.words[i] !== f.words[i]) return false;
  return true;
}

function rowUsesTextPool(f: Frame, row: number) {
  for (let col = 0; col < f.cols; col++) if (f.words[cellBase(f, col, row) + CellWord.text]! & TEXT_POOL) return true;
  return false;
}

const cursorRow = (f: Frame) => (f.cursor.visible ? f.cursor.y : -1);

export class Renderer {
  fontSize: number;
  cellW = 8;
  cellH = 16;
  focused = false;
  hideCursor = false;
  zoom = 1;
  selection: Selection | null = null;
  hoverLink: Selection | null = null;
  readonly #ctx: CanvasRenderingContext2D;
  #baseline = 12;
  #devicePixelRatio = 1;
  #scale = 1;
  #lastDrawn: Frame | null = null;
  #lastHadSelection = false;
  #lastHadHoverLink = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    fontSize: number,
    private fontFamily = fontFamilyFor(DEFAULT_FONT),
  ) {
    this.#ctx = canvas.getContext("2d", { alpha: false })!;
    this.fontSize = fontSize;
    this.#measure();
  }

  setFontFamily(family: string) {
    this.fontFamily = family;
    this.#measure();
    this.invalidate();
  }

  setFontSize(px: number) {
    this.fontSize = Math.min(FONT_SIZE_LIMITS.max, Math.max(FONT_SIZE_LIMITS.min, px));
    this.#measure();
    this.invalidate();
  }

  invalidate() {
    this.#lastDrawn = null;
  }

  #font(attrs = 0) {
    return `${attrs & ATTR.italic ? "italic " : ""}${attrs & ATTR.bold ? "bold " : ""}${this.fontSize}px ${this.fontFamily}`;
  }

  #measure() {
    this.#ctx.font = this.#font();
    const sample = "M".repeat(10);
    const metrics = this.#ctx.measureText(sample);
    this.cellW = Math.max(1, metrics.width / sample.length);
    const ascent = metrics.fontBoundingBoxAscent || this.fontSize * 0.8;
    const descent = metrics.fontBoundingBoxDescent || this.fontSize * 0.2;
    this.cellH = Math.ceil((ascent + descent) * LINE_HEIGHT);
    this.#baseline = Math.round((this.cellH - (ascent + descent)) / 2 + ascent);
  }

  gridFor(width: number, height: number) {
    return { cols: Math.max(MIN_GRID.cols, Math.floor(width / this.cellW)), rows: Math.max(MIN_GRID.rows, Math.floor(height / this.cellH)) };
  }

  cellAt(x: number, y: number) {
    return { col: Math.max(0, Math.floor(x / (this.cellW * this.#scale))), row: Math.max(0, Math.floor(y / (this.cellH * this.#scale))) };
  }

  get effectiveCellH() {
    return this.cellH * this.#scale;
  }

  cellRect(col: number, row: number) {
    const s = this.#scale;
    return { x: col * this.cellW * s, y: row * this.cellH * s, w: this.cellW * s, h: this.cellH * s };
  }

  #fitCanvas(f: Frame, boxWidth: number) {
    const devicePixelRatio = window.devicePixelRatio || 1;
    const naturalWidth = f.cols * this.cellW;
    if (boxWidth <= 0 || naturalWidth <= 0) return;
    const scale = Math.min(1, boxWidth / naturalWidth) * this.zoom;
    const cssWidth = Math.floor(naturalWidth * scale);
    const cssHeight = Math.floor(f.rows * this.cellH * scale);
    const pixelWidth = Math.round(cssWidth * devicePixelRatio);
    const pixelHeight = Math.round(cssHeight * devicePixelRatio);
    const unchanged =
      this.canvas.width === pixelWidth && this.canvas.height === pixelHeight && this.#devicePixelRatio === devicePixelRatio && this.#scale === scale;
    if (unchanged) return;
    Object.assign(this.canvas, { width: pixelWidth, height: pixelHeight });
    Object.assign(this.canvas.style, { width: `${cssWidth}px`, height: `${cssHeight}px` });
    this.#devicePixelRatio = devicePixelRatio;
    this.#scale = scale;
    this.invalidate();
  }

  #canSkipRow(previous: Frame | null, f: Frame, row: number) {
    return (
      previous !== null &&
      row !== cursorRow(previous) &&
      row !== cursorRow(f) &&
      !rowUsesTextPool(f, row) &&
      rowUnchanged(previous, f, row)
    );
  }

  draw(f: Frame, boxWidth: number) {
    this.#fitCanvas(f, boxWidth);
    const scale = this.#devicePixelRatio * this.#scale;
    this.#ctx.setTransform(scale, 0, 0, scale, 0, 0);
    this.#ctx.textBaseline = "alphabetic";

    const previous = this.#lastDrawn;
    const comparable =
      !this.selection &&
      !this.#lastHadSelection &&
      !this.hoverLink &&
      !this.#lastHadHoverLink &&
      previous &&
      previous.cols === f.cols &&
      previous.rows === f.rows &&
      previous.bg === f.bg &&
      previous.fg === f.fg
        ? previous
        : null;
    for (let row = 0; row < f.rows; row++) if (!this.#canSkipRow(comparable, f, row)) this.#drawRow(f, row);
    if (!this.hideCursor) this.#drawCursor(f);
    if (this.hoverLink) this.#drawHoverLink(f, this.hoverLink);
    if (this.selection) this.#drawSelection(f, this.selection);
    this.#lastDrawn = f;
    this.#lastHadSelection = this.selection !== null;
    this.#lastHadHoverLink = this.hoverLink !== null;
  }

  #drawHoverLink(f: Frame, selection: Selection) {
    this.#ctx.fillStyle = HOVER_LINK_COLOR;
    for (let row = Math.max(0, selection.startRow); row <= Math.min(selection.endRow, f.rows - 1); row++) {
      const from = row === selection.startRow ? selection.startCol : 0;
      const to = row === selection.endRow ? Math.min(selection.endCol, f.cols - 1) : f.cols - 1;
      if (to >= from) this.#ctx.fillRect(from * this.cellW, (row + 1) * this.cellH - 1, (to - from + 1) * this.cellW, 1);
    }
  }

  #drawSelection(f: Frame, selection: Selection) {
    this.#ctx.fillStyle = SELECTION_FILL;
    for (let row = Math.max(0, selection.startRow); row <= Math.min(selection.endRow, f.rows - 1); row++) {
      const from = row === selection.startRow ? selection.startCol : 0;
      const to = row === selection.endRow ? Math.min(selection.endCol, f.cols - 1) : f.cols - 1;
      if (to >= from) this.#ctx.fillRect(from * this.cellW, row * this.cellH, (to - from + 1) * this.cellW, this.cellH);
    }
  }

  #drawRow(f: Frame, row: number) {
    const ctx = this.#ctx;
    const { cellW, cellH } = this;
    const top = row * cellH;
    ctx.fillStyle = css(f.bg);
    ctx.fillRect(0, top, f.cols * cellW, cellH);

    const cells = Array.from({ length: f.cols }, (_, col) => readCell(f, col, row));
    for (const [col, cell] of cells.entries()) {
      const selected = (cell.attrs & SELECTED) !== 0;
      if (cell.bg === f.bg && !selected) continue;
      ctx.fillStyle = selected ? SEARCH_MATCH_FILL : css(cell.bg);
      ctx.fillRect(col * cellW, top, cellW * cell.columns, cellH);
    }
    for (const [col, cell] of cells.entries()) this.#drawForeground(f, cell, col * cellW, top);
  }

  #drawForeground(f: Frame, cell: Cell, left: number, top: number) {
    const underline = underlineOf(cell.attrs);
    const strike = cell.attrs & ATTR.strike;
    const overline = cell.attrs & ATTR.overline;
    if (isSpacerCell(cell) || cell.attrs & ATTR.invisible || (!cell.text && !underline && !strike && !overline)) return;
    const ctx = this.#ctx;
    const width = this.cellW * cell.columns;
    ctx.fillStyle = css(cell.fg, cell.attrs & ATTR.faint ? FAINT_ALPHA : 1);
    if (cell.text) this.#drawGlyph(cellText(f.words, cell.text), cell.attrs, left, top, width);
    if (underline) this.#drawUnderline(underline, left, top, width);
    if (overline) ctx.fillRect(left, top, width, 1);
    if (strike) ctx.fillRect(left, top + Math.round(this.cellH / 2), width, 1);
  }

  #drawUnderline(style: number, left: number, top: number, width: number) {
    const ctx = this.#ctx;
    const y = top + this.cellH - 2;
    if (style === UNDERLINE.single) {
      ctx.fillRect(left, y, width, 1);
      return;
    }
    if (style === UNDERLINE.double) {
      ctx.fillRect(left, y, width, 1);
      ctx.fillRect(left, top + this.cellH - 4, width, 1);
      return;
    }
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (style === UNDERLINE.curly) {
      const midY = top + this.cellH - 2;
      ctx.moveTo(left, midY);
      for (let x = 0; x <= width; x += 2) ctx.lineTo(left + x, midY + Math.sin((x / 3) * Math.PI) * 1.2);
    } else {
      ctx.setLineDash(style === UNDERLINE.dotted ? [1, 2] : [4, 2]);
      ctx.moveTo(left, y + 0.5);
      ctx.lineTo(left + width, y + 0.5);
    }
    ctx.stroke();
    ctx.restore();
  }

  #drawGlyph(text: string, attrs: number, left: number, top: number, width: number) {
    const ctx = this.#ctx;
    if (text.length === 1 && drawBoxGlyph(ctx, text, { x: left, y: top, w: width, h: this.cellH })) return;
    ctx.font = this.#font(attrs);
    const measured = ctx.measureText(text).width;
    if (measured <= width * SQUEEZE_WIDER_THAN) return ctx.fillText(text, left + (width - measured) / 2, top + this.#baseline);
    ctx.save();
    ctx.translate(left, top + this.#baseline);
    ctx.scale(width / measured, 1);
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }

  #drawCursor(f: Frame) {
    const { cursor } = f;
    if (!cursor.visible || cursor.y >= f.rows || cursor.x >= f.cols) return;
    const ctx = this.#ctx;
    const { cellW, cellH } = this;
    const cell = readCell(f, cursor.x, cursor.y);
    const width = cellW * cell.columns;
    const x = cursor.x * cellW;
    const y = cursor.y * cellH;
    const color = css(cursor.color ?? f.fg);
    const style = !this.focused && cursor.style === CursorStyle.block ? CursorStyle.hollow : cursor.style;
    ctx.fillStyle = ctx.strokeStyle = color;
    if (style === CursorStyle.bar) return ctx.fillRect(x, y, 2, cellH);
    if (style === CursorStyle.underline) return ctx.fillRect(x, y + cellH - 2, width, 2);
    if (style === CursorStyle.hollow) {
      ctx.lineWidth = 1;
      return ctx.strokeRect(x + 0.5, y + 0.5, width - 1, cellH - 1);
    }
    ctx.fillRect(x, y, width, cellH);
    if (!cell.text) return;
    ctx.fillStyle = css(f.bg);
    this.#drawGlyph(cellText(f.words, cell.text), cell.attrs, x, y, width);
  }
}
