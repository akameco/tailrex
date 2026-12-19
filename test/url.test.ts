import { describe, expect, test } from "bun:test";
import { extractUrl, findUrls, linkFromUri } from "../web/src/core/url";

describe("linkFromUri", () => {
  test("opens web pages and files from OSC 8 URIs", () => {
    expect(linkFromUri("https://bun.com/blog/bun-v1.5")).toEqual({
      kind: "url",
      url: "https://bun.com/blog/bun-v1.5",
    });
    expect(linkFromUri("file://mac.local/tmp/a%20b.txt")).toEqual({
      kind: "file",
      path: "/tmp/a b.txt",
      line: null,
      column: null,
    });
  });

  test("refuses other schemes and broken URIs", () => {
    expect(linkFromUri("javascript:alert(1)")).toBeNull();
    expect(linkFromUri("data:text/html,hi")).toBeNull();
    expect(linkFromUri("not a uri")).toBeNull();
    expect(linkFromUri("file:///%E0%A4%A")).toBeNull();
  });
});

describe("findUrls", () => {
  test("extracts multiple http and https URLs while stripping trailing punctuation", () => {
    const text =
      "See https://example.com/a, http://localhost:3000/b. Also 「https://example.org/c?x=1&y=2」。";
    expect(findUrls(text).map((match) => match.url)).toEqual([
      "https://example.com/a",
      "http://localhost:3000/b",
      "https://example.org/c?x=1&y=2",
    ]);
  });

  test("preserves balanced parentheses and drops unmatched outer closing brackets", () => {
    const text =
      "Wiki: (https://en.wikipedia.org/wiki/Foo_(bar)) and [doc](https://example.com/docs)";
    expect(findUrls(text).map((match) => match.url)).toEqual([
      "https://en.wikipedia.org/wiki/Foo_(bar)",
      "https://example.com/docs",
    ]);
  });

  test("rejects non-http schemes", () => {
    expect(
      findUrls("javascript:alert(1) data:text/plain,hi file:///etc/passwd"),
    ).toEqual([]);
  });
});

describe("extractUrl", () => {
  test("returns URL when selection is a single URL with optional whitespace or surrounding brackets", () => {
    expect(extractUrl("  (https://example.com/path)  ")).toBe(
      "https://example.com/path",
    );
    expect(extractUrl("https://example.com/a?b=1")).toBe(
      "https://example.com/a?b=1",
    );
  });

  test("returns null for sentences, multiline text, or multiple URLs", () => {
    expect(extractUrl("open https://example.com now")).toBeNull();
    expect(extractUrl("https://a.example\nhttps://b.example")).toBeNull();
    expect(extractUrl("https://a.example https://b.example")).toBeNull();
    expect(extractUrl("just text")).toBeNull();
  });
});
