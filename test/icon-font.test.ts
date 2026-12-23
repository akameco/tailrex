import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  BUNDLED_FONTS,
  DEVICE_FONT,
  fontFamilyFor,
} from "../web/src/core/fonts";
import {
  ICON_FONT,
  ICON_UNICODE_RANGE,
  isIcon,
  placeIcon,
} from "../web/src/core/icon-font";

const FOLDER = 0xf07b;
const MATERIAL_FOLDER = 0xf024b;

test("the icon font and its license are in the repository", async () => {
  const fonts = join(import.meta.dir, "../web/fonts");
  const font = await Bun.file(join(fonts, ICON_FONT.file)).bytes();
  expect(new TextDecoder().decode(font.slice(0, 4))).toBe("wOF2");
  expect(await Bun.file(join(fonts, ICON_FONT.licenseFile)).text()).toContain(
    "Ryan L McIntyre",
  );
});

test("every font choice falls back to the icon font", () => {
  for (const id of [DEVICE_FONT, ...BUNDLED_FONTS.map((font) => font.id)])
    expect(fontFamilyFor(id)).toContain(`"${ICON_FONT.family}"`);
});

test("only icon code points use the icon font", () => {
  expect(isIcon(FOLDER)).toBe(true);
  expect(isIcon(MATERIAL_FOLDER)).toBe(true);
  for (const text of ["a", " ", "あ", "❯", "─", "😀"])
    expect(isIcon(text.codePointAt(0)!)).toBe(false);
  expect(ICON_UNICODE_RANGE).toBe(
    "U+23fb-23fe, U+2b58-2b58, U+e000-f8ff, U+f0000-ffffd",
  );
});

test("an icon wider than its cell extends over a blank next cell", () => {
  expect(placeIcon(15, 10, true)).toEqual({ scale: 1, offset: 0 });
  expect(placeIcon(40, 10, true)).toEqual({ scale: 0.5, offset: 0 });
});

test("an icon followed by text shrinks into its own cell", () => {
  expect(placeIcon(20, 10, false)).toEqual({ scale: 0.5, offset: 0 });
});

test("an icon narrower than its cell is centered", () => {
  expect(placeIcon(6, 10, true)).toEqual({ scale: 1, offset: 2 });
});
