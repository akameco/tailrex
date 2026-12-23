import { describe, expect, test } from "bun:test";
import {
  createTarArchive,
  extractFirstRegularFileFromTar,
} from "../web/src/core/tar";

const encoder = new TextEncoder();

describe("tar helpers", () => {
  test("round-trips a single ASCII regular file", () => {
    const content = encoder.encode("hello from tailrex\n");
    const archive = createTarArchive([{ name: "hello.txt", bytes: content }]);
    const extracted = extractFirstRegularFileFromTar(archive);
    expect(extracted).not.toBeNull();
    expect(extracted!.name).toBe("hello.txt");
    expect(extracted!.bytes).toEqual(content);
  });

  test("round-trips empty file", () => {
    const archive = createTarArchive([
      { name: "empty.bin", bytes: new Uint8Array(0) },
    ]);
    const extracted = extractFirstRegularFileFromTar(archive);
    expect(extracted).toEqual({
      name: "empty.bin",
      bytes: new Uint8Array(0),
    });
  });

  test("round-trips Japanese UTF-8 filenames via PAX header", () => {
    const content = encoder.encode("日本語テスト");
    const archive = createTarArchive([
      { name: "議事録_2026年12月.md", bytes: content },
    ]);
    const extracted = extractFirstRegularFileFromTar(archive);
    expect(extracted).not.toBeNull();
    expect(extracted!.name).toBe("議事録_2026年12月.md");
    expect(extracted!.bytes).toEqual(content);
  });

  test("round-trips long nested paths via PAX header and sanitizes traversal", () => {
    const longDir = "a".repeat(60) + "/" + "b".repeat(60);
    const content = encoder.encode("nested");
    const archive = createTarArchive([
      { name: `../../${longDir}/result.txt`, bytes: content },
    ]);
    const extracted = extractFirstRegularFileFromTar(archive);
    expect(extracted).not.toBeNull();
    expect(extracted!.name).toBe(`${longDir}/result.txt`);
    expect(extracted!.bytes).toEqual(content);
  });

  test("returns null for empty or truncated tar data", () => {
    expect(extractFirstRegularFileFromTar(new Uint8Array(0))).toBeNull();
    expect(extractFirstRegularFileFromTar(new Uint8Array(1024))).toBeNull();
    const archive = createTarArchive([
      { name: "cut.txt", bytes: encoder.encode("x".repeat(600)) },
    ]);
    expect(extractFirstRegularFileFromTar(archive.subarray(0, 700))).toBeNull();
  });
});
