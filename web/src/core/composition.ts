import {
  ATTR,
  CellWord,
  WIDE,
  cellBase,
  cellText,
  colorOf,
  frameLines,
  isSpacer,
  widthOf,
  type Frame,
} from "../vt";
import { findPromptInputBoxDetails } from "./input-box";

export type CompositionInputUpdate = {
  inputType: string;
  data: string | null | undefined;
  fieldValue: string;
  sentinel: string;
};

export type CompositionAnchor = {
  col: number;
  row: number;
  leftBound: number;
  rightBound: number;
  bg: number;
  fg: number;
  clearPlaceholderEndRow: number | null;
  placeholderFg: number | null;
};

export type CompositionGlyph = {
  text: string;
  col: number;
  row: number;
  span: 1 | 2;
};

export type CompositionRowSpan = {
  row: number;
  startCol: number;
  endCol: number;
};

export type CompositionPlan = {
  glyphs: CompositionGlyph[];
  rowSpans: CompositionRowSpan[];
  caretCol: number;
  caretRow: number;
  startRow: number;
  endRow: number;
};

export type ResolveCompositionAnchorOptions = {
  allowHardwareCursor?: boolean;
};

type DetectedBox = {
  contentTopRow: number;
  contentBottomRow: number;
  placeholderFg: number | null;
  bandBg: number | null;
};

type RowBounds = {
  leftBound: number;
  rightBound: number;
};

const MAX_FOOTER_ROWS = 8;
const MAX_BAND_ROWS = 16;
const PROMPT_CHAR = /^[❯>›!#]$/;
const PROMPT_PREFIX = /^[❯>›]|^[!#](?:\s|$)/;
const NUMBERED_CHOICE = /^(?:[❯>›•*]\s*)?\d+\.\s/;
const PROMPTED_NUMBERED_CHOICE = /^[❯>›]\s*\d+\.\s/;
const BOX_SIDE_CHAR = /^[│┃║]$/;

const graphemeSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

function stripSentinel(value: string, sentinel: string): string {
  return value.startsWith(sentinel) ? value.slice(sentinel.length) : value;
}

export function extractCompositionFromInput({
  inputType,
  data,
  fieldValue,
  sentinel,
}: CompositionInputUpdate): string {
  if (inputType === "insertCompositionText" && typeof data === "string") {
    return data;
  }
  if (inputType === "deleteCompositionText") {
    return stripSentinel(fieldValue, sentinel);
  }
  if (typeof data === "string") {
    return data;
  }
  return stripSentinel(fieldValue, sentinel);
}

export function splitGraphemes(text: string): string[] {
  if (!text) return [];
  if (graphemeSegmenter) {
    return Array.from(graphemeSegmenter.segment(text), (part) => part.segment);
  }
  return Array.from(text);
}

function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x231a ||
    cp === 0x231b ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x23e9 && cp <= 0x23ec) ||
    cp === 0x23f0 ||
    cp === 0x23f3 ||
    (cp >= 0x25fd && cp <= 0x25fe) ||
    cp === 0x2614 ||
    cp === 0x2615 ||
    (cp >= 0x2648 && cp <= 0x2653) ||
    cp === 0x267f ||
    cp === 0x2693 ||
    cp === 0x26a1 ||
    cp === 0x26aa ||
    cp === 0x26ab ||
    cp === 0x26bd ||
    cp === 0x26be ||
    cp === 0x26c4 ||
    cp === 0x26c5 ||
    cp === 0x26ce ||
    cp === 0x26d4 ||
    cp === 0x26ea ||
    cp === 0x26f2 ||
    cp === 0x26f3 ||
    cp === 0x26f5 ||
    cp === 0x26fa ||
    cp === 0x26fd ||
    cp === 0x2705 ||
    (cp >= 0x270a && cp <= 0x270b) ||
    cp === 0x2728 ||
    cp === 0x274c ||
    cp === 0x274e ||
    (cp >= 0x2753 && cp <= 0x2755) ||
    cp === 0x2757 ||
    (cp >= 0x2795 && cp <= 0x2797) ||
    cp === 0x27b0 ||
    cp === 0x27bf ||
    (cp >= 0x2b1b && cp <= 0x2b1c) ||
    cp === 0x2b50 ||
    cp === 0x2b55 ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3040 && cp <= 0x309f) ||
    (cp >= 0x30a0 && cp <= 0x30ff) ||
    (cp >= 0x3100 && cp <= 0x3247) ||
    (cp >= 0x3250 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0xa4cf) ||
    (cp >= 0xa960 && cp <= 0xa97f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x16fe0 && cp <= 0x16fe4) ||
    (cp >= 0x17000 && cp <= 0x187f7) ||
    (cp >= 0x1f004 && cp <= 0x1f004) ||
    (cp >= 0x1f0cf && cp <= 0x1f0cf) ||
    (cp >= 0x1f18e && cp <= 0x1f18e) ||
    (cp >= 0x1f191 && cp <= 0x1f19a) ||
    (cp >= 0x1f200 && cp <= 0x1f251) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f680 && cp <= 0x1f6ff) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x1fa70 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x2fffd) ||
    (cp >= 0x30000 && cp <= 0x3fffd)
  );
}

