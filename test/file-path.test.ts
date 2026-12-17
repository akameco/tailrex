import { describe, expect, test } from "bun:test";
import { extractFilePath, findFilePaths, stripGitDiffPrefix } from "../web/src/core/file-path";
import { findMatches } from "../web/src/core/search";
import { buildLinkSegments, extractLink, extractUrl, findLinks } from "../web/src/core/url";

describe("findFilePaths", () => {
  test("extracts relative, absolute, home, and file:// paths", () => {
    const text = "Saved out/report.pdf, ./shot.png, ../README.md, /tmp/rex-web/a.png, /etc/hosts, and ~/Desktop/note.txt.";
    expect(findFilePaths(text).map((m) => m.path)).toEqual([
      "out/report.pdf",
      "./shot.png",
      "../README.md",
      "/tmp/rex-web/a.png",
      "/etc/hosts",
      "~/Desktop/note.txt",
    ]);
  });

  test("splits :line, :line:col, and #Lline suffixes", () => {
    const text = "Error at src/app.ts:42:10, warning in web/src/core/url.ts:12 and docs/guide.md#L5.";
    expect(findFilePaths(text).map(({ path, line, column }) => ({ path, line, column }))).toEqual([
      { path: "src/app.ts", line: 42, column: 10 },
      { path: "web/src/core/url.ts", line: 12, column: null },
      { path: "docs/guide.md", line: 5, column: null },
    ]);
  });

  test("parses file:/// URLs and percent-decodes the pathname", () => {
    const text = "Open file:///Users/akameco/out%201.png#L3";
    expect(findFilePaths(text)).toEqual([
      { path: "/Users/akameco/out 1.png", line: 3, column: null, index: 5, length: 36 },
    ]);
  });

  test("extracts bare filenames with known extensions and key=value paths", () => {
    const text = "Created screenshot.png, package.json, error.log, --out=dist/app.js, saved=shot.webp";
    expect(findFilePaths(text).map((m) => ({ path: m.path, slice: text.slice(m.index, m.index + m.length) }))).toEqual([
      { path: "screenshot.png", slice: "screenshot.png" },
      { path: "package.json", slice: "package.json" },
      { path: "error.log", slice: "error.log" },
      { path: "dist/app.js", slice: "dist/app.js" },
      { path: "shot.webp", slice: "shot.webp" },
    ]);
  });

  test("avoids false positives on dates, ratios, MIME types, slash commands, scopes, dirs, and method calls", () => {
    const text =
      "2026/12/18 1/3 yes/no text/plain application/json @scope/pkg /help /compact src/components/ console.log('hi') foo.json()";
    expect(findFilePaths(text)).toEqual([]);
  });

  test("respects excluded ranges so paths inside URLs are not re-matched", () => {
    const text = "https://example.com/assets/logo.png and local/logo.png";
    const urlEnd = "https://example.com/assets/logo.png".length;
    expect(findFilePaths(text, [{ start: 0, end: urlEnd }]).map((m) => m.path)).toEqual(["local/logo.png"]);
  });
});

describe("extractFilePath", () => {
  test("handles spaces inside selection and extensionless known files", () => {
    expect(extractFilePath("  Screenshot 2026-12-18.png  ")).toEqual({
      path: "Screenshot 2026-12-18.png",
      line: null,
      column: null,
    });
    expect(extractFilePath('"/tmp/my report.pdf:4"')).toEqual({
      path: "/tmp/my report.pdf",
      line: 4,
      column: null,
    });
    expect(extractFilePath("Makefile")).toEqual({ path: "Makefile", line: null, column: null });
    expect(extractFilePath("hello world")).toBeNull();
    expect(extractFilePath("/help")).toBeNull();
  });
});

describe("stripGitDiffPrefix", () => {
  test("strips a/ and b/ prefixes only when followed by a relative path", () => {
    expect(stripGitDiffPrefix("a/web/src/app.ts")).toBe("web/src/app.ts");
    expect(stripGitDiffPrefix("b/README.md")).toBe("README.md");
    expect(stripGitDiffPrefix("src/app.ts")).toBeNull();
    expect(stripGitDiffPrefix("a/")).toBeNull();
  });
});

