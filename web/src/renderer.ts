import { drawBoxGlyphAt } from "./box-glyphs";
import {
  layoutCompositionCells,
  resolveCompositionAnchor,
  type CompositionAnchor,
  type CompositionPlan,
} from "./core/composition";
import { DEFAULT_FONT, fontFamilyFor } from "./core/fonts";
import { isIcon, placeIcon } from "./core/icon-font";
import {
  ATTR,
  CELL_WORDS,
  CellWord,
  HEADER_WORDS,
  SELECTED,
  TEXT_POOL,
  WIDE,
  cellBase,
  cellText,
  colorOf,
  isSpacer,
  underlineOf,
  widthOf,
  type Frame,
  type Selection,
} from "./vt";

const FONT_SIZE_LIMITS = { min: 7, max: 32 } as const;
const MIN_GRID = { cols: 10, rows: 4 } as const;
const LINE_HEIGHT = 1.15;
const FAINT_ALPHA = 0.6;
const SQUEEZE_WIDER_THAN = 1.05;
const ICON_CENTER_ABOVE_BASELINE = 0.3;
const SELECTION_FILL = "rgba(122,162,247,0.38)";
const SEARCH_MATCH_FILL = "rgba(120,160,255,0.45)";
const HOVER_LINK_COLOR = "#7aa2f7";
const COMPOSITION_FILL = "rgba(122, 162, 247, 0.14)";
const COMPOSITION_UNDERLINE = "#7aa2f7";
const UNDERLINE = {
  single: 1,
  double: 2,
  curly: 3,
  dotted: 4,
  dashed: 5,
} as const;
const MAX_COLOR_CACHE = 2048;
const MAX_WIDTH_CACHE = 4096;
const FAINT_CACHE_FLAG = 0x1000000;

const CursorStyle = { bar: 0, block: 1, underline: 2, hollow: 3 } as const;

const formatRgb = (rgb: number, alpha = 1) =>
  `rgb(${(rgb >> 16) & 0xff} ${(rgb >> 8) & 0xff} ${rgb & 0xff} / ${alpha})`;

function textPoolEqual(
  aWords: Uint32Array,
  aText: number,
  bWords: Uint32Array,
  bText: number,
): boolean {
  const aStart = aText & ~TEXT_POOL;
  const bStart = bText & ~TEXT_POOL;
  const len = aWords[aStart]!;
  if (len !== bWords[bStart]!) return false;
  for (let i = 1; i <= len; i++) {
    if (aWords[aStart + i] !== bWords[bStart + i]) return false;
  }
  return true;
}

function rowUnchanged(previous: Frame, f: Frame, row: number): boolean {
  const start = HEADER_WORDS + row * f.cols * CELL_WORDS;
  const end = start + f.cols * CELL_WORDS;
  const prevWords = previous.words;
  const currWords = f.words;
  for (let i = start; i < end; i += CELL_WORDS) {
    const aText = prevWords[i]!;
    const bText = currWords[i]!;
    if (
      prevWords[i + 1] !== currWords[i + 1] ||
      prevWords[i + 2] !== currWords[i + 2] ||
      prevWords[i + 3] !== currWords[i + 3]
    ) {
      return false;
    }
    if (aText & TEXT_POOL || bText & TEXT_POOL) {
      if (
        !(aText & TEXT_POOL) ||
        !(bText & TEXT_POOL) ||
        !textPoolEqual(prevWords, aText, currWords, bText)
      )
        return false;
    } else if (aText !== bText) {
      return false;
    }
  }
  return true;
}

const cursorRow = (f: Frame) => (f.cursor.visible ? f.cursor.y : -1);
const rowInRange = (row: number, sel: Selection | null) =>
  sel !== null && row >= sel.startRow && row <= sel.endRow;
const rowInCompositionRange = (
  row: number,
  range: { startRow: number; endRow: number } | null,
) => range !== null && row >= range.startRow && row <= range.endRow;
const fontIndexFor = (attrs: number) =>
  (attrs & ATTR.italic ? 2 : 0) | (attrs & ATTR.bold ? 1 : 0);