export function graphemeCellSpan(grapheme: string): 1 | 2 {
  const cp = grapheme.codePointAt(0);
  if (cp === undefined) return 1;
  if (isWideCodePoint(cp)) return 2;
  if (grapheme.includes("\uFE0F") || grapheme.includes("\u200D")) return 2;
  return 1;
}

function readCell(frame: Frame, col: number, row: number) {
  const base = cellBase(frame, col, row);
  const textWord = frame.words[base + CellWord.text]!;
  const attrs = frame.words[base + CellWord.attrs]!;
  const fg = colorOf(frame.words[base + CellWord.foreground]!) ?? frame.fg;
  const bg = colorOf(frame.words[base + CellWord.background]!) ?? frame.bg;
  return {
    textWord,
    text: textWord ? cellText(frame.words, textWord) : "",
    attrs,
    fg,
    bg,
    rawBg: colorOf(frame.words[base + CellWord.background]!),
    span: widthOf(attrs) === WIDE.wide ? 2 : 1,
  };
}

function isBlankText(text: string): boolean {
  return text === "" || text === " " || text === "\u00a0";
}

function isPlaceholderCell(
  attrs: number,
  fg: number,
  placeholderFg: number | null,
): boolean {
  return (
    (attrs & ATTR.faint) !== 0 ||
    (placeholderFg !== null && fg === placeholderFg)
  );
}

function firstRuleFg(frame: Frame, row: number): number | null {
  for (let col = 0; col < frame.cols; col++) {
    const cell = readCell(frame, col, row);
    if (isSpacer(cell.attrs) || isBlankText(cell.text)) continue;
    return colorOf(
      frame.words[cellBase(frame, col, row) + CellWord.foreground]!,
    );
  }
  return null;
}

function dominantBandBg(frame: Frame, row: number): number | null {
  if (frame.cols <= 0) return null;
  const counts = new Map<number, number>();
  for (let col = 0; col < frame.cols; col++) {
    const bg = colorOf(
      frame.words[cellBase(frame, col, row) + CellWord.background]!,
    );
    if (bg === null || bg === frame.bg) continue;
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }
  let bestBg: number | null = null;
  let bestCount = 0;
  for (const [bg, count] of counts) {
    if (count > bestCount) {
      bestBg = bg;
      bestCount = count;
    }
  }
  return bestBg !== null && bestCount > frame.cols / 2 ? bestBg : null;
}

function isChoiceMenu(nonEmptyLines: readonly string[]): boolean {
  if (nonEmptyLines.length === 0) return false;
  if (NUMBERED_CHOICE.test(nonEmptyLines[0]!)) return true;
  return nonEmptyLines.some((line) => PROMPTED_NUMBERED_CHOICE.test(line));
}

function detectBackgroundBandBox(
  frame: Frame,
  lines: readonly string[],
): DetectedBox | null {
  let lastNonEmpty = -1;
  for (let row = lines.length - 1; row >= 0; row--) {
    if (lines[row]!.trim().length > 0) {
      lastNonEmpty = row;
      break;
    }
  }
  if (lastNonEmpty < 0) return null;
  const bottomLimit = Math.max(0, lastNonEmpty - MAX_FOOTER_ROWS);
  for (let bottomRow = lastNonEmpty; bottomRow >= bottomLimit; bottomRow--) {
    const bandBg = dominantBandBg(frame, bottomRow);
    if (bandBg === null) continue;
    let topRow = bottomRow;
    while (
      topRow > 0 &&
      bottomRow - topRow + 1 < MAX_BAND_ROWS &&
      dominantBandBg(frame, topRow - 1) === bandBg
    ) {
      topRow -= 1;
    }
    const nonEmpty = lines
      .slice(topRow, bottomRow + 1)
      .map((line) => line.trimStart())
      .filter((line) => line.trim().length > 0);
    if (
      nonEmpty.length > 0 &&
      !isChoiceMenu(nonEmpty) &&
      nonEmpty.some((line) => PROMPT_PREFIX.test(line))
    ) {
      return {
        contentTopRow: topRow,
        contentBottomRow: bottomRow,
        placeholderFg: null,
        bandBg,
      };
    }
    bottomRow = topRow;
  }
  return null;
}

