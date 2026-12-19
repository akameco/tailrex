export type TerminalModes = {
  mouse: boolean;
  drags: boolean;
  sgr: boolean;
  alternateScreen: boolean;
};
export type Cell = { col: number; row: number };

const ESC = "\x1b";
const X10_MAX_COORDINATE = 223;
const X10_OFFSET = 32;
const LEFT_BUTTON = 0;
const X10_RELEASE = 3;
const MOTION = 32;
const WHEEL_UP = 64;
const WHEEL_DOWN = 65;
export const MAX_WHEEL_STEPS = 10;

const sgr = (button: number, { col, row }: Cell, final: "M" | "m") =>
  `${ESC}[<${button};${col + 1};${row + 1}${final}`;
const x10 = (button: number, { col, row }: Cell) =>
  `${ESC}[M${[button, col + 1, row + 1].map((n) => String.fromCharCode(X10_OFFSET + n)).join("")}`;

export function clickReport(modes: TerminalModes, cell: Cell): string | null {
  if (!modes.mouse) return null;
  if (modes.sgr)
    return sgr(LEFT_BUTTON, cell, "M") + sgr(LEFT_BUTTON, cell, "m");
  if (cell.col < X10_MAX_COORDINATE && cell.row < X10_MAX_COORDINATE)
    return x10(LEFT_BUTTON, cell) + x10(X10_RELEASE, cell);
  return null;
}

export type DragPhase = "press" | "move" | "release";

export function dragReport(
  modes: TerminalModes,
  phase: DragPhase,
  cell: Cell,
): string | null {
  if (!modes.drags) return null;
  const button = phase === "move" ? LEFT_BUTTON + MOTION : LEFT_BUTTON;
  if (modes.sgr) return sgr(button, cell, phase === "release" ? "m" : "M");
  if (cell.col >= X10_MAX_COORDINATE || cell.row >= X10_MAX_COORDINATE)
    return null;
  return x10(phase === "release" ? X10_RELEASE : button, cell);
}

export type ScrollAction =
  | { kind: "report"; text: string }
  | { kind: "arrows"; key: "arrow_up" | "arrow_down"; count: number }
  | { kind: "scrollback"; lines: number };

export function scrollAction(
  modes: TerminalModes,
  lines: number,
  cell: Cell,
): ScrollAction {
  const steps = Math.min(MAX_WHEEL_STEPS, Math.abs(lines));
  const towardOlder = lines < 0;
  if (modes.mouse && modes.sgr)
    return {
      kind: "report",
      text: sgr(towardOlder ? WHEEL_UP : WHEEL_DOWN, cell, "M").repeat(steps),
    };
  if (modes.alternateScreen)
    return {
      kind: "arrows",
      key: towardOlder ? "arrow_up" : "arrow_down",
      count: steps,
    };
  return { kind: "scrollback", lines };
}
