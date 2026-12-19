import { isGeneratedWindowLabel } from "../web/src/core/names";

const DEFAULT_TITLE_MAX_CHARS = 80;
const DEFAULT_SNIPPET_MAX_CHARS = 180;
const MAX_TAIL_LINES = 120;
const CHROME_SEARCH_LINES = 12;
const MAX_INPUT_BOX_SPAN = 5;
const DONE_SUMMARY_SEARCH_LINES = 15;
const SHORT_PARAGRAPH_THRESHOLD = 60;
const MAX_BLOCKED_LINES_AFTER_RULE = 10;
const MAX_BLOCKED_LINES = 8;
const MAX_BLOCKED_PARAGRAPHS = 3;

const PROGRAM_DISPLAY_NAMES: Record<string, string> = {
  claude: "Claude Code",
  "claude-code": "Claude Code",
  claudecode: "Claude Code",
  antigravity: "Antigravity",
  agy: "Antigravity",
  "antigravity-cli": "Antigravity",
  codex: "Codex",
  "openai-codex": "Codex",
  gemini: "Gemini",
  "gemini-cli": "Gemini",
  opencode: "OpenCode",
  cursor: "Cursor",
  "cursor-agent": "Cursor",
  copilot: "Copilot",
  "gh-copilot": "Copilot",
  "github-copilot": "Copilot",
  aider: "Aider",
  amp: "Amp",
  ampcode: "Amp",
};

const LEADING_STATUS_MARKERS = /^[✳✻✽✶✢·•●⏺⏳✓✔⚠\u2800-\u28ff\s]+/;
export const GENERIC_BLOCK_LABELS = /^(shell|zsh|bash|fish|sh)$/i;
const RULE_LINE = /^[─━═\-=_┄┅┈┉]+$/;
const PROMPT_LINE = /^[❯>›$%]\s*/;
const EMPTY_PROMPT_LINE = /^[❯>›$%#]\s*$/;
const USER_INPUT_LINE = /^[❯>›]\s/;
const TOOL_HEADER_LINE =
  /^[⏺●]\s*(?:Bash|Read|Edit|Write|Glob|Grep|Agent|Task|WebFetch|WebSearch)\(/;
const DONE_SUMMARY_LINE = /^[✻✽✶✳✢·]\s+[A-Za-z]+\s+for\s+/;
const AUXILIARY_LINE = /^\s*[⎿∷]/;
const TABLE_BORDER_LINE = /^[┌┐└┘├┤┬┴┼─│═║\s]+$/;
const NUMBERED_CHOICE_LINE = /^[❯>›•*\s]*\d+\.\s/;
const LIST_ITEM_START = /^([-•*]|\d+\.)\s/;
const FULL_WIDTH_CHAR = /[\u3000-\u9fff\uff00-\uffef]/;
const ASSISTANT_BULLET_PREFIX = /^\s*[⏺●]\s+/;

const CHROME_PATTERNS: readonly RegExp[] = [
  /\besc to (?:cancel|interrupt)\b/i,
  /\bshift\+tab\b/i,
  /\btab to amend\b/i,
  /\benter to (?:confirm|select)\b/i,
  /\bbypass permissions\b/i,
  /\bauto mode on\b/i,
  /\bnew task\?\s*\/clea/i,
  /\?\s*for shortcuts\b/i,
  /\bcontext left\b/i,
  /^⏵+/,
  /\|\s*ctx:\d+%/i,
  /\|\s*(?:Orchestrator|Opus|Sonnet|Haiku)\b/i,
];

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return "…";
  return text.slice(0, maxChars - 1).trimEnd() + "…";
}

export function displayProgramName(
  app: string | undefined,
): string | undefined {
  const trimmed = app?.trim();
  if (!trimmed) return undefined;
  return PROGRAM_DISPLAY_NAMES[trimmed.toLowerCase()] ?? trimmed;
}

export function cleanNotificationTitle(
  raw: string | undefined,
  maxChars = DEFAULT_TITLE_MAX_CHARS,
): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .trim()
    .replace(LEADING_STATUS_MARKERS, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned ? truncateText(cleaned, maxChars) : undefined;
}

export function normalizeSnippet(
  raw: string | undefined,
  maxChars = DEFAULT_SNIPPET_MAX_CHARS,
): string | undefined {
  if (!raw) return undefined;
  const collapsed = raw.trim().replace(/\s+/g, " ");
  return collapsed ? truncateText(collapsed, maxChars) : undefined;
}

export function formatNotificationPlace(
  sessionLabel: string,
  windowLabel?: string,
  blockLabel?: string,
): { place: string; usedBlockLabel: boolean } {
  const windowName = windowLabel?.trim();
  if (
    windowName &&
    !isGeneratedWindowLabel(windowName) &&
    windowName !== sessionLabel
  ) {
    return { place: `${sessionLabel} / ${windowName}`, usedBlockLabel: false };
  }
  const blockName = blockLabel?.trim();
  if (
    blockName &&
    !GENERIC_BLOCK_LABELS.test(blockName) &&
    blockName !== sessionLabel
  ) {
    return { place: `${sessionLabel} / ${blockName}`, usedBlockLabel: true };
  }
  return { place: sessionLabel, usedBlockLabel: false };
}

function isRuleLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= 8 && RULE_LINE.test(trimmed);
}

function isChromeLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (isRuleLine(trimmed) || EMPTY_PROMPT_LINE.test(trimmed)) return true;
  return CHROME_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function isInputBoxContent(between: string[]): boolean {
  const nonEmpty = between.filter((line) => line.trim().length > 0);
  if (nonEmpty.length === 0) return true;
  if (nonEmpty.some((line) => NUMBERED_CHOICE_LINE.test(line))) return false;
  if (PROMPT_LINE.test(nonEmpty[0]!.trimStart())) return true;
  return (
    nonEmpty.length <= 4 &&
    nonEmpty.some((line) => PROMPT_LINE.test(line.trimStart()))
  );
}

function stripBottomChrome(lines: string[]): string[] {
  const searchStart = Math.max(0, lines.length - CHROME_SEARCH_LINES);
  let cutAt = lines.length;
  for (let bottom = lines.length - 1; bottom >= searchStart; bottom--) {
    if (!isRuleLine(lines[bottom]!)) continue;
    const topSearchStart = Math.max(0, bottom - MAX_INPUT_BOX_SPAN);
    for (let top = bottom - 1; top >= topSearchStart; top--) {
      if (!isRuleLine(lines[top]!)) continue;
      if (isInputBoxContent(lines.slice(top + 1, bottom))) {
        cutAt = top;
        break;
      }
    }
    if (cutAt < lines.length) break;
  }

  const trimmed = lines.slice(0, cutAt);
  while (trimmed.length > 0 && isChromeLine(trimmed[trimmed.length - 1]!)) {
    trimmed.pop();
  }
  return trimmed;
}

function joinDisplayLines(lines: string[]): string {
  let result = "";
  for (const raw of lines) {
    const piece = raw.replace(ASSISTANT_BULLET_PREFIX, "").trim();
    if (!piece) continue;
    if (!result) {
      result = piece;
      continue;
    }
    const prevLast = result[result.length - 1]!;
    const nextFirst = piece[0]!;
    const joinWithoutSpace =
      FULL_WIDTH_CHAR.test(prevLast) &&
      FULL_WIDTH_CHAR.test(nextFirst) &&
      !LIST_ITEM_START.test(piece);
    result += joinWithoutSpace ? piece : ` ${piece}`;
  }
  return result;
}

function sliceAfterLastTurnBoundary(lines: string[]): string[] {
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i]!.trimStart();
    if (USER_INPUT_LINE.test(trimmed) || TOOL_HEADER_LINE.test(trimmed)) {
      return lines.slice(i + 1);
    }
  }
  return lines;
}

function splitParagraphs(lines: string[]): string[][] {
  const paragraphs: string[][] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (!line.trim()) {
      if (current.length > 0) {
        paragraphs.push(current);
        current = [];
      }
      continue;
    }
    if (TABLE_BORDER_LINE.test(line)) continue;
    current.push(line);
  }
  if (current.length > 0) paragraphs.push(current);
  return paragraphs;
}

function extractDoneSnippet(lines: string[]): string | undefined {
  let scoped = lines;
  const summaryStart = Math.max(0, scoped.length - DONE_SUMMARY_SEARCH_LINES);
  for (let i = scoped.length - 1; i >= summaryStart; i--) {
    if (DONE_SUMMARY_LINE.test(scoped[i]!.trimStart())) {
      scoped = scoped.slice(0, i);
      break;
    }
  }

  while (scoped.length > 0) {
    const last = scoped[scoped.length - 1]!;
    if (
      !last.trim() ||
      isRuleLine(last) ||
      AUXILIARY_LINE.test(last) ||
      TABLE_BORDER_LINE.test(last)
    ) {
      scoped.pop();
    } else {
      break;
    }
  }

  scoped = sliceAfterLastTurnBoundary(scoped);
  const paragraphs = splitParagraphs(scoped)
    .map((group) => joinDisplayLines(group))
    .filter(Boolean);
  if (paragraphs.length === 0) return undefined;

  const latest = paragraphs[paragraphs.length - 1]!;
  if (latest.length < SHORT_PARAGRAPH_THRESHOLD && paragraphs.length >= 2) {
    return `${paragraphs[paragraphs.length - 2]} ${latest}`;
  }
  return latest;
}

