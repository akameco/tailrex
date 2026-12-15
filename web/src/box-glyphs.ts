export type CellBox = { x: number; y: number; w: number; h: number };
export type GlyphShape = { rects: Rect[]; alpha: number };
type Rect = [x: number, y: number, w: number, h: number];
type Arm = "left" | "right" | "up" | "down";

const LIGHT_LINES: Record<string, Arm[]> = {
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

const HEAVY_LINES: Record<string, Arm[]> = {
  "━": ["left", "right"],
  "┃": ["up", "down"],
  "┏": ["right", "down"],
  "┓": ["left", "down"],
  "┗": ["right", "up"],
  "┛": ["left", "up"],
  "┣": ["up", "down", "right"],
  "┫": ["up", "down", "left"],
  "┳": ["left", "right", "down"],
  "┻": ["left", "right", "up"],
  "╋": ["left", "right", "up", "down"],
};

const DOUBLE_LINES: Record<string, Arm[]> = {
  "═": ["left", "right"],
  "║": ["up", "down"],
  "╔": ["right", "down"],
  "╗": ["left", "down"],
  "╚": ["right", "up"],
  "╝": ["left", "up"],
  "╠": ["up", "down", "right"],
  "╣": ["up", "down", "left"],
  "╦": ["left", "right", "down"],
  "╩": ["left", "right", "up"],
  "╬": ["left", "right", "up", "down"],
};

const LOWER_EIGHTHS = "▁▂▃▄▅▆▇";
const LEFT_EIGHTHS = "▏▎▍▌▋▊▉";
const SHADE_ALPHA: Record<string, number> = { "░": 0.25, "▒": 0.5, "▓": 0.75 };

const BLOCKS: Record<string, (box: CellBox, half: { w: number; h: number }) => Rect> = {
  "█": ({ x, y, w, h }) => [x, y, w, h],
  "▀": ({ x, y, w }, half) => [x, y, w, half.h],
  "▄": ({ x, y, w, h }, half) => [x, y + half.h, w, h - half.h],
  "▌": ({ x, y, h }, half) => [x, y, half.w, h],
  "▐": ({ x, y, w, h }, half) => [x + half.w, y, w - half.w, h],
};

function singleLineRects(arms: Arm[], { x, y, w, h }: CellBox, thickness: number): Rect[] {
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

function doubleLineRects(arms: Arm[], { x, y, w, h }: CellBox): Rect[] {
  const t = Math.max(1, Math.round(h / 16));
  const gap = Math.max(t + 1, Math.round(h / 10));
  const cx = Math.round(x + w / 2 - t / 2);
  const cy = Math.round(y + h / 2 - t / 2);
  const x1 = cx - gap;
  const x2 = cx + gap;
  const y1 = cy - gap;
  const y2 = cy + gap;
  const has = (arm: Arm) => arms.includes(arm);
  const rects: Rect[] = [];

  if (has("left")) {
    const end1 = has("up") ? x1 + t : has("down") ? x2 + t : x2 + t;
    const end2 = has("down") ? x1 + t : has("up") ? x2 + t : x2 + t;
    rects.push([x, y1, end1 - x, t], [x, y2, end2 - x, t]);
  }
  if (has("right")) {
    const start1 = has("up") ? x2 : x1;
    const start2 = has("down") ? x2 : x1;
    rects.push([start1, y1, x + w - start1, t], [start2, y2, x + w - start2, t]);
  }
  if (has("up")) {
    const end1 = has("left") ? y1 + t : y2 + t;
    const end2 = has("right") ? y1 + t : y2 + t;
    rects.push([x1, y, t, end1 - y], [x2, y, t, end2 - y]);
  }
  if (has("down")) {
    const start1 = has("left") ? y2 : y1;
    const start2 = has("right") ? y2 : y1;
    rects.push([x1, start1, t, y + h - start1], [x2, start2, t, y + h - start2]);
  }
  return rects;
}

export function boxGlyphRects(char: string, box: CellBox): Rect[] | null {
  const block = BLOCKS[char];
  if (block) return [block(box, { w: Math.round(box.w / 2), h: Math.round(box.h / 2) })];

  const lowerIndex = LOWER_EIGHTHS.indexOf(char);
  if (lowerIndex >= 0) {
    const height = Math.max(1, Math.round((box.h * (lowerIndex + 1)) / 8));
    return [[box.x, box.y + box.h - height, box.w, height]];
  }
  const leftIndex = LEFT_EIGHTHS.indexOf(char);
  if (leftIndex >= 0) {
    const width = Math.max(1, Math.round((box.w * (leftIndex + 1)) / 8));
    return [[box.x, box.y, width, box.h]];
  }
  if (char in SHADE_ALPHA) return [[box.x, box.y, box.w, box.h]];

  const light = LIGHT_LINES[char];
  if (light) return singleLineRects(light, box, Math.max(1, Math.round(box.h / 16)));

  const heavy = HEAVY_LINES[char];
  if (heavy) return singleLineRects(heavy, box, Math.max(2, Math.round(box.h / 8)));

  const dbl = DOUBLE_LINES[char];
  if (dbl) return doubleLineRects(dbl, box);

  return null;
}

export function boxGlyphShape(char: string, box: CellBox): GlyphShape | null {
  const rects = boxGlyphRects(char, box);
  if (!rects) return null;
  return { rects, alpha: SHADE_ALPHA[char] ?? 1 };
}

export function drawBoxGlyph(ctx: CanvasRenderingContext2D, char: string, box: CellBox): boolean {
  const shape = boxGlyphShape(char, box);
  if (!shape) return false;
  if (shape.alpha < 1) {
    ctx.save();
    ctx.globalAlpha *= shape.alpha;
    for (const rect of shape.rects) ctx.fillRect(...rect);
    ctx.restore();
  } else {
    for (const rect of shape.rects) ctx.fillRect(...rect);
  }
  return true;
}
