import { ICON_FONT } from "./icon-font";

export const DEVICE_FONT = "device";
export const DEFAULT_FONT = "jetbrains-mono";
export const FONT_DIR = "fonts";

const DEVICE_FAMILIES = `"SF Mono", ui-monospace, Menlo, "Roboto Mono", "Noto Sans Mono", "${ICON_FONT.family}", "Noto Sans Mono CJK JP", "Hiragino Sans", monospace`;
const SUBSET = "latin";
const WEIGHTS = [400, 700] as const;

type Style = "normal" | "italic";
export type FontFaceFile = { weight: number; style: Style; file: string };
export type BundledFont = {
  id: string;
  family: string;
  styles: readonly Style[];
};

export const BUNDLED_FONTS: readonly BundledFont[] = [
  {
    id: "jetbrains-mono",
    family: "JetBrains Mono",
    styles: ["normal", "italic"],
  },
  { id: "fira-code", family: "Fira Code", styles: ["normal"] },
  {
    id: "ibm-plex-mono",
    family: "IBM Plex Mono",
    styles: ["normal", "italic"],
  },
  { id: "geist-mono", family: "Geist Mono", styles: ["normal", "italic"] },
];

export const bundledFont = (id: string) =>
  BUNDLED_FONTS.find((font) => font.id === id) ?? null;

export const isFontChoice = (id: string | null): id is string =>
  id === DEVICE_FONT || (id !== null && bundledFont(id) !== null);

export const fontFaceFiles = (font: BundledFont): FontFaceFile[] =>
  font.styles.flatMap((style) =>
    WEIGHTS.map((weight) => ({
      weight,
      style,
      file: `${font.id}-${SUBSET}-${weight}-${style}.woff2`,
    })),
  );

export const fontLicenseFile = (font: BundledFont) => `${font.id}-LICENSE.txt`;

export function fontFamilyFor(id: string) {
  const font = bundledFont(id);
  return font ? `"${font.family}", ${DEVICE_FAMILIES}` : DEVICE_FAMILIES;
}
