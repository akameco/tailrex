import type { ToolId } from "./tool-icon";

export const TAP_TO_IME_TOOLS: ReadonlySet<ToolId> = new Set<ToolId>([
  "claude",
  "antigravity",
]);

export const isTapToImeTool = (tool: ToolId): boolean =>
  TAP_TO_IME_TOOLS.has(tool);

export type InputBoxRows = {
  topRow: number;
  bottomRow: number;
};

export type InputBoxDetails = InputBoxRows & {
  contentTopRow: number;
  contentBottomRow: number;
};

export type InputBoxCursor = {
  visible: boolean;
  row: number;
};

export type FindPromptInputBoxOptions = {
  cols?: number;
  cursor?: InputBoxCursor;
};

const SHELL_PROMPT_ROWS_ABOVE_CURSOR = 2;

export function shellInputTopRow(
  cursor: InputBoxCursor,
  alternateScreen: boolean,
): number | null {
  if (!cursor.visible || alternateScreen) return null;
  return Math.max(0, cursor.row - SHELL_PROMPT_ROWS_ABOVE_CURSOR);
}

const MAX_FOOTER_ROWS = 8;
const MAX_INPUT_CONTENT_ROWS = 16;

const RULE_CHARS = "─━═┄┅┈┉";
const PURE_RULE_LINE = new RegExp(`^[${RULE_CHARS}]+$`);
const BOX_TOP_RULE_LINE = new RegExp(`^[╭┌┏╔][${RULE_CHARS}]+[╮┐┓╗]$`);
const BOX_BOTTOM_RULE_LINE = new RegExp(`^[╰└┗╚][${RULE_CHARS}]+[╯┘┛╝]$`);
const LABELED_RULE_LINE = new RegExp(
  `^[${RULE_CHARS}]{3,}[^${RULE_CHARS}]{1,32}[${RULE_CHARS}]{3,}$`,
);
const RULE_CHAR_GLOBAL = new RegExp(`[${RULE_CHARS}]`, "g");
const BOX_SIDE_LINE = /^[│┃║](.*)[│┃║]$/;
const PROMPT_PREFIX = /^[❯>›]|^[!#](?:\s|$)/;
const NUMBERED_CHOICE = /^(?:[❯>›•*]\s*)?\d+\.\s/;
const PROMPTED_NUMBERED_CHOICE = /^[❯>›]\s*\d+\.\s/;

function minRuleWidth(cols?: number): number {
  return cols === undefined ? 8 : Math.min(8, Math.max(4, cols - 2));
}

function countRuleChars(line: string): number {
  return line.match(RULE_CHAR_GLOBAL)?.length ?? 0;
}

function isRuleLine(
  line: string,
  boxEdgePattern: RegExp,
  minWidth: number,
): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (PURE_RULE_LINE.test(trimmed)) return trimmed.length >= minWidth;
  if (boxEdgePattern.test(trimmed)) return trimmed.length >= minWidth;
  if (LABELED_RULE_LINE.test(trimmed))
    return countRuleChars(trimmed) >= minWidth;
  return false;
}

function isTopRuleLine(line: string, minWidth: number): boolean {
  return isRuleLine(line, BOX_TOP_RULE_LINE, minWidth);
}

function isBottomRuleLine(line: string, minWidth: number): boolean {
  return isRuleLine(line, BOX_BOTTOM_RULE_LINE, minWidth);
}

function stripBoxSides(line: string): string {
  const trimmed = line.trim();
  const match = BOX_SIDE_LINE.exec(trimmed);
  return match ? match[1]! : line;
}

function findLastNonEmptyRow(lines: readonly string[]): number {
  for (let row = lines.length - 1; row >= 0; row--) {
    if (lines[row]!.trim().length > 0) return row;
  }
  return -1;
}

function isChoiceMenu(nonEmptyLines: readonly string[]): boolean {
  if (NUMBERED_CHOICE.test(nonEmptyLines[0]!)) return true;
  return nonEmptyLines.some((line) => PROMPTED_NUMBERED_CHOICE.test(line));
}

function isInputContent(
  lines: readonly string[],
  contentStart: number,
  contentEnd: number,
  cursor: InputBoxCursor | undefined,
): boolean {
  const nonEmpty = lines
    .slice(contentStart, contentEnd + 1)
    .map((line) => stripBoxSides(line).trimStart())
    .filter((line) => line.trim().length > 0);
  if (nonEmpty.length === 0) return false;
  if (isChoiceMenu(nonEmpty)) return false;
  if (nonEmpty.some((line) => PROMPT_PREFIX.test(line))) return true;
  return (
    cursor?.visible === true &&
    cursor.row >= contentStart &&
    cursor.row <= contentEnd
  );
}

export function findPromptInputBoxDetails(
  lines: readonly string[],
  options: FindPromptInputBoxOptions = {},
): InputBoxDetails | null {
  const lastNonEmpty = findLastNonEmptyRow(lines);
  if (lastNonEmpty < 0) return null;

  const minWidth = minRuleWidth(options.cols);
  const bottomLimit = Math.max(0, lastNonEmpty - MAX_FOOTER_ROWS);

  for (let bottomEnd = lastNonEmpty; bottomEnd >= bottomLimit; bottomEnd--) {
    if (!isBottomRuleLine(lines[bottomEnd]!, minWidth)) continue;

    let bottomStart = bottomEnd;
    while (
      bottomStart > 0 &&
      isBottomRuleLine(lines[bottomStart - 1]!, minWidth)
    )
      bottomStart -= 1;

    const topLimit = Math.max(0, bottomStart - 1 - MAX_INPUT_CONTENT_ROWS);
    for (let topEnd = bottomStart - 1; topEnd >= topLimit; topEnd--) {
      if (!isTopRuleLine(lines[topEnd]!, minWidth)) continue;

      let topStart = topEnd;
      while (topStart > 0 && isTopRuleLine(lines[topStart - 1]!, minWidth))
        topStart -= 1;

      const contentStart = topEnd + 1;
      const contentEnd = bottomStart - 1;
      if (contentStart > contentEnd) {
        topEnd = topStart;
        continue;
      }

      if (isInputContent(lines, contentStart, contentEnd, options.cursor))
        return {
          topRow: topStart,
          bottomRow: bottomEnd,
          contentTopRow: contentStart,
          contentBottomRow: contentEnd,
        };
      break;
    }

    bottomEnd = bottomStart;
  }

  return null;
}

export function findPromptInputBox(
  lines: readonly string[],
  options: FindPromptInputBoxOptions = {},
): InputBoxRows | null {
  const details = findPromptInputBoxDetails(lines, options);
  return details
    ? { topRow: details.topRow, bottomRow: details.bottomRow }
    : null;
}

export function isRowInPromptInputBox(
  lines: readonly string[],
  row: number,
  options: FindPromptInputBoxOptions = {},
): boolean {
  const box = findPromptInputBox(lines, options);
  return box !== null && row >= box.topRow && row <= box.bottomRow;
}
