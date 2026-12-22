import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodePng } from "../scripts/build";

const ROOT = join(import.meta.dir, "..");

describe("apple-touch-icon", () => {
  test("index.html offers iOS and iPadOS a 180px PNG", () => {
    const html = readFileSync(join(ROOT, "web/index.html"), "utf8");
    const link = html.match(/<link\b[^>]*rel="apple-touch-icon"[^>]*>/)?.[0];
    expect(link).toContain('sizes="180x180"');
    expect(link).toContain('href="./icon-maskable-180.png"');
  });

  test("its source image has no transparent pixels for iOS to fill with black", () => {
    const { px, bpp } = decodePng(
      readFileSync(join(ROOT, "web/icon-maskable-512.png")),
    );
    const isOpaque =
      bpp === 3 || px.every((value, i) => i % bpp !== 3 || value === 255);
    expect(isOpaque).toBe(true);
  });
});