function detectInputBox(frame: Frame): DetectedBox | null {
  const lines = frameLines(frame);
  const details = findPromptInputBoxDetails(lines, {
    cols: frame.cols,
    cursor: { visible: frame.cursor.visible, row: frame.cursor.y },
  });
  if (details) {
    const ruleFg = firstRuleFg(frame, details.topRow);
    return {
      contentTopRow: details.contentTopRow,
      contentBottomRow: details.contentBottomRow,
      placeholderFg: ruleFg !== null && ruleFg !== frame.fg ? ruleFg : null,
      bandBg: null,
    };
  }
  return detectBackgroundBandBox(frame, lines);
}

function rowBounds(frame: Frame, row: number): RowBounds {
  let first = -1;
  let last = -1;
  for (let col = 0; col < frame.cols; col++) {
    const cell = readCell(frame, col, row);
    if (isSpacer(cell.attrs) || isBlankText(cell.text)) continue;
    if (first < 0) first = col;
    last = col;
  }
  if (
    first >= 0 &&
    last > first &&
    BOX_SIDE_CHAR.test(readCell(frame, first, row).text) &&
    BOX_SIDE_CHAR.test(readCell(frame, last, row).text)
  ) {
    return { leftBound: first + 1, rightBound: last };
  }
  return { leftBound: 0, rightBound: frame.cols };
}

function findSinglePseudoCursor(
  frame: Frame,
  box: DetectedBox,
): { col: number; row: number } | null {
  let found: { col: number; row: number } | null = null;
  for (let row = box.contentTopRow; row <= box.contentBottomRow; row++) {
    const { leftBound, rightBound } = rowBounds(frame, row);
    let col = leftBound;
    while (col < rightBound) {
      const cell = readCell(frame, col, row);
      if (isSpacer(cell.attrs) || (cell.attrs & ATTR.inverse) === 0) {
        col += 1;
        continue;
      }
      const startCol = col;
      let runWidth = 0;
      while (col < rightBound) {
        const cur = readCell(frame, col, row);
        if (!isSpacer(cur.attrs) && (cur.attrs & ATTR.inverse) === 0) break;
        if (!isSpacer(cur.attrs)) runWidth += cur.span;
        col += 1;
      }
      if (runWidth < 1 || runWidth > 2 || found !== null) return null;
      found = { col: startCol, row };
    }
  }
  return found;
}

function hasOnlyPlaceholderAfter(
  frame: Frame,
  box: DetectedBox,
  startCol: number,
  startRow: number,
): boolean {
  let sawPlaceholder = false;
  for (let row = startRow; row <= box.contentBottomRow; row++) {
    const { leftBound, rightBound } = rowBounds(frame, row);
    const fromCol = row === startRow ? startCol : leftBound;
    for (let col = fromCol; col < rightBound; col++) {
      const cell = readCell(frame, col, row);
      if (isSpacer(cell.attrs) || isBlankText(cell.text)) continue;
      if (isPlaceholderCell(cell.attrs, cell.fg, box.placeholderFg)) {
        sawPlaceholder = true;
      } else {
        return false;
      }
    }
  }
  return sawPlaceholder;
}