export class Renderer {
  fontSize: number;
  cellW = 8;
  cellH = 16;
  focused = false;
  hideCursor = false;
  zoom = 1;
  selection: Selection | null = null;
  hoverLink: Selection | null = null;
  composition: string | null = null;
  readonly #ctx: CanvasRenderingContext2D;
  #baseline = 12;
  #devicePixelRatio = 1;
  #scale = 1;
  #lastDrawn: Frame | null = null;
  #lastSelection: Selection | null = null;
  #lastHoverLink: Selection | null = null;
  #lastCompositionRows: { startRow: number; endRow: number } | null = null;
  #dirtyRows = new Set<number>();
  #fonts: [string, string, string, string] = ["", "", "", ""];
  #currentFontIdx = -1;
  #lastFillStyle = "";
  #isMonospace = false;
  #colorCache = new Map<number, string>();
  #glyphWidths = new Map<number, number>();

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
    this.fontSize = Math.min(
      FONT_SIZE_LIMITS.max,
      Math.max(FONT_SIZE_LIMITS.min, px),
    );
    this.#measure();
    this.invalidate();
  }

  invalidate() {
    this.#lastDrawn = null;
    this.#dirtyRows.clear();
  }

  invalidateRow(row: number) {
    if (this.#lastDrawn !== null) this.#dirtyRows.add(row);
  }

  #buildFont(attrs: number) {
    return `${attrs & ATTR.italic ? "italic " : ""}${attrs & ATTR.bold ? "bold " : ""}${this.fontSize}px ${this.fontFamily}`;
  }

  #measure() {
    this.#fonts = [
      this.#buildFont(0),
      this.#buildFont(ATTR.bold),
      this.#buildFont(ATTR.italic),
      this.#buildFont(ATTR.bold | ATTR.italic),
    ];
    this.#currentFontIdx = 0;
    this.#ctx.font = this.#fonts[0];
    this.#glyphWidths.clear();
    const sample = "MMMMMMMMMM";
    const metrics = this.#ctx.measureText(sample);
    this.cellW = Math.max(1, metrics.width / sample.length);
    const ascent = metrics.fontBoundingBoxAscent || this.fontSize * 0.8;
    const descent = metrics.fontBoundingBoxDescent || this.fontSize * 0.2;
    this.cellH = Math.ceil((ascent + descent) * LINE_HEIGHT);
    this.#baseline = Math.round((this.cellH - (ascent + descent)) / 2 + ascent);

    const tolerance = this.cellW * 0.015;
    this.#isMonospace =
      Math.abs(this.#ctx.measureText("i").width - this.cellW) <= tolerance &&
      Math.abs(this.#ctx.measureText("W").width - this.cellW) <= tolerance &&
      Math.abs(this.#ctx.measureText("0").width - this.cellW) <= tolerance;
  }

  #colorCss(rgb: number, faint = false): string {
    const key = (faint ? FAINT_CACHE_FLAG : 0) | (rgb & 0xffffff);
    let cached = this.#colorCache.get(key);
    if (cached !== undefined) return cached;
    cached = formatRgb(rgb, faint ? FAINT_ALPHA : 1);
    if (this.#colorCache.size >= MAX_COLOR_CACHE) this.#colorCache.clear();
    this.#colorCache.set(key, cached);
    return cached;
  }

  #setFillStyle(style: string) {
    if (this.#lastFillStyle === style) return;
    this.#lastFillStyle = style;
    this.#ctx.fillStyle = style;
  }

  #setFont(fontIdx: number) {
    if (this.#currentFontIdx === fontIdx) return;
    this.#currentFontIdx = fontIdx;
    this.#ctx.font = this.#fonts[fontIdx]!;
  }

  #measureGlyph(text: string, codePoint: number, fontIdx: number): number {
    if (codePoint >= 0) {
      const key = (fontIdx << 21) | codePoint;
      const cached = this.#glyphWidths.get(key);
      if (cached !== undefined) return cached;
      this.#setFont(fontIdx);
      const width = this.#ctx.measureText(text).width;
      if (this.#glyphWidths.size >= MAX_WIDTH_CACHE) this.#glyphWidths.clear();
      this.#glyphWidths.set(key, width);
      return width;
    }
    this.#setFont(fontIdx);
    return this.#ctx.measureText(text).width;
  }

  gridFor(width: number, height: number) {
    return {
      cols: Math.max(MIN_GRID.cols, Math.floor(width / this.cellW)),
      rows: Math.max(MIN_GRID.rows, Math.floor(height / this.cellH)),
    };
  }

  cellAt(x: number, y: number) {
    return {
      col: Math.max(0, Math.floor(x / (this.cellW * this.#scale))),
      row: Math.max(0, Math.floor(y / (this.cellH * this.#scale))),
    };
  }

  get effectiveCellH() {
    return this.cellH * this.#scale;
  }

  get effectiveFontSize() {
    return this.fontSize * this.#scale;
  }

  cellRect(col: number, row: number) {
    const s = this.#scale;
    return {
      x: col * this.cellW * s,
      y: row * this.cellH * s,
      w: this.cellW * s,
      h: this.cellH * s,
    };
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
      this.canvas.width === pixelWidth &&
      this.canvas.height === pixelHeight &&
      this.#devicePixelRatio === devicePixelRatio &&
      this.#scale === scale;
    if (unchanged) return;
    Object.assign(this.canvas, { width: pixelWidth, height: pixelHeight });
    Object.assign(this.canvas.style, {
      width: `${cssWidth}px`,
      height: `${cssHeight}px`,
    });
    this.#devicePixelRatio = devicePixelRatio;
    this.#scale = scale;
    this.invalidate();
  }

  #canSkipRow(
    previous: Frame | null,
    f: Frame,
    row: number,
    currCompositionRows: { startRow: number; endRow: number } | null,
  ) {
    return (
      previous !== null &&
      !this.#dirtyRows.has(row) &&
      !rowInRange(row, this.selection) &&
      !rowInRange(row, this.#lastSelection) &&
      !rowInRange(row, this.hoverLink) &&
      !rowInRange(row, this.#lastHoverLink) &&
      !rowInCompositionRange(row, currCompositionRows) &&
      !rowInCompositionRange(row, this.#lastCompositionRows) &&
      row !== cursorRow(previous) &&
      row !== cursorRow(f) &&
      rowUnchanged(previous, f, row)
    );
  }

  draw(f: Frame, boxWidth: number) {
    this.#fitCanvas(f, boxWidth);
    const scale = this.#devicePixelRatio * this.#scale;
    this.#ctx.setTransform(scale, 0, 0, scale, 0, 0);
    this.#ctx.textBaseline = "alphabetic";
    this.#currentFontIdx = -1;
    this.#lastFillStyle = "";

    const compositionAnchor = this.composition
      ? resolveCompositionAnchor(f, { allowHardwareCursor: !this.hideCursor })
      : null;
    const compositionPlan =
      this.composition && compositionAnchor
        ? layoutCompositionCells(this.composition, compositionAnchor, f.rows)
        : null;
    const currCompositionRows = compositionPlan
      ? { startRow: compositionPlan.startRow, endRow: compositionPlan.endRow }
      : null;

    const previous = this.#lastDrawn;
    const comparable =
      previous &&
      previous.cols === f.cols &&
      previous.rows === f.rows &&
      previous.bg === f.bg &&
      previous.fg === f.fg
        ? previous
        : null;
    for (let row = 0; row < f.rows; row++)
      if (!this.#canSkipRow(comparable, f, row, currCompositionRows))
        this.#drawRow(f, row);
    if (!this.hideCursor && !compositionPlan) this.#drawCursor(f);
    if (this.hoverLink) this.#drawHoverLink(f, this.hoverLink);
    if (this.selection) this.#drawSelection(f, this.selection);
    if (compositionAnchor && compositionPlan)
      this.#drawComposition(f, compositionAnchor, compositionPlan);
    this.#dirtyRows.clear();
    this.#lastDrawn = f;
    this.#lastSelection = this.selection ? { ...this.selection } : null;
    this.#lastHoverLink = this.hoverLink ? { ...this.hoverLink } : null;
    this.#lastCompositionRows = currCompositionRows;
  }

  #drawHoverLink(f: Frame, selection: Selection) {
    this.#setFillStyle(HOVER_LINK_COLOR);
    for (
      let row = Math.max(0, selection.startRow);
      row <= Math.min(selection.endRow, f.rows - 1);
      row++
    ) {
      const from = row === selection.startRow ? selection.startCol : 0;
      const to =
        row === selection.endRow
          ? Math.min(selection.endCol, f.cols - 1)
          : f.cols - 1;
      if (to >= from)
        this.#ctx.fillRect(
          from * this.cellW,
          (row + 1) * this.cellH - 1,
          (to - from + 1) * this.cellW,
          1,
        );
    }
  }

  #drawSelection(f: Frame, selection: Selection) {
    this.#setFillStyle(SELECTION_FILL);
    for (
      let row = Math.max(0, selection.startRow);
      row <= Math.min(selection.endRow, f.rows - 1);
      row++
    ) {
      const from = row === selection.startRow ? selection.startCol : 0;
      const to =
        row === selection.endRow
          ? Math.min(selection.endCol, f.cols - 1)
          : f.cols - 1;
      if (to >= from)
        this.#ctx.fillRect(
          from * this.cellW,
          row * this.cellH,
          (to - from + 1) * this.cellW,
          this.cellH,
        );
    }
  }

  #drawRow(f: Frame, row: number) {
    const ctx = this.#ctx;
    const { cellW, cellH } = this;
    const baseline = this.#baseline;
    const isMonospace = this.#isMonospace;
    const top = row * cellH;
    const cols = f.cols;
    const words = f.words;
    const rowBase = HEADER_WORDS + row * cols * CELL_WORDS;

    this.#setFillStyle(this.#colorCss(f.bg));
    ctx.fillRect(0, top, cols * cellW, cellH);

    // Pass 1: merge consecutive cells sharing the same non-default background or search highlight.
    let bgRunStart = -1;
    let bgRunEnd = -1;
    let bgRunStyle = "";
    for (let col = 0; col < cols; col++) {
      const base = rowBase + col * CELL_WORDS;
      const attrs = words[base + CellWord.attrs]!;
      const selected = (attrs & SELECTED) !== 0;
      let cellBg = colorOf(words[base + CellWord.background]!) ?? f.bg;
      if (attrs & ATTR.inverse)
        cellBg = colorOf(words[base + CellWord.foreground]!) ?? f.fg;
      if (cellBg === f.bg && !selected) {
        if (bgRunStart >= 0) {
          this.#setFillStyle(bgRunStyle);
          ctx.fillRect(
            bgRunStart * cellW,
            top,
            (bgRunEnd - bgRunStart) * cellW,
            cellH,
          );
          bgRunStart = -1;
        }
        continue;
      }
      const style = selected ? SEARCH_MATCH_FILL : this.#colorCss(cellBg);
      const span = widthOf(attrs) === WIDE.wide ? 2 : 1;
      if (bgRunStart >= 0 && bgRunStyle === style && bgRunEnd === col) {
        bgRunEnd = col + span;
      } else {
        if (bgRunStart >= 0) {
          this.#setFillStyle(bgRunStyle);
          ctx.fillRect(
            bgRunStart * cellW,
            top,
            (bgRunEnd - bgRunStart) * cellW,
            cellH,
          );
        }
        bgRunStart = col;
        bgRunEnd = col + span;
        bgRunStyle = style;
      }
    }
    if (bgRunStart >= 0) {
      this.#setFillStyle(bgRunStyle);
      ctx.fillRect(
        bgRunStart * cellW,
        top,
        (bgRunEnd - bgRunStart) * cellW,
        cellH,
      );
    }

    // Pass 2: foreground glyphs (batch monospace ASCII runs into a single fillText).
    let runText = "";
    let runStartCol = 0;
    let runFg = 0;
    let runFaint = false;
    let runFontIdx = 0;
    const flushRun = () => {
      if (!runText) return;
      this.#setFillStyle(this.#colorCss(runFg, runFaint));
      this.#setFont(runFontIdx);
      ctx.fillText(runText, runStartCol * cellW, top + baseline);
      runText = "";
    };

    for (let col = 0; col < cols; col++) {
      const base = rowBase + col * CELL_WORDS;
      const attrs = words[base + CellWord.attrs]!;
      if (isSpacer(attrs) || attrs & ATTR.invisible) {
        flushRun();
        continue;
      }
      const text = words[base + CellWord.text]!;
      const underline = underlineOf(attrs);
      const strike = attrs & ATTR.strike;
      const overline = attrs & ATTR.overline;
      if (!text && !underline && !strike && !overline) {
        if (runText) runText += " ";
        continue;
      }

      const fg =
        attrs & ATTR.inverse
          ? (colorOf(words[base + CellWord.background]!) ?? f.bg)
          : (colorOf(words[base + CellWord.foreground]!) ?? f.fg);
      const wide = widthOf(attrs) === WIDE.wide;
      const faint = (attrs & ATTR.faint) !== 0;
      const fontIdx = fontIndexFor(attrs);

      if (
        isMonospace &&
        !wide &&
        !underline &&
        !strike &&
        !overline &&
        !(text & TEXT_POOL) &&
        text >= 0x20 &&
        text <= 0x7e
      ) {
        if (text === 0x20 && !runText) continue;
        if (
          runText &&
          runFg === fg &&
          runFaint === faint &&
          runFontIdx === fontIdx
        ) {
          runText += String.fromCharCode(text);
        } else {
          flushRun();
          runText = String.fromCharCode(text);
          runStartCol = col;
          runFg = fg;
          runFaint = faint;
          runFontIdx = fontIdx;
        }
        continue;
      }

      flushRun();
      const left = col * cellW;
      const width = wide ? cellW * 2 : cellW;
      this.#setFillStyle(this.#colorCss(fg, faint));
      if (isIcon(text)) {
        const nextText = words[base + CELL_WORDS + CellWord.text]!;
        const nextCellIsBlank =
          col + 1 < cols && (nextText === 0 || nextText === 0x20);
        this.#drawIcon(text, fontIdx, left, top, width, nextCellIsBlank);
      } else if (text)
        this.#drawGlyphWord(words, text, fontIdx, left, top, width);
      if (underline) this.#drawUnderline(underline, left, top, width);
      if (overline) ctx.fillRect(left, top, width, 1);
      if (strike) ctx.fillRect(left, top + Math.round(cellH / 2), width, 1);
    }
    flushRun();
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
      for (let x = 0; x <= width; x += 2)
        ctx.lineTo(left + x, midY + Math.sin((x / 3) * Math.PI) * 1.2);
    } else {
      ctx.setLineDash(style === UNDERLINE.dotted ? [1, 2] : [4, 2]);
      ctx.moveTo(left, y + 0.5);
      ctx.lineTo(left + width, y + 0.5);
    }
    ctx.stroke();
    ctx.restore();
    this.#currentFontIdx = -1;
    this.#lastFillStyle = "";
  }

  #drawTextInCell(
    text: string,
    codePoint: number,
    fontIdx: number,
    left: number,
    top: number,
    width: number,
  ) {
    const ctx = this.#ctx;
    if (this.#isMonospace && codePoint >= 0x20 && codePoint <= 0x7e) {
      this.#setFont(fontIdx);
      ctx.fillText(text, left, top + this.#baseline);
      return;
    }
    const measured = this.#measureGlyph(text, codePoint, fontIdx);
    this.#setFont(fontIdx);
    if (measured <= width * SQUEEZE_WIDER_THAN) {
      ctx.fillText(text, left + (width - measured) / 2, top + this.#baseline);
      return;
    }
    ctx.save();
    ctx.translate(left, top + this.#baseline);
    ctx.scale(width / measured, 1);
    ctx.fillText(text, 0, 0);
    ctx.restore();
    this.#currentFontIdx = -1;
    this.#lastFillStyle = "";
  }

  #drawIcon(
    codePoint: number,
    fontIdx: number,
    left: number,
    top: number,
    width: number,
    nextCellIsBlank: boolean,
  ) {
    const ctx = this.#ctx;
    const text = String.fromCodePoint(codePoint);
    const measured = this.#measureGlyph(text, codePoint, fontIdx);
    if (measured <= 0) return;
    const { scale, offset } = placeIcon(measured, width, nextCellIsBlank);
    const aboveBaseline = this.fontSize * ICON_CENTER_ABOVE_BASELINE;
    this.#setFont(fontIdx);
    ctx.save();
    ctx.translate(left + offset, top + this.#baseline - aboveBaseline);
    ctx.scale(scale, scale);
    ctx.fillText(text, 0, aboveBaseline);
    ctx.restore();
  }

  #drawGlyphWord(
    words: Uint32Array,
    textWord: number,
    fontIdx: number,
    left: number,
    top: number,
    width: number,
  ) {
    const text = cellText(words, textWord);
    if (
      text.length === 1 &&
      drawBoxGlyphAt(this.#ctx, text, left, top, width, this.cellH)
    )
      return;
    const codePoint = textWord & TEXT_POOL ? -1 : textWord;
    if (isIcon(codePoint)) {
      this.#drawIcon(codePoint, fontIdx, left, top, width, false);
      return;
    }
    this.#drawTextInCell(text, codePoint, fontIdx, left, top, width);
  }

  #drawComposition(f: Frame, anchor: CompositionAnchor, plan: CompositionPlan) {
    const ctx = this.#ctx;
    const { cellW, cellH } = this;
    const bgCss = this.#colorCss(anchor.bg);

    if (anchor.clearPlaceholderEndRow !== null) {
      this.#setFillStyle(bgCss);
      for (let row = anchor.row; row <= anchor.clearPlaceholderEndRow; row++) {
        const fromCol = row === anchor.row ? anchor.col : anchor.leftBound;
        for (let col = fromCol; col < anchor.rightBound; col++) {
          const base = cellBase(f, col, row);
          const attrs = f.words[base + CellWord.attrs]!;
          if (isSpacer(attrs)) continue;
          const fg = colorOf(f.words[base + CellWord.foreground]!) ?? f.fg;
          const isPlaceholder =
            (attrs & ATTR.faint) !== 0 ||
            (anchor.placeholderFg !== null && fg === anchor.placeholderFg);
          if (!isPlaceholder) continue;
          const span = widthOf(attrs) === WIDE.wide ? 2 : 1;
          ctx.fillRect(col * cellW, row * cellH, span * cellW, cellH);
        }
      }
    }

    const underlineH = Math.max(1.5, Math.round(cellH * 0.09));
    for (const span of plan.rowSpans) {
      const left = span.startCol * cellW;
      const top = span.row * cellH;
      const width = (span.endCol - span.startCol) * cellW;
      this.#setFillStyle(bgCss);
      ctx.fillRect(left, top, width, cellH);
      this.#setFillStyle(COMPOSITION_FILL);
      ctx.fillRect(left, top, width, cellH);
      this.#setFillStyle(COMPOSITION_UNDERLINE);
      ctx.fillRect(left, top + cellH - underlineH, width, underlineH);
    }

    this.#setFillStyle(this.#colorCss(anchor.fg));
    for (const glyph of plan.glyphs) {
      const codePoint =
        glyph.text.length === 1 ? (glyph.text.codePointAt(0) ?? -1) : -1;
      this.#drawTextInCell(
        glyph.text,
        codePoint,
        0,
        glyph.col * cellW,
        glyph.row * cellH,
        glyph.span * cellW,
      );
      this.#setFillStyle(this.#colorCss(anchor.fg));
    }

    if (plan.caretRow < f.rows) {
      const caretX =
        plan.caretCol < f.cols
          ? plan.caretCol * cellW
          : Math.max(0, f.cols * cellW - 2);
      this.#setFillStyle(this.#colorCss(f.cursor.color ?? f.fg));
      ctx.fillRect(caretX, plan.caretRow * cellH, 2, cellH);
    }
  }

  #drawCursor(f: Frame) {
    const { cursor } = f;
    if (!cursor.visible || cursor.y >= f.rows || cursor.x >= f.cols) return;
    const ctx = this.#ctx;
    const { cellW, cellH } = this;
    const base = cellBase(f, cursor.x, cursor.y);
    const textWord = f.words[base + CellWord.text]!;
    const attrs = f.words[base + CellWord.attrs]!;
    const width = widthOf(attrs) === WIDE.wide ? cellW * 2 : cellW;
    const x = cursor.x * cellW;
    const y = cursor.y * cellH;
    const color = this.#colorCss(cursor.color ?? f.fg);
    const style =
      !this.focused && cursor.style === CursorStyle.block
        ? CursorStyle.hollow
        : cursor.style;
    this.#setFillStyle(color);
    ctx.strokeStyle = color;
    if (style === CursorStyle.bar) return ctx.fillRect(x, y, 2, cellH);
    if (style === CursorStyle.underline)
      return ctx.fillRect(x, y + cellH - 2, width, 2);
    if (style === CursorStyle.hollow) {
      ctx.lineWidth = 1;
      return ctx.strokeRect(x + 0.5, y + 0.5, width - 1, cellH - 1);
    }
    ctx.fillRect(x, y, width, cellH);
    if (!textWord) return;
    this.#setFillStyle(this.#colorCss(f.bg));
    this.#drawGlyphWord(f.words, textWord, fontIndexFor(attrs), x, y, width);
  }
}
