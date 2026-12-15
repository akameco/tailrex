export type CellBox = { x: number; y: number; w: number; h: number };
type Rect = [x: number, y: number, w: number, h: number];
type Arm = "left" | "right" | "up" | "down";

const LINES: Record<string, Arm[]> = {
  "─": ["left", "right"],
  "│": ["up", "down"],
  "┌": ["right", "down"],
  "╭": ["right", "down"],
  "┐": ["left", "down"],
  "╮": ["left", "down"],
  "└": ["right", "up"],
  "╰": ["right", "up"],
  "┘": ["left", "up"],
  "╯": ["left", "up"],
  "├": ["up", "down", "right"],
  "┤": ["up", "down", "left"],
  "┬": ["left", "right", "down"],
  "┴": ["left", "right", "up"],
  "┼": ["left", "right", "up", "down"],
};

const BLOCKS: Record<string, (box: CellBox, half: { w: number; h: number }) => Rect> = {
  "█": ({ x, y, w, h }) => [x, y, w, h],
  "▀": ({ x, y, w }, half) => [x, y, w, half.h],
  "▄": ({ x, y, w, h }, half) => [x, y + half.h, w, h - half.h],
  "▌": ({ x, y, h }, half) => [x, y, half.w, h],
  "▐": ({ x, y, w, h }, half) => [x + half.w, y, w - half.w, h],
};

export function boxGlyphRects(char: string, box: CellBox): Rect[] | null {
  const block = BLOCKS[char];
  if (block) return [block(box, { w: Math.round(box.w / 2), h: Math.round(box.h / 2) })];
  const arms = LINES[char];
  if (!arms) return null;

  const { x, y, w, h } = box;
  const thickness = Math.max(1, Math.round(h / 16));
  const centerX = Math.round(x + w / 2 - thickness / 2);
  const centerY = Math.round(y + h / 2 - thickness / 2);
  const armRect: Record<Arm, Rect> = {
    left: [x, centerY, centerX - x + thickness, thickness],
    right: [centerX, centerY, x + w - centerX, thickness],
    up: [centerX, y, thickness, centerY - y + thickness],
    down: [centerX, centerY, thickness, y + h - centerY],
  };
  return arms.map((arm) => armRect[arm]);
}

export function drawBoxGlyph(ctx: CanvasRenderingContext2D, char: string, box: CellBox): boolean {
  const rects = boxGlyphRects(char, box);
  for (const rect of rects ?? []) ctx.fillRect(...rect);
  return rects !== null;
}
