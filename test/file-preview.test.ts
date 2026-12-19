import { describe, expect, test } from "bun:test";
import {
  INLINE_TEXT_PREVIEW_BYTES,
  MAX_INLINE_IMAGE_BYTES,
  MAX_INLINE_TEXT_BYTES,
  classifyFile,
  formatByteSize,
  splitTextAroundLine,
} from "../web/src/core/file-preview";

describe("classifyFile", () => {
  test("classifies raster images as image, while SVG and HTML stay text for safety", () => {
    const sample = new TextEncoder().encode(
      "<svg><script>alert(1)</script></svg>",
    );
    expect(
      classifyFile("shot.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47])),
    ).toEqual({
      kind: "image",
      mime: "image/png",
    });
    expect(classifyFile("pic.webp", new Uint8Array([1, 2, 3]))).toEqual({
      kind: "image",
      mime: "image/webp",
    });
    expect(classifyFile("icon.svg", sample)).toEqual({
      kind: "text",
      mime: "text/plain;charset=utf-8",
      text: "<svg><script>alert(1)</script></svg>",
      truncated: false,
    });
    expect(
      classifyFile("index.html", new TextEncoder().encode("<h1>Hi</h1>")),
    ).toEqual({
      kind: "text",
      mime: "text/plain;charset=utf-8",
      text: "<h1>Hi</h1>",
      truncated: false,
    });
  });

  test("falls back to binary for oversized images, PDF/ZIP/null-byte binaries", () => {
    expect(
      classifyFile("huge.png", new Uint8Array(MAX_INLINE_IMAGE_BYTES + 1)),
    ).toEqual({
      kind: "binary",
      mime: "image/png",
    });
    expect(
      classifyFile(
        "report.pdf",
        new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00]),
      ),
    ).toEqual({
      kind: "binary",
      mime: "application/pdf",
    });
    expect(
      classifyFile(
        "archive.zip",
        new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]),
      ),
    ).toEqual({
      kind: "binary",
      mime: "application/zip",
    });
  });

  test("detects extensionless UTF-8 text and truncates >2MB text on a valid UTF-8 boundary", () => {
    expect(
      classifyFile("Makefile", new TextEncoder().encode("all:\n\techo ok\n")),
    ).toEqual({
      kind: "text",
      mime: "text/plain;charset=utf-8",
      text: "all:\n\techo ok\n",
      truncated: false,
    });

    const unit = new TextEncoder().encode("あ"); // 3 bytes
    const total = MAX_INLINE_TEXT_BYTES + 30;
    const big = new Uint8Array(total);
    for (let i = 0; i + 3 <= total; i += 3) big.set(unit, i);
    // Pad trailing remainder with ASCII spaces so every byte is valid UTF-8
    for (let i = Math.floor(total / 3) * 3; i < total; i++) big[i] = 0x20;

    const result = classifyFile("large.log", big);
    expect(result.kind).toBe("text");
    if (result.kind === "text") {
      expect(result.truncated).toBe(true);
      expect(
        new TextEncoder().encode(result.text).byteLength,
      ).toBeLessThanOrEqual(INLINE_TEXT_PREVIEW_BYTES);
      expect(result.text).not.toContain("\ufffd");
    }
  });
});

describe("formatByteSize", () => {
  test("formats B, KB, MB, and GB cleanly", () => {
    expect(formatByteSize(0)).toBe("0 B");
    expect(formatByteSize(512)).toBe("512 B");
    expect(formatByteSize(1536)).toBe("1.5 KB");
    expect(formatByteSize(15 * 1024 * 1024)).toBe("15 MB");
    expect(formatByteSize(2.5 * 1024 * 1024 * 1024)).toBe("2.5 GB");
  });
});

describe("splitTextAroundLine", () => {
  test("splits first, middle, last lines and returns null when out of range", () => {
    const text = "one\ntwo\nthree";
    expect(splitTextAroundLine(text, 1)).toEqual({
      before: "",
      target: "one",
      after: "\ntwo\nthree",
    });
    expect(splitTextAroundLine(text, 2)).toEqual({
      before: "one\n",
      target: "two",
      after: "\nthree",
    });
    expect(splitTextAroundLine(text, 3)).toEqual({
      before: "one\ntwo\n",
      target: "three",
      after: "",
    });
    expect(splitTextAroundLine(text, 0)).toBeNull();
    expect(splitTextAroundLine(text, 4)).toBeNull();
  });
});