describe("link integration (url + file path)", () => {
  test("prefers URLs over embedded paths and builds link segments cleanly", () => {
    const text = "See https://example.com/a.png and out/report.pdf";
    expect(findLinks(text)).toEqual([
      { kind: "url", url: "https://example.com/a.png", index: 4, length: 25 },
      { kind: "file", path: "out/report.pdf", line: null, column: null, index: 34, length: 14 },
    ]);

    expect(extractLink("https://example.com/a.png")).toEqual({ kind: "url", url: "https://example.com/a.png" });
    expect(extractLink("out/report.pdf:10")).toEqual({ kind: "file", path: "out/report.pdf", line: 10, column: null });

    expect(buildLinkSegments(text, findMatches(text, "report"))).toEqual([
      { text: "See ", link: null, marked: false },
      { text: "https://example.com/a.png", link: { kind: "url", url: "https://example.com/a.png" }, marked: false },
      { text: " and ", link: null, marked: false },
      { text: "out/", link: { kind: "file", path: "out/report.pdf", line: null, column: null }, marked: false },
      { text: "report", link: { kind: "file", path: "out/report.pdf", line: null, column: null }, marked: true },
      { text: ".pdf", link: { kind: "file", path: "out/report.pdf", line: null, column: null }, marked: false },
    ]);
  });

  test("splits paths separated by Japanese punctuation without merging them", () => {
    const text =
      "dev/github.com/akameco/rex-web/docs/terminal.png、dev/github.com/akameco/rex-web/web/icon-512.png、dev/github.com/akameco/rex-web/web/icon.svg）。";
    expect(findFilePaths(text).map((m) => m.path)).toEqual([
      "dev/github.com/akameco/rex-web/docs/terminal.png",
      "dev/github.com/akameco/rex-web/web/icon-512.png",
      "dev/github.com/akameco/rex-web/web/icon.svg",
    ]);
  });

  test("joins hard-wrapped file paths and URLs across newlines and indentation without merging separate lines", () => {
    const wrappedPaths =
      "  dev/\n  github.com/akameco/rex-web/web/icon-512.png、dev/githu\n  b.com/akameco/rex-web/web/icon.svg";
    expect(findLinks(wrappedPaths).map((m) => (m.kind === "file" ? m.path : m.url))).toEqual([
      "dev/github.com/akameco/rex-web/web/icon-512.png",
      "dev/github.com/akameco/rex-web/web/icon.svg",
    ]);

    const segments = buildLinkSegments("open dev/githu\n  b.com/akameco/rex-web/web/icon.svg!", []);
    expect(segments.filter((s) => s.link !== null).map((s) => ({ text: s.text, link: s.link }))).toEqual([
      {
        text: "dev/githu\n  b.com/akameco/rex-web/web/icon.svg",
        link: { kind: "file", path: "dev/github.com/akameco/rex-web/web/icon.svg", line: null, column: null },
      },
    ]);

    expect(extractFilePath("dev/\n  github.com/akameco/rex-web/web/icon-512.png")).toEqual({
      path: "dev/github.com/akameco/rex-web/web/icon-512.png",
      line: null,
      column: null,
    });
    expect(extractFilePath("dev/githu\n  b.com/akameco/rex-web/web/icon.svg")).toEqual({
      path: "dev/github.com/akameco/rex-web/web/icon.svg",
      line: null,
      column: null,
    });
    expect(extractFilePath("Please open\nreadme.md")).toBeNull();
    expect(extractFilePath("/tmp/a.png\n/tmp/b.png")).toBeNull();

    expect(extractUrl("https://example.com/very/long/\n  path?x=1")).toBe("https://example.com/very/long/path?x=1");
    expect(extractUrl("https://a.example\nhttps://b.example")).toBeNull();

    const mixed = "https://example.com/very/long/\n  path?x=1\nhttps://a.example\nhttps://b.example\nPlease open\nreadme.md";
    expect(findLinks(mixed).map((m) => (m.kind === "url" ? m.url : m.path))).toEqual([
      "https://example.com/very/long/path?x=1",
      "https://a.example",
      "https://b.example",
      "readme.md",
    ]);
  });
});
