import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodePng } from "../scripts/build";

const ROOT = join(import.meta.dir, "..");

function pixelAt(img: ReturnType<typeof decodePng>, x: number, y: number) {
  const index = (y * img.width + x) * img.bpp;
  return [
    img.px[index],
    img.px[index + 1],
    img.px[index + 2],
    img.px[index + 3],
  ];
}

describe("notification badge", () => {
  test("web/icon-badge-512.png is an RGBA silhouette with transparent background and cutouts", () => {
    const img = decodePng(readFileSync(join(ROOT, "web/icon-badge-512.png")));
    expect(img.width).toBe(512);
    expect(img.height).toBe(512);
    expect(img.colorType).toBe(6);

    for (const [x, y] of [
      [0, 0],
      [511, 0],
      [0, 511],
      [511, 511],
    ]) {
      expect(pixelAt(img, x!, y!)[3]).toBe(0);
    }

    expect(pixelAt(img, 245, 220)[3]).toBe(0);
    expect(pixelAt(img, 388, 306)[3]).toBe(0);
    expect(pixelAt(img, 290, 140)).toEqual([255, 255, 255, 255]);

    let opaque = 0;
    for (let i = 0; i < img.width * img.height; i++) {
      if (img.px[i * img.bpp + 3]! > 128) opaque++;
    }
    const ratio = opaque / (img.width * img.height);
    expect(ratio).toBeGreaterThan(0.2);
    expect(ratio).toBeLessThan(0.6);
  });

  test("service worker uses icon-badge-96.png for notification badges", () => {
    const swSource = readFileSync(join(ROOT, "web/sw/sw.ts"), "utf8");
    expect(swSource).toContain('const BADGE = "./icon-badge-96.png";');
    expect(swSource).toContain('"./icon-badge-96.png"');
    expect(swSource).not.toContain("badge: ICON");
    expect(swSource.match(/badge:\s*BADGE/g)?.length).toBe(2);
  });
});
