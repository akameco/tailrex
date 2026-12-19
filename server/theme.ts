import {
  formatHexColor,
  normalizeTheme,
  parseHexColor,
  type TerminalTheme,
} from "../web/src/core/theme";
import { decodeXmlEntities } from "./fs-utils";

const BUILTIN_THEMES_PATH =
  "/Applications/Rex.app/Contents/Resources/SuperUI_SuperDesignTokens.bundle/Contents/Resources/themes.json";
const DEFAULT_DARK_THEME_ID = "silver-point-dark";
const DEFAULT_LIGHT_THEME_ID = "silver-point-light";
const COMMAND_TIMEOUT_MS = 2_000;
const THEME_CACHE_TTL_MS = 2_000;

export type RexPreferences = {
  appearance?: string;
  darkThemeID?: string;
  lightThemeID?: string;
  customThemes?: unknown[];
};

let cachedBuiltinThemes: { mtimeMs: number; themes: unknown[] } | null = null;
let cachedMacTheme: { at: number; theme: TerminalTheme | null } | null = null;
let inflightMacTheme: Promise<TerminalTheme | null> | null = null;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function rgbFloatToHex(color: unknown): string | null {
  const c = asRecord(color);
  if (!c) return null;
  const { red, green, blue } = c;
  if (
    typeof red !== "number" ||
    typeof green !== "number" ||
    typeof blue !== "number"
  )
    return null;
  if (
    !Number.isFinite(red) ||
    !Number.isFinite(green) ||
    !Number.isFinite(blue)
  )
    return null;
  const clampByte = (v: number) =>
    Math.min(255, Math.max(0, Math.round(v * 255)));
  const rgb =
    (clampByte(red) << 16) | (clampByte(green) << 8) | clampByte(blue);
  return formatHexColor(rgb);
}

function colorValueToHex(value: unknown): string | null {
  if (typeof value === "string") {
    const rgb = parseHexColor(value);
    return rgb === null ? null : formatHexColor(rgb);
  }
  return rgbFloatToHex(value);
}

function extractPaletteTheme(
  source: Record<string, unknown>,
  appearance: unknown,
): TerminalTheme | null {
  const raw: Record<string, unknown> = {};
  const foreground = colorValueToHex(source.foreground);
  if (foreground) raw.foreground = foreground;
  const background = colorValueToHex(source.background);
  if (background) raw.background = background;
  const cursor = colorValueToHex(source.cursor);
  if (cursor) raw.cursor = cursor;
  if (appearance === "dark" || appearance === "light") raw.scheme = appearance;

  const paletteMap = new Map<number, string>();
  if (Array.isArray(source.ansi)) {
    for (let i = 0; i < source.ansi.length && i < 16; i++) {
      const hex = colorValueToHex(source.ansi[i]);
      if (hex) paletteMap.set(i, hex);
    }
  }
  const overrides = asRecord(source.paletteOverrides);
  if (overrides) {
    for (const [key, val] of Object.entries(overrides)) {
      const idx = Number.parseInt(key, 10);
      if (!Number.isInteger(idx) || idx < 0 || idx > 255) continue;
      const hex = colorValueToHex(val);
      if (hex) paletteMap.set(idx, hex);
    }
  }
  if (paletteMap.size > 0) {
    raw.palette = [...paletteMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([index, hex]) => `${index}=${hex}`);
  }
  return normalizeTheme(raw);
}

export function themeFromCustomEntry(entry: unknown): TerminalTheme | null {
  const obj = asRecord(entry);
  if (!obj) return null;
  const palette = asRecord(obj.palette);
  if (!palette) return null;
  return extractPaletteTheme(palette, obj.appearance);
}

export function themeFromBuiltinEntry(entry: unknown): TerminalTheme | null {
  const obj = asRecord(entry);
  if (!obj) return null;
  const source = asRecord(obj.source);
  if (!source) return null;
  return extractPaletteTheme(source, obj.appearance);
}

function extractPlistValue(
  xml: string,
  key: string,
): { tag: "string" | "data"; body: string } | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `<key>\\s*${escaped}\\s*</key>\\s*<(string|data)>([\\s\\S]*?)</\\1>`,
  );
  const match = pattern.exec(xml);
  if (!match) return null;
  return { tag: match[1] as "string" | "data", body: match[2]! };
}