function splitTrailingChoices(lines: string[]): {
  bodyLines: string[];
  choiceLines: string[];
} {
  let end = lines.length;
  while (end > 0 && !lines[end - 1]!.trim()) end--;
  if (end === 0) return { bodyLines: [], choiceLines: [] };

  let i = end - 1;
  let sawChoice = false;
  let firstChoiceIndex = -1;
  let trailingNotes = 0;
  while (i >= 0) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) {
      if (!sawChoice) break;
      i--;
      continue;
    }
    if (NUMBERED_CHOICE_LINE.test(line)) {
      sawChoice = true;
      firstChoiceIndex = i;
      i--;
      continue;
    }
    const isIndentedNote = /^\s{2,}/.test(line) && !isRuleLine(line);
    if (isIndentedNote && (sawChoice || trailingNotes < 3)) {
      if (!sawChoice) trailingNotes++;
      i--;
      continue;
    }
    break;
  }

  if (!sawChoice || firstChoiceIndex < 0) {
    return { bodyLines: lines.slice(0, end), choiceLines: [] };
  }
  return {
    bodyLines: lines.slice(0, firstChoiceIndex),
    choiceLines: lines
      .slice(firstChoiceIndex, end)
      .filter((line) => NUMBERED_CHOICE_LINE.test(line)),
  };
}

function takeTrailingNonEmpty(
  lines: string[],
  maxNonEmpty: number,
  maxParagraphs: number,
): string[][] {
  const nonEmptyParagraphs: string[][] = [];
  let current: string[] = [];
  let nonEmptyCount = 0;

  for (let i = lines.length - 1; i >= 0 && nonEmptyCount < maxNonEmpty; i--) {
    const line = lines[i]!;
    if (!line.trim()) {
      if (current.length > 0) {
        nonEmptyParagraphs.unshift(current);
        current = [];
        if (nonEmptyParagraphs.length >= maxParagraphs) break;
      }
      continue;
    }
    if (TABLE_BORDER_LINE.test(line)) continue;
    current.unshift(line);
    nonEmptyCount++;
  }
  if (current.length > 0 && nonEmptyParagraphs.length < maxParagraphs) {
    nonEmptyParagraphs.unshift(current);
  }
  return nonEmptyParagraphs;
}

function extractBlockedSnippet(lines: string[]): string | undefined {
  const { bodyLines, choiceLines } = splitTrailingChoices(lines);
  if (bodyLines.some((line) => line.trim().length > 0)) {
    const scoped = sliceAfterLastTurnBoundary(bodyLines);
    const lastRuleIndex = scoped.findLastIndex(isRuleLine);
    const paragraphs =
      lastRuleIndex >= 0
        ? takeTrailingNonEmpty(
            scoped.slice(lastRuleIndex + 1),
            MAX_BLOCKED_LINES_AFTER_RULE,
            MAX_BLOCKED_PARAGRAPHS,
          )
        : takeTrailingNonEmpty(
            scoped,
            MAX_BLOCKED_LINES,
            MAX_BLOCKED_PARAGRAPHS,
          );
    const joined = paragraphs
      .map((group) => joinDisplayLines(group))
      .filter(Boolean)
      .join(" ");
    if (joined) return joined;
  }
  const fallback = joinDisplayLines(choiceLines);
  return fallback || undefined;
}

export function extractTerminalSnippet(
  screenText: string,
  reason: "blocked" | "done",
  maxChars = DEFAULT_SNIPPET_MAX_CHARS,
): string | undefined {
  if (!screenText) return undefined;
  const normalized = Bun.stripANSI(screenText.replace(/\r\n?/g, "\n"));
  const tail = normalized.split("\n").slice(-MAX_TAIL_LINES);
  const cleaned = stripBottomChrome(tail);
  if (cleaned.length === 0) return undefined;

  const snippet =
    reason === "blocked"
      ? extractBlockedSnippet(cleaned)
      : extractDoneSnippet(cleaned);
  return snippet ? truncateText(snippet, maxChars) : undefined;
}
