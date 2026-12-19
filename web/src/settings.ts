import { DEFAULT_FONT, isFontChoice } from "./core/fonts";

const PREFIX = "tailrex.";

export const storageKey = (name: string) => PREFIX + name;
const read = (name: string) =>
  globalThis.localStorage?.getItem(PREFIX + name) ?? null;
const write = (name: string, value: string) =>
  localStorage.setItem(PREFIX + name, value);

function flag(name: string, fallback: boolean) {
  const value = read(name);
  return value === null ? fallback : value === "1";
}

const savedFont = () => {
  const id = read("font");
  return isFontChoice(id) ? id : DEFAULT_FONT;
};

const defaultFontSize = () =>
  matchMedia("(max-width: 700px)").matches ? 12 : 14;

export const FONT_SIZE_RANGE = { min: 8, max: 28 } as const;

export const settings = {
  fontSize: Number(read("fontSize") ?? defaultFontSize()),
  font: savedFont(),
  // Framed in a side panel, fitting would shrink the Mac's pane to the panel.
  fit: flag("fit", typeof window === "undefined" || window.top === window),
  followFocus: flag("followFocus", true),
  reflow: flag("reflow", false),
  yieldToMac: flag("yieldToMac", true),
  statusList: flag("statusList", false),
};

type Flag = Exclude<keyof typeof settings, "fontSize" | "font">;
const FLAGS: Flag[] = [
  "fit",
  "followFocus",
  "reflow",
  "yieldToMac",
  "statusList",
];

export function saveSettings() {
  write("fontSize", String(settings.fontSize));
  write("font", settings.font);
  for (const name of FLAGS) write(name, settings[name] ? "1" : "0");
}

export function readJson<T>(
  name: string,
  isValid: (value: unknown) => value is T,
): T | null {
  try {
    const value: unknown = JSON.parse(read(name) ?? "null");
    return isValid(value) ? value : null;
  } catch {
    return null;
  }
}

export const writeJson = (name: string, value: unknown) =>
  write(name, JSON.stringify(value));

export const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
