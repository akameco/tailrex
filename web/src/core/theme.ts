export type TerminalTheme = {
  foreground?: string;
  background?: string;
  cursor?: string;
  palette?: string[];
  scheme?: "dark" | "light";
};

const HEX_COLOR_RE = /^#?([0-9a-fA-F]{6})$/;
const PALETTE_ENTRY_RE = /^(\d{1,3})\s*=\s*(#?[0-9a-fA-F]{6})$/;
const RGB_MASK = 0xffffff;

export const DEFAULT_THEME: TerminalTheme = {
  foreground: "#e6e8ef",
  background: "#16171d",
  cursor: "#7aa2f7",
  palette: [
    "0=#15161e",
    "1=#f7768e",
    "2=#9ece6a",
    "3=#e0af68",
    "4=#7aa2f7",
    "5=#bb9af7",
    "6=#7dcfff",
    "7=#a9b1d6",
    "8=#414868",
    "9=#f7768e",
    "10=#9ece6a",
    "11=#e0af68",
    "12=#7aa2f7",
    "13=#bb9af7",
    "14=#7dcfff",
    "15=#e6e8ef",
  ],
  scheme: "dark",
};

export function parseHexColor(value: string): number | null {
  const match = HEX_COLOR_RE.exec(value.trim());
  if (!match) return null;
  return Number.parseInt(match[1]!, 16) & RGB_MASK;
}

export function formatHexColor(rgb: number): string {
  return `#${(rgb & RGB_MASK).toString(16).padStart(6, "0")}`;
}

export function parsePaletteEntry(
  entry: string,
): { index: number; rgb: number } | null {
  const match = PALETTE_ENTRY_RE.exec(entry.trim());
  if (!match) return null;
  const index = Number.parseInt(match[1]!, 10);
  if (!Number.isInteger(index) || index < 0 || index > 255) return null;
  const rgb = parseHexColor(match[2]!);
  if (rgb === null) return null;
  return { index, rgb };
}

function normalizeHex(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const rgb = parseHexColor(value);
  return rgb === null ? undefined : formatHexColor(rgb);
}

export function normalizeTheme(raw: unknown): TerminalTheme | null {
  if (typeof raw !== "object" || raw === null) return null;
  const src = raw as Record<string, unknown>;
  const out: TerminalTheme = {};
  const foreground = normalizeHex(src.foreground);
  if (foreground) out.foreground = foreground;
  const background = normalizeHex(src.background);
  if (background) out.background = background;
  const cursor = normalizeHex(src.cursor);
  if (cursor) out.cursor = cursor;

  if (Array.isArray(src.palette)) {
    const byIndex = new Map<number, number>();
    for (const item of src.palette) {
      if (typeof item !== "string") continue;
      const parsed = parsePaletteEntry(item);
      if (parsed) byIndex.set(parsed.index, parsed.rgb);
    }
    if (byIndex.size > 0) {
      out.palette = [...byIndex.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([index, rgb]) => `${index}=${formatHexColor(rgb)}`);
    }
  }

  if (src.scheme === "dark" || src.scheme === "light") {
    out.scheme = src.scheme;
  }

  if (
    !out.foreground &&
    !out.background &&
    !out.cursor &&
    !out.palette?.length
  ) {
    return null;
  }
  return out;
}

export function isSameTheme(
  a: TerminalTheme | null,
  b: TerminalTheme | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.foreground !== b.foreground ||
    a.background !== b.background ||
    a.cursor !== b.cursor ||
    a.scheme !== b.scheme
  ) {
    return false;
  }
  const pa = a.palette ?? [];
  const pb = b.palette ?? [];
  if (pa.length !== pb.length) return false;
  for (let i = 0; i < pa.length; i++) {
    if (pa[i] !== pb[i]) return false;
  }
  return true;
}

export type SyntaxPalette = {
  background: string;
  foreground: string;
  accent: string;
  comment: string;
  keyword: string;
  string: string;
  number: string;
  type: string;
  function: string;
  property: string;
  tag: string;
  operator: string;
  meta: string;
  added: string;
  removed: string;
};