function findTextEndInBox(
  frame: Frame,
  box: DetectedBox,
): { col: number; row: number } | null {
  for (let row = box.contentBottomRow; row >= box.contentTopRow; row--) {
    const { leftBound, rightBound } = rowBounds(frame, row);
    let firstNonBlankCol = -1;
    let firstNonBlankText = "";
    let lastNormalCol = -1;
    let lastNormalSpan = 1;
    for (let col = leftBound; col < rightBound; col++) {
      const cell = readCell(frame, col, row);
      if (isSpacer(cell.attrs) || isBlankText(cell.text)) continue;
      if (firstNonBlankCol < 0) {
        firstNonBlankCol = col;
        firstNonBlankText = cell.text;
      }
      if (!isPlaceholderCell(cell.attrs, cell.fg, box.placeholderFg)) {
        lastNormalCol = col;
        lastNormalSpan = cell.span;
      }
    }
    if (lastNormalCol < 0) continue;
    if (
      firstNonBlankCol === lastNormalCol &&
      PROMPT_CHAR.test(firstNonBlankText)
    ) {
      return {
        col: Math.min(
          firstNonBlankCol + 2,
          Math.max(leftBound, rightBound - 1),
        ),
        row,
      };
    }
    const nextCol = lastNormalCol + lastNormalSpan;
    if (nextCol >= rightBound) {
      if (row + 1 <= box.contentBottomRow) {
        return { col: rowBounds(frame, row + 1).leftBound, row: row + 1 };
      }
      return { col: Math.max(leftBound, rightBound - 1), row };
    }
    return { col: nextCol, row };
  }
  return null;
}

function anchorBackground(
  frame: Frame,
  row: number,
  col: number,
  box: DetectedBox | null,
): number {
  const cell = readCell(frame, col, row);
  if (cell.rawBg !== null) return cell.rawBg;
  if (box?.bandBg !== null && box?.bandBg !== undefined) return box.bandBg;
  return frame.bg;
}

export function resolveCompositionAnchor(
  frame: Frame,
  options: ResolveCompositionAnchorOptions = {},
): CompositionAnchor | null {
  if (frame.cols <= 0 || frame.rows <= 0) return null;
  const box = detectInputBox(frame);
  const allowHardwareCursor = options.allowHardwareCursor !== false;

  if (
    allowHardwareCursor &&
    frame.cursor.visible &&
    frame.cursor.x < frame.cols &&
    frame.cursor.y < frame.rows
  ) {
    const { x: col, y: row } = frame.cursor;
    const inBox =
      box !== null && row >= box.contentTopRow && row <= box.contentBottomRow;
    const bounds = inBox
      ? rowBounds(frame, row)
      : { leftBound: 0, rightBound: frame.cols };
    const clearPlaceholderEndRow =
      inBox && box !== null && hasOnlyPlaceholderAfter(frame, box, col, row)
        ? box.contentBottomRow
        : null;
    return {
      col,
      row,
      leftBound: bounds.leftBound,
      rightBound: bounds.rightBound,
      bg: anchorBackground(frame, row, col, inBox ? box : null),
      fg: frame.fg,
      clearPlaceholderEndRow,
      placeholderFg: inBox && box !== null ? box.placeholderFg : null,
    };
  }

  if (!box) return null;
  const pos =
    findSinglePseudoCursor(frame, box) ?? findTextEndInBox(frame, box);
  if (!pos) return null;
  const bounds = rowBounds(frame, pos.row);
  const clearPlaceholderEndRow = hasOnlyPlaceholderAfter(
    frame,
    box,
    pos.col,
    pos.row,
  )
    ? box.contentBottomRow
    : null;
  return {
    col: pos.col,
    row: pos.row,
    leftBound: bounds.leftBound,
    rightBound: bounds.rightBound,
    bg: anchorBackground(frame, pos.row, pos.col, box),
    fg: frame.fg,
    clearPlaceholderEndRow,
    placeholderFg: box.placeholderFg,
  };
}

export function layoutCompositionCells(
  text: string,
  anchor: CompositionAnchor,
  totalRows: number,
): CompositionPlan {
  const glyphs: CompositionGlyph[] = [];
  const rowSpans: CompositionRowSpan[] = [];
  let row = anchor.row;
  let col = anchor.col;
  let currentSpan: CompositionRowSpan | null = null;

  for (const grapheme of splitGraphemes(text)) {
    const span = graphemeCellSpan(grapheme);
    if (col + span > anchor.rightBound) {
      if (row + 1 >= totalRows) break;
      row += 1;
      col = anchor.leftBound;
      currentSpan = null;
    }
    glyphs.push({ text: grapheme, col, row, span });
    if (currentSpan && currentSpan.row === row) {
      currentSpan.endCol = col + span;
    } else {
      currentSpan = { row, startCol: col, endCol: col + span };
      rowSpans.push(currentSpan);
    }
    col += span;
  }

  const endRow = Math.max(
    anchor.row,
    row,
    anchor.clearPlaceholderEndRow ?? anchor.row,
  );
  return {
    glyphs,
    rowSpans,
    caretCol: col,
    caretRow: row,
    startRow: anchor.row,
    endRow,
  };
}
