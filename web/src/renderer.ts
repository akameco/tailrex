// Draws a Frame from vt.ts onto a canvas, one cell at a time, redrawing only
// the rows that changed.

import { ATTR, CELL_WORDS, HAS_COLOR, HEADER_WORDS, WIDE, cellText, type Frame, type Selection } from "./vt";

const FONT_FAMILY =
  '"JetBrains Mono", "SF Mono", ui-monospace, Menlo, "Roboto Mono", "Noto Sans Mono", "Noto Sans Mono CJK JP", "Hiragino Sans", monospace';

const CURSOR_BAR = 0;
const CURSOR_BLOCK = 1;
const CURSOR_UNDERLINE = 2;
const CURSOR_HOLLOW = 3;

function css(rgb: number, alpha = 1): string {
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  return alpha === 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${alpha})`;
}

export class Renderer {
  private ctx: CanvasRenderingContext2D;
  fontSize: number;
  cellW = 8;
  cellH = 16;
  private baseline = 12;
  private dpr = 1;
  private prev: Frame | null = null;
  private scale = 1;
  focused = false;
  // The reflowed view's cursor isn't where typing goes, so don't show it.
  hideCursor = false;
  // Pinch zoom on top of fitting the box: 1 shows the whole width.
  zoom = 1;

  constructor(
    private canvas: HTMLCanvasElement,
    fontSize: number,
  ) {
    this.ctx = canvas.getContext("2d", { alpha: false })!;
    this.fontSize = fontSize;
    this.measure();
  }

  setFontSize(px: number) {
    this.fontSize = Math.max(7, Math.min(32, px));
    this.measure();
    this.prev = null;
  }

  private font(bold: boolean, italic: boolean): string {
    return `${italic ? "italic " : ""}${bold ? "bold " : ""}${this.fontSize}px ${FONT_FAMILY}`;
  }

  private measure() {
    const ctx = this.ctx;
    ctx.font = this.font(false, false);
    const m = ctx.measureText("MMMMMMMMMM");
    this.cellW = Math.max(1, m.width / 10);
    const ascent = m.fontBoundingBoxAscent || this.fontSize * 0.8;
    const descent = m.fontBoundingBoxDescent || this.fontSize * 0.2;
    this.cellH = Math.ceil((ascent + descent) * 1.15);
    this.baseline = Math.round((this.cellH - (ascent + descent)) / 2 + ascent);
  }

  // How many cells fit in a box of this CSS size.
  gridFor(width: number, height: number): { cols: number; rows: number } {
    return {
      cols: Math.max(10, Math.floor(width / this.cellW)),
      rows: Math.max(4, Math.floor(height / this.cellH)),
    };
  }

  // The cell under a point in CSS pixels relative to the canvas.
  cellAt(x: number, y: number): { col: number; row: number } {
    return {
      col: Math.max(0, Math.floor(x / (this.cellW * this.scale))),
      row: Math.max(0, Math.floor(y / (this.cellH * this.scale))),
    };
  }

  get effectiveCellH() {
    return this.cellH * this.scale;
  }

  // Lays the canvas out for a frame inside a box, shrinking it to fit the
  // box's width when the terminal is wider than the box.
  private layout(f: Frame, boxW: number) {
    const dpr = window.devicePixelRatio || 1;
    const naturalW = f.cols * this.cellW;
    const scale = (naturalW > boxW ? boxW / naturalW : 1) * this.zoom;
    const cssW = Math.floor(naturalW * scale);
    const cssH = Math.floor(f.rows * this.cellH * scale);
    const pxW = Math.round(cssW * dpr);
    const pxH = Math.round(cssH * dpr);
    if (this.canvas.width !== pxW || this.canvas.height !== pxH || this.dpr !== dpr || this.scale !== scale) {
      this.canvas.width = pxW;
      this.canvas.height = pxH;
      this.canvas.style.width = `${cssW}px`;
      this.canvas.style.height = `${cssH}px`;
      this.dpr = dpr;
      this.scale = scale;
      this.prev = null;
    }
  }

  invalidate() {
    this.prev = null;
  }

  draw(f: Frame, boxW: number) {
    this.layout(f, boxW);
    const ctx = this.ctx;
    const k = this.dpr * this.scale;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.textBaseline = "alphabetic";

    // With a selection, redraw everything so the highlight stays whole.
    const prev = !this.selection && this.prev && this.prev.cols === f.cols && this.prev.rows === f.rows ? this.prev : null;
    const rowWords = f.cols * CELL_WORDS;
    const curRow = (p: Frame | null) => (p && p.cursor.visible ? p.cursor.y : -1);

    for (let y = 0; y < f.rows; y++) {
      const start = HEADER_WORDS + y * rowWords;
      if (prev && prev.bg === f.bg && prev.fg === f.fg && y !== curRow(prev) && y !== curRow(f) && !rowHasPool(f, start, rowWords)) {
        let same = true;
        for (let i = 0; i < rowWords; i++) {
          if (prev.words[start + i] !== f.words[start + i]) {
            same = false;
            break;
          }
        }
        if (same) continue;
      }
      this.drawRow(f, y);
    }
    if (!this.hideCursor) this.drawCursor(f);
    if (this.selection) this.drawSelection(f, this.selection);
    this.prev = f;
  }

  selection: Selection | null = null;

  private drawSelection(f: Frame, sel: Selection) {
    const ctx = this.ctx;
    const { cellW, cellH } = this;
    ctx.fillStyle = "rgba(122,162,247,0.38)";
    for (let y = Math.max(0, sel.startRow); y <= Math.min(sel.endRow, f.rows - 1); y++) {
      const from = y === sel.startRow ? sel.startCol : 0;
      const to = y === sel.endRow ? Math.min(sel.endCol, f.cols - 1) : f.cols - 1;
      if (to < from) continue;
      ctx.fillRect(from * cellW, y * cellH, (to - from + 1) * cellW, cellH);
    }
  }

  // Where a cell is on screen, in CSS pixels relative to the canvas.
  cellRect(col: number, row: number) {
    const s = this.scale;
    return { x: col * this.cellW * s, y: row * this.cellH * s, w: this.cellW * s, h: this.cellH * s };
  }

  private drawRow(f: Frame, y: number) {
    const ctx = this.ctx;
    const { cellW, cellH } = this;
    const top = y * cellH;
    ctx.fillStyle = css(f.bg);
    ctx.fillRect(0, top, f.cols * cellW, cellH);

    // Backgrounds first, so wide glyphs aren't covered by the next cell.
    for (let x = 0; x < f.cols; x++) {
      const base = HEADER_WORDS + (y * f.cols + x) * CELL_WORDS;
      const attrs = f.words[base + 3]!;
      const { bg } = colorsOf(f, base, attrs);
      if (bg !== f.bg || attrs & (1 << 18)) {
        ctx.fillStyle = attrs & (1 << 18) ? "rgba(120,160,255,0.45)" : css(bg);
        const wide = (attrs >> 16) & 3;
        ctx.fillRect(x * cellW, top, cellW * (wide === WIDE.wide ? 2 : 1), cellH);
      }
    }

    for (let x = 0; x < f.cols; x++) {
      const base = HEADER_WORDS + (y * f.cols + x) * CELL_WORDS;
      const text = f.words[base]!;
      const attrs = f.words[base + 3]!;
      const wide = (attrs >> 16) & 3;
      if (wide === WIDE.spacerTail || wide === WIDE.spacerHead) continue;
      const underline = (attrs >> 8) & 7;
      const strike = attrs & ATTR.strike;
      if (!text && !underline && !strike) continue;
      if (attrs & ATTR.invisible) continue;
      const { fg } = colorsOf(f, base, attrs);
      const w = cellW * (wide === WIDE.wide ? 2 : 1);
      ctx.fillStyle = css(fg, attrs & ATTR.faint ? 0.6 : 1);
      if (text) {
        const s = cellText(f.words, text);
        ctx.font = this.font(!!(attrs & ATTR.bold), !!(attrs & ATTR.italic));
        drawGlyph(ctx, s, x * cellW, top, w, cellH, this.baseline);
      }
      if (underline) {
        ctx.fillRect(x * cellW, top + cellH - 2, w, 1);
        if (underline === 2) ctx.fillRect(x * cellW, top + cellH - 4, w, 1);
      }
      if (strike) ctx.fillRect(x * cellW, top + Math.round(cellH / 2), w, 1);
    }
  }

  private drawCursor(f: Frame) {
    const c = f.cursor;
    if (!c.visible || c.y >= f.rows || c.x >= f.cols) return;
    const ctx = this.ctx;
    const { cellW, cellH } = this;
    const base = HEADER_WORDS + (c.y * f.cols + c.x) * CELL_WORDS;
    const attrs = f.words[base + 3]!;
    const wide = (attrs >> 16) & 3;
    const w = cellW * (wide === WIDE.wide ? 2 : 1);
    const x = c.x * cellW;
    const y = c.y * cellH;
    const color = c.color ?? f.fg;
    let style = c.style;
    if (!this.focused && style === CURSOR_BLOCK) style = CURSOR_HOLLOW;
    ctx.fillStyle = css(color);
    ctx.strokeStyle = css(color);
    switch (style) {
      case CURSOR_BAR:
        ctx.fillRect(x, y, 2, cellH);
        break;
      case CURSOR_UNDERLINE:
        ctx.fillRect(x, y + cellH - 2, w, 2);
        break;
      case CURSOR_HOLLOW:
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, cellH - 1);
        break;
      default: {
        ctx.fillRect(x, y, w, cellH);
        const text = f.words[base]!;
        if (text) {
          ctx.fillStyle = css(f.bg);
          ctx.font = this.font(!!(attrs & ATTR.bold), !!(attrs & ATTR.italic));
          drawGlyph(ctx, cellText(f.words, text), x, y, w, cellH, this.baseline);
        }
      }
    }
  }
}

function rowHasPool(f: Frame, start: number, rowWords: number): boolean {
  for (let i = start; i < start + rowWords; i += CELL_WORDS) if (f.words[i]! & 0x80000000) return true;
  return false;
}

function colorsOf(f: Frame, base: number, attrs: number): { fg: number; bg: number } {
  const fw = f.words[base + 1]!;
  const bw = f.words[base + 2]!;
  let fg = fw & HAS_COLOR ? fw & 0xffffff : f.fg;
  let bg = bw & HAS_COLOR ? bw & 0xffffff : f.bg;
  if (attrs & ATTR.inverse) [fg, bg] = [bg, fg];
  return { fg, bg };
}

// Box-drawing and block characters drawn as shapes line up better than any
// font's glyphs. Everything else goes through fillText.
function drawGlyph(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, w: number, h: number, baseline: number) {
  const cp = s.codePointAt(0)!;
  if (s.length === 1 && drawBlock(ctx, cp, x, y, w, h)) return;
  const m = ctx.measureText(s);
  if (m.width > w * 1.05) {
    // Squeeze glyphs wider than their cells (fallback fonts, emoji).
    ctx.save();
    ctx.translate(x, y + baseline);
    ctx.scale(w / m.width, 1);
    ctx.fillText(s, 0, 0);
    ctx.restore();
  } else {
    ctx.fillText(s, x + (w - m.width) / 2, y + baseline);
  }
}

function drawBlock(ctx: CanvasRenderingContext2D, cp: number, x: number, y: number, w: number, h: number): boolean {
  const lw = Math.max(1, Math.round(h / 16));
  const hx = Math.round(x + w / 2 - lw / 2);
  const hy = Math.round(y + h / 2 - lw / 2);
  switch (cp) {
    case 0x2500: // ─
      ctx.fillRect(x, hy, w, lw);
      return true;
    case 0x2502: // │
      ctx.fillRect(hx, y, lw, h);
      return true;
    case 0x250c: // ┌
    case 0x256d: // ╭
      ctx.fillRect(hx, hy, w - (hx - x), lw);
      ctx.fillRect(hx, hy, lw, h - (hy - y));
      return true;
    case 0x2510: // ┐
    case 0x256e: // ╮
      ctx.fillRect(x, hy, hx - x + lw, lw);
      ctx.fillRect(hx, hy, lw, h - (hy - y));
      return true;
    case 0x2514: // └
    case 0x2570: // ╰
      ctx.fillRect(hx, hy, w - (hx - x), lw);
      ctx.fillRect(hx, y, lw, hy - y + lw);
      return true;
    case 0x2518: // ┘
    case 0x256f: // ╯
      ctx.fillRect(x, hy, hx - x + lw, lw);
      ctx.fillRect(hx, y, lw, hy - y + lw);
      return true;
    case 0x251c: // ├
      ctx.fillRect(hx, y, lw, h);
      ctx.fillRect(hx, hy, w - (hx - x), lw);
      return true;
    case 0x2524: // ┤
      ctx.fillRect(hx, y, lw, h);
      ctx.fillRect(x, hy, hx - x + lw, lw);
      return true;
    case 0x252c: // ┬
      ctx.fillRect(x, hy, w, lw);
      ctx.fillRect(hx, hy, lw, h - (hy - y));
      return true;
    case 0x2534: // ┴
      ctx.fillRect(x, hy, w, lw);
      ctx.fillRect(hx, y, lw, hy - y + lw);
      return true;
    case 0x253c: // ┼
      ctx.fillRect(x, hy, w, lw);
      ctx.fillRect(hx, y, lw, h);
      return true;
    case 0x2588: // █
      ctx.fillRect(x, y, w, h);
      return true;
    case 0x2580: // ▀
      ctx.fillRect(x, y, w, Math.round(h / 2));
      return true;
    case 0x2584: // ▄
      ctx.fillRect(x, y + Math.round(h / 2), w, h - Math.round(h / 2));
      return true;
    case 0x258c: // ▌
      ctx.fillRect(x, y, Math.round(w / 2), h);
      return true;
    case 0x2590: // ▐
      ctx.fillRect(x + Math.round(w / 2), y, w - Math.round(w / 2), h);
      return true;
  }
  return false;
}