function parsePaletteMap(palette?: readonly string[]): Map<number, number> {
  const map = new Map<number, number>();
  if (!palette) return map;
  for (const entry of palette) {
    const parsed = parsePaletteEntry(entry);
    if (parsed) map.set(parsed.index, parsed.rgb);
  }
  return map;
}

function linearChannel(channel: number): number {
  const normalized = channel / 255;
  return normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb: number): number {
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  return (
    0.2126 * linearChannel(r) +
    0.7152 * linearChannel(g) +
    0.0722 * linearChannel(b)
  );
}

export function contrastRatio(a: number, b: number): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

function mixRgb(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 0xff;
  const ag = (a >> 8) & 0xff;
  const ab = a & 0xff;
  const br = (b >> 16) & 0xff;
  const bg = (b >> 8) & 0xff;
  const bb = b & 0xff;
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const bl = Math.round(ab + (bb - ab) * t);
  return ((r & 0xff) << 16) | ((g & 0xff) << 8) | (bl & 0xff);
}

function ensureContrast(
  color: number,
  bg: number,
  fg: number,
  minRatio: number,
): number {
  if (contrastRatio(color, bg) >= minRatio) return color;
  if (contrastRatio(fg, bg) < minRatio) return fg;
  let low = 0;
  let high = 1;
  let best = fg;
  for (let i = 0; i < 8; i++) {
    const mid = (low + high) / 2;
    const candidate = mixRgb(color, fg, mid);
    if (contrastRatio(candidate, bg) >= minRatio) {
      best = candidate;
      high = mid;
    } else {
      low = mid;
    }
  }
  return best;
}

export function deriveSyntaxPalette(theme: TerminalTheme): SyntaxPalette {
  const defaultBg = parseHexColor(DEFAULT_THEME.background!)!;
  const defaultFg = parseHexColor(DEFAULT_THEME.foreground!)!;
  const defaultPalette = parsePaletteMap(DEFAULT_THEME.palette);
  const themePalette = parsePaletteMap(theme.palette);

  const bg = (theme.background && parseHexColor(theme.background)) || defaultBg;
  const fg = (theme.foreground && parseHexColor(theme.foreground)) || defaultFg;

  const slot = (index: number): number =>
    themePalette.get(index) ?? defaultPalette.get(index) ?? fg;

  const red = slot(1);
  const green = slot(2);
  const yellow = slot(3);
  const blue = slot(4);
  const magenta = slot(5);
  const cyan = slot(6);
  const brightCyan = slot(14);
  const commentBase = themePalette.get(8) ?? mixRgb(bg, fg, 0.45);
  const propertyBase =
    brightCyan !== cyan ? brightCyan : mixRgb(cyan, fg, 0.35);

  return {
    background: formatHexColor(bg),
    foreground: formatHexColor(fg),
    accent: formatHexColor(ensureContrast(blue, bg, fg, 3.5)),
    comment: formatHexColor(ensureContrast(commentBase, bg, fg, 3.5)),
    keyword: formatHexColor(ensureContrast(magenta, bg, fg, 4.0)),
    string: formatHexColor(ensureContrast(green, bg, fg, 4.0)),
    number: formatHexColor(
      ensureContrast(mixRgb(yellow, red, 0.35), bg, fg, 4.0),
    ),
    type: formatHexColor(ensureContrast(cyan, bg, fg, 4.0)),
    function: formatHexColor(ensureContrast(blue, bg, fg, 4.0)),
    property: formatHexColor(ensureContrast(propertyBase, bg, fg, 4.0)),
    tag: formatHexColor(ensureContrast(red, bg, fg, 4.0)),
    operator: formatHexColor(
      ensureContrast(mixRgb(cyan, fg, 0.45), bg, fg, 4.0),
    ),
    meta: formatHexColor(ensureContrast(yellow, bg, fg, 4.0)),
    added: formatHexColor(ensureContrast(green, bg, fg, 4.0)),
    removed: formatHexColor(ensureContrast(red, bg, fg, 4.0)),
  };
}
