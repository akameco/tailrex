import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  BUNDLED_FONTS,
  DEFAULT_FONT,
  DEVICE_FONT,
  bundledFont,
  fontFaceFiles,
  fontFamilyFor,
  fontLicenseFile,
  isFontChoice,
} from "../web/src/core/fonts";

const packageDir = (id: string) =>
  join(import.meta.dir, "../node_modules/@fontsource", id);

test("every bundled font file and license exists in its package", async () => {
  for (const font of BUNDLED_FONTS) {
    for (const { file } of fontFaceFiles(font))
      expect(
        await Bun.file(join(packageDir(font.id), "files", file)).exists(),
      ).toBe(true);
    expect(
      await Bun.file(join(packageDir(font.id), "LICENSE")).text(),
    ).toContain("SIL Open Font License");
    expect(fontLicenseFile(font)).toBe(`${font.id}-LICENSE.txt`);
  }
});

test("a bundled font comes first and the device fonts follow", () => {
  expect(bundledFont(DEFAULT_FONT)).not.toBeNull();
  expect(fontFamilyFor("fira-code")).toStartWith('"Fira Code", ');
  expect(fontFamilyFor("fira-code")).toEndWith("monospace");
  expect(fontFamilyFor(DEVICE_FONT)).not.toContain("Fira Code");
  expect(fontFamilyFor(DEVICE_FONT)).toBe(fontFamilyFor("unknown"));
});

test("only known fonts are accepted from saved settings", () => {
  expect(isFontChoice(DEVICE_FONT)).toBe(true);
  expect(isFontChoice("geist-mono")).toBe(true);
  expect(isFontChoice("comic-sans")).toBe(false);
  expect(isFontChoice(null)).toBe(false);
});

test("a font without italics lists only upright faces", () => {
  const faces = fontFaceFiles(bundledFont("fira-code")!);
  expect(faces.map((face) => face.file)).toEqual([
    "fira-code-latin-400-normal.woff2",
    "fira-code-latin-700-normal.woff2",
  ]);
});
