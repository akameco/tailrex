import { describe, expect, test } from "bun:test";
import {
  CAMERA_PICKER_OPTIONS,
  FILE_PICKER_OPTIONS,
  PHOTO_PICKER_OPTIONS,
  buildDeliverySteps,
  isAiTuiTool,
  isImageFile,
  readInlineText,
} from "../web/src/core/upload-delivery";

describe("isAiTuiTool", () => {
  test("recognizes AI CLI tools and excludes shells and editors", () => {
    for (const tool of [
      "claude",
      "codex",
      "antigravity",
      "gemini",
      "opencode",
    ] as const) {
      expect(isAiTuiTool(tool)).toBe(true);
    }
    for (const tool of ["shell", "vim", "ssh", "process"] as const) {
      expect(isAiTuiTool(tool)).toBe(false);
    }
  });
});

describe("isImageFile", () => {
  test("detects images by MIME type or extension", () => {
    expect(
      isImageFile(new File(["x"], "shot.bin", { type: "image/png" })),
    ).toBe(true);
    expect(
      isImageFile(new File(["x"], "photo.bin", { type: "image/jpeg" })),
    ).toBe(true);
    for (const name of ["shot.png", "PHOTO.JPG", "clip.webp", "IMG_001.heic"]) {
      expect(isImageFile(new File(["x"], name, { type: "" }))).toBe(true);
    }
    expect(
      isImageFile(new File(["x"], "app.log", { type: "text/plain" })),
    ).toBe(false);
    expect(isImageFile(new File(["x"], "notes.txt", { type: "" }))).toBe(false);
  });
});

describe("readInlineText", () => {
  test("reads small text, log, json, and source files even without a MIME type", async () => {
    expect(
      await readInlineText(new File(["error line\n"], "app.log", { type: "" })),
    ).toBe("error line\n");
    expect(
      await readInlineText(
        new File(["hello"], "notes.txt", { type: "text/plain" }),
      ),
    ).toBe("hello");
    expect(
      await readInlineText(
        new File(['{"ok":true}'], "data.json", { type: "" }),
      ),
    ).toBe('{"ok":true}');
    expect(
      await readInlineText(
        new File(["export const x = 1;"], "mod.ts", { type: "" }),
      ),
    ).toBe("export const x = 1;");
  });

  test("normalizes CRLF and CR line endings to LF", async () => {
    expect(
      await readInlineText(
        new File(["a\r\nb\rc\n"], "win.log", { type: "text/plain" }),
      ),
    ).toBe("a\nb\nc\n");
  });

  test("returns null for images, empty files, oversized files, binary bytes, and bracketed paste escapes", async () => {
    expect(
      await readInlineText(
        new File(["png"], "shot.png", { type: "image/png" }),
      ),
    ).toBeNull();
    expect(
      await readInlineText(
        new File(["<svg/>"], "icon.svg", { type: "image/svg+xml" }),
      ),
    ).toBeNull();
    expect(
      await readInlineText(new File([], "empty.log", { type: "text/plain" })),
    ).toBeNull();
    expect(
      await readInlineText(
        new File(["123456"], "big.log", { type: "text/plain" }),
        5,
      ),
    ).toBeNull();
    expect(
      await readInlineText(
        new File([new Uint8Array([0x61, 0x00, 0x62])], "nul.log", {
          type: "text/plain",
        }),
      ),
    ).toBeNull();
    expect(
      await readInlineText(
        new File([new Uint8Array([0xff, 0xfe])], "bad.log", {
          type: "text/plain",
        }),
      ),
    ).toBeNull();
    expect(
      await readInlineText(
        new File(["before\x1b[200~after"], "esc1.log", { type: "text/plain" }),
      ),
    ).toBeNull();
    expect(
      await readInlineText(
        new File(["before\x1b[201~after"], "esc2.log", { type: "text/plain" }),
      ),
    ).toBeNull();
  });
});

describe("buildDeliverySteps", () => {
  test("pastes AI TUI image paths unquoted one by one and separates items with spaces", () => {
    for (const tool of ["claude", "codex", "antigravity"] as const) {
      expect(
        buildDeliverySteps(tool, [
          { kind: "image-path", path: "/tmp/tailrex/shot.png" },
          { kind: "image-path", path: "/tmp/tailrex/スクショ.png" },
        ]),
      ).toEqual([
        { kind: "paste", text: "/tmp/tailrex/shot.png" },
        { kind: "text", text: " " },
        { kind: "paste", text: "/tmp/tailrex/スクショ.png" },
        { kind: "text", text: " " },
      ]);
    }
  });

  test("pastes inline log contents and mixed uploads cleanly for AI TUI panes", () => {
    expect(
      buildDeliverySteps("claude", [
        { kind: "image-path", path: "/tmp/tailrex/スクショ.png" },
        { kind: "inline-text", text: "line1\nline2" },
        { kind: "file-path", path: "/tmp/tailrex/large archive.bin" },
      ]),
    ).toEqual([
      { kind: "paste", text: "/tmp/tailrex/スクショ.png" },
      { kind: "text", text: " " },
      { kind: "paste", text: "line1\nline2" },
      { kind: "text", text: " " },
      { kind: "paste", text: "'/tmp/tailrex/large archive.bin'" },
      { kind: "text", text: " " },
    ]);
  });

  test("quotes and joins all paths in a single paste for non-AI shell panes", () => {
    expect(buildDeliverySteps("shell", [])).toEqual([]);
    expect(
      buildDeliverySteps("shell", [
        { kind: "image-path", path: "/tmp/tailrex/shot.png" },
        { kind: "file-path", path: "/tmp/tailrex/my log.txt" },
      ]),
    ).toEqual([
      {
        kind: "paste",
        text: "/tmp/tailrex/shot.png '/tmp/tailrex/my log.txt' ",
      },
    ]);
  });
});

describe("file picker presets", () => {
  test("photo picker uses strict image/* accept without capture so Android opens the Photo Picker", () => {
    expect(PHOTO_PICKER_OPTIONS).toEqual({ accept: "image/*", multiple: true });
    expect(PHOTO_PICKER_OPTIONS.capture).toBeUndefined();
  });

  test("camera picker targets rear camera for single photo capture", () => {
    expect(CAMERA_PICKER_OPTIONS).toEqual({
      accept: "image/*",
      capture: "environment",
      multiple: false,
    });
  });

  test("file picker leaves accept and capture unset for all files", () => {
    expect(FILE_PICKER_OPTIONS).toEqual({ multiple: true });
    expect(FILE_PICKER_OPTIONS.accept).toBeUndefined();
    expect(FILE_PICKER_OPTIONS.capture).toBeUndefined();
  });
});
