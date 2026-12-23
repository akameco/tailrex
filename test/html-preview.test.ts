import { describe, expect, test } from "bun:test";
import { htmlPreviewFrame } from "../server/html-preview";
import { defaultFileViewMode, isHtmlFile } from "../web/src/core/html-preview";

describe("isHtmlFile", () => {
  test("accepts .html and .htm in any case, and nothing else", () => {
    expect(isHtmlFile("/tmp/report.html")).toBe(true);
    expect(isHtmlFile("INDEX.HTM")).toBe(true);
    expect(isHtmlFile("icon.svg")).toBe(false);
    expect(isHtmlFile("App.vue")).toBe(false);
    expect(isHtmlFile("html")).toBe(false);
  });
});

describe("defaultFileViewMode", () => {
  test("HTML opens as a preview, unless the link names a line", () => {
    expect(defaultFileViewMode("a.html", null)).toBe("preview");
    expect(defaultFileViewMode("a.html", 12)).toBe("source");
    expect(defaultFileViewMode("a.ts", null)).toBe("source");
  });
});

describe("htmlPreviewFrame", () => {
  const cspOf = (response: Response) =>
    response.headers.get("content-security-policy")!;

  test("runs scripts in an opaque origin", () => {
    const csp = cspOf(htmlPreviewFrame());
    expect(csp).toContain("sandbox allow-scripts");
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain("'unsafe-inline'");
  });

  test("only the app and its configured embedders can frame it", () => {
    expect(cspOf(htmlPreviewFrame())).toEndWith("frame-ancestors 'self'");
    expect(cspOf(htmlPreviewFrame(["chrome-extension://abc"]))).toEndWith(
      "frame-ancestors 'self' chrome-extension://abc",
    );
  });
});
