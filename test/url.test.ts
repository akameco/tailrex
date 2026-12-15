import { describe, expect, test } from "bun:test";
import { findMatches } from "../web/src/core/search";
import { buildTextSegments, extractUrl, findUrls } from "../web/src/core/url";

describe("findUrls", () => {
  test("extracts multiple http and https URLs while stripping trailing punctuation", () => {
    const text = "See https://example.com/a, http://localhost:3000/b. Also 「https://example.org/c?x=1&y=2」。";
    expect(findUrls(text).map((match) => match.url)).toEqual([
      "https://example.com/a",
      "http://localhost:3000/b",
      "https://example.org/c?x=1&y=2",
    ]);
  });

  test("preserves balanced parentheses and drops unmatched outer closing brackets", () => {
    const text = "Wiki: (https://en.wikipedia.org/wiki/Foo_(bar)) and [doc](https://example.com/docs)";
    expect(findUrls(text).map((match) => match.url)).toEqual([
      "https://en.wikipedia.org/wiki/Foo_(bar)",
      "https://example.com/docs",
    ]);
  });

  test("rejects non-http schemes", () => {
    expect(findUrls("javascript:alert(1) data:text/plain,hi file:///etc/passwd")).toEqual([]);
  });
});

describe("extractUrl", () => {
  test("returns URL when selection is a single URL with optional whitespace or surrounding brackets", () => {
    expect(extractUrl("  (https://example.com/path)  ")).toBe("https://example.com/path");
    expect(extractUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
  });

  test("returns null for sentences, multiline text, or multiple URLs", () => {
    expect(extractUrl("open https://example.com now")).toBeNull();
    expect(extractUrl("https://a.example\nhttps://b.example")).toBeNull();
    expect(extractUrl("https://a.example https://b.example")).toBeNull();
    expect(extractUrl("just text")).toBeNull();
  });
});

describe("buildTextSegments", () => {
  test("splits text cleanly when search matches overlap or cross URLs", () => {
    const text = "visit https://example.com/test now";
    expect(buildTextSegments(text, findMatches(text, "example"))).toEqual([
      { text: "visit ", url: null, marked: false },
      { text: "https://", url: "https://example.com/test", marked: false },
      { text: "example", url: "https://example.com/test", marked: true },
      { text: ".com/test", url: "https://example.com/test", marked: false },
      { text: " now", url: null, marked: false },
    ]);

    expect(buildTextSegments(text, findMatches(text, "https://exa"))).toEqual([
      { text: "visit ", url: null, marked: false },
      { text: "https://exa", url: "https://example.com/test", marked: true },
      { text: "mple.com/test", url: "https://example.com/test", marked: false },
      { text: " now", url: null, marked: false },
    ]);
  });
});
