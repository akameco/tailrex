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