export function parseRexPreferencesXml(xml: string): RexPreferences {
  const prefs: RexPreferences = {};
  const readString = (key: string) => {
    const val = extractPlistValue(xml, key);
    return val?.tag === "string"
      ? decodeXmlEntities(val.body).trim()
      : undefined;
  };
  prefs.appearance = readString("Workspace.appearance");
  prefs.darkThemeID = readString("Workspace.darkThemeID");
  prefs.lightThemeID = readString("Workspace.lightThemeID");

  const customVal = extractPlistValue(xml, "Workspace.customThemes");
  if (customVal?.tag === "data")
    prefs.customThemes = decodeCustomThemes(customVal.body);
  return prefs;
}

function decodeCustomThemes(base64: string): unknown[] | undefined {
  try {
    const jsonText = Buffer.from(base64.replace(/\s+/g, ""), "base64").toString(
      "utf8",
    );
    const parsed: unknown = JSON.parse(jsonText);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function resolveMacRexTheme(
  prefs: RexPreferences,
  isDarkMode: boolean,
  builtinThemes: unknown[],
): TerminalTheme | null {
  const useDark =
    prefs.appearance === "dark"
      ? true
      : prefs.appearance === "light"
        ? false
        : isDarkMode;
  const targetId = useDark
    ? prefs.darkThemeID || DEFAULT_DARK_THEME_ID
    : prefs.lightThemeID || DEFAULT_LIGHT_THEME_ID;

  for (const entry of prefs.customThemes ?? []) {
    const obj = asRecord(entry);
    if (obj?.id === targetId) {
      const theme = themeFromCustomEntry(obj);
      if (theme) return theme;
    }
  }
  for (const entry of builtinThemes) {
    const obj = asRecord(entry);
    if (obj?.id === targetId) {
      const theme = themeFromBuiltinEntry(obj);
      if (theme) return theme;
    }
  }
  return null;
}

async function runCommand(
  cmd: string[],
  stdin?: string,
): Promise<string | null> {
  try {
    const proc = Bun.spawn(cmd, {
      stdin: stdin !== undefined ? Buffer.from(stdin) : "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    const timer = setTimeout(() => proc.kill(), COMMAND_TIMEOUT_MS);
    try {
      const [exitCode, text] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
      ]);
      return exitCode === 0 ? text : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

async function loadBuiltinThemes(): Promise<unknown[]> {
  try {
    const file = Bun.file(BUILTIN_THEMES_PATH);
    const { mtimeMs } = await file.stat();
    if (cachedBuiltinThemes && cachedBuiltinThemes.mtimeMs === mtimeMs)
      return cachedBuiltinThemes.themes;
    const parsed: unknown = await file.json();
    if (Array.isArray(parsed)) {
      cachedBuiltinThemes = { mtimeMs, themes: parsed };
      return parsed;
    }
    return [];
  } catch {
    return [];
  }
}

async function isMacDarkMode(): Promise<boolean> {
  const out = await runCommand([
    "defaults",
    "read",
    "-g",
    "AppleInterfaceStyle",
  ]);
  return out?.trim().toLowerCase() === "dark";
}

async function fetchMacRexTheme(): Promise<TerminalTheme | null> {
  try {
    const exported = await runCommand([
      "defaults",
      "export",
      "com.superlogical.rex",
      "-",
    ]);
    if (!exported) return null;
    const xml = await runCommand(
      ["plutil", "-convert", "xml1", "-o", "-", "-"],
      exported,
    );
    if (!xml) return null;
    const prefs = parseRexPreferencesXml(xml);
    const needsDarkMode =
      prefs.appearance !== "dark" && prefs.appearance !== "light";
    const [darkMode, builtinThemes] = await Promise.all([
      needsDarkMode ? isMacDarkMode() : Promise.resolve(false),
      loadBuiltinThemes(),
    ]);
    return resolveMacRexTheme(prefs, darkMode, builtinThemes);
  } catch {
    return null;
  }
}

export async function readMacRexTheme(): Promise<TerminalTheme | null> {
  if (process.platform !== "darwin") return null;
  if (cachedMacTheme && Date.now() - cachedMacTheme.at < THEME_CACHE_TTL_MS) {
    return cachedMacTheme.theme;
  }
  inflightMacTheme ??= fetchMacRexTheme()
    .then((theme) => {
      cachedMacTheme = { at: Date.now(), theme };
      return theme;
    })
    .finally(() => {
      inflightMacTheme = null;
    });
  return inflightMacTheme;
}
