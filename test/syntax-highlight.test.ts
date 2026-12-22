import { describe, expect, test } from "bun:test";
import { splitTextAroundLine } from "../web/src/core/file-preview";
import {
  MAX_HIGHLIGHT_CHARS,
  MAX_HIGHLIGHT_TOKENS,
  detectSyntaxLanguage,
  splitTokensAroundLine,
  tokenizeCode,
  type SyntaxLanguage,
  type SyntaxToken,
  type SyntaxTokenKind,
} from "../web/src/core/syntax-highlight";

function assertInvariants(input: string, tokens: SyntaxToken[] | null) {
  expect(tokens).not.toBeNull();
  const list = tokens!;
  expect(list.map((t) => t.text).join("")).toBe(input);
  for (let i = 0; i < list.length; i++) {
    expect(list[i]!.text.length).toBeGreaterThan(0);
    if (i > 0) {
      expect(list[i]!.kind).not.toBe(list[i - 1]!.kind);
    }
  }
}

function tokenKindOf(
  tokens: readonly SyntaxToken[],
  needle: string,
  occurrence = 0,
): SyntaxTokenKind | null {
  let seen = 0;
  for (const token of tokens) {
    if (token.text === needle) {
      if (seen === occurrence) return token.kind;
      seen += 1;
    }
  }
  return null;
}

describe("detectSyntaxLanguage", () => {
  test("maps common extensions and paths", () => {
    const cases: readonly [string, SyntaxLanguage][] = [
      ["src/app.ts", "typescript"],
      ["ui/App.tsx", "typescript"],
      ["mod.mts", "typescript"],
      ["mod.cts", "typescript"],
      ["index.js", "javascript"],
      ["view.jsx", "javascript"],
      ["run.mjs", "javascript"],
      ["run.cjs", "javascript"],
      ["package.json", "json"],
      ["tsconfig.jsonc", "json"],
      ["events.jsonl", "json"],
      ["index.html", "html"],
      ["page.htm", "html"],
      ["icon.svg", "html"],
      ["App.vue", "html"],
      ["App.svelte", "html"],
      ["Page.astro", "html"],
      ["style.css", "css"],
      ["theme.scss", "css"],
      ["vars.less", "css"],
      ["README.md", "markdown"],
      ["guide.markdown", "markdown"],
      ["doc.mdx", "markdown"],
      ["ci.yaml", "yaml"],
      ["ci.yml", "yaml"],
      ["bunfig.toml", "toml"],
      ["app.ini", "ini"],
      ["nginx.conf", "ini"],
      ["changes.diff", "diff"],
      ["fix.patch", "diff"],
      ["build.sh", "shell"],
      ["init.bash", "shell"],
      ["env.zsh", "shell"],
      ["cfg.fish", "shell"],
      ["main.py", "python"],
      ["types.pyi", "python"],
      ["app.rb", "ruby"],
      ["main.go", "go"],
      ["lib.rs", "rust"],
      ["build.zig", "zig"],
      ["vt/build.zig.zon", "zig"],
      ["main.c", "c"],
      ["main.h", "c"],
      ["main.cpp", "cpp"],
      ["main.hpp", "cpp"],
      ["Main.java", "java"],
      ["Main.kt", "kotlin"],
      ["App.swift", "swift"],
      ["main.dart", "dart"],
      ["index.php", "php"],
      ["init.lua", "lua"],
      ["app.ex", "elixir"],
      ["test.exs", "elixir"],
      ["stats.r", "r"],
      ["schema.sql", "sql"],
      ["rules.mk", "makefile"],
    ];
    for (const [fileName, expected] of cases) {
      expect(detectSyntaxLanguage(fileName)).toBe(expected);
    }
  });

  test("maps special filenames and dotfiles", () => {
    expect(detectSyntaxLanguage("Makefile")).toBe("makefile");
    expect(detectSyntaxLanguage("/repo/GNUmakefile")).toBe("makefile");
    expect(detectSyntaxLanguage("Makefile.inc")).toBe("makefile");
    expect(detectSyntaxLanguage("Dockerfile")).toBe("dockerfile");
    expect(detectSyntaxLanguage("Dockerfile.dev")).toBe("dockerfile");
    expect(detectSyntaxLanguage("Gemfile")).toBe("ruby");
    expect(detectSyntaxLanguage("Rakefile")).toBe("ruby");
    expect(detectSyntaxLanguage(".env")).toBe("ini");
    expect(detectSyntaxLanguage(".env.local")).toBe("ini");
    expect(detectSyntaxLanguage(".gitignore")).toBe("ini");
    expect(detectSyntaxLanguage(".editorconfig")).toBe("ini");
    expect(detectSyntaxLanguage(".zshrc")).toBe("shell");
    expect(detectSyntaxLanguage(".bashrc")).toBe("shell");
  });

  test("falls back to shebang for extensionless and plain text files", () => {
    expect(detectSyntaxLanguage("script", "#!/usr/bin/env bash\necho hi")).toBe(
      "shell",
    );
    expect(
      detectSyntaxLanguage("run.txt", "#!/usr/bin/env -S python3 -u\nprint(1)"),
    ).toBe("python");
    expect(
      detectSyntaxLanguage("cli", "#!/usr/bin/env bun\nconsole.log(1)"),
    ).toBe("typescript");
    expect(detectSyntaxLanguage("tool", "#!/usr/bin/node\n")).toBe(
      "javascript",
    );
    expect(detectSyntaxLanguage("notes.txt", "hello world")).toBeNull();
    expect(detectSyntaxLanguage("app.log", "INFO started")).toBeNull();
    expect(detectSyntaxLanguage("data.csv", "a,b,c")).toBeNull();
    expect(detectSyntaxLanguage("blob.unknown", "data")).toBeNull();
  });
});

describe("tokenizeCode", () => {
  test("highlights TypeScript keywords, types, templates, regex, and division", () => {
    const code = [
      "// greeting",
      "const msg: string = `hi ${user.name + foo({ a: `nested ${1}` })}`;",
      "const re = /foo\\/bar/g;",
      "const ratio = a / b / c;",
      "export function greet(x: MyType) { return x; }",
    ].join("\n");
    const tokens = tokenizeCode(code, "typescript");
    assertInvariants(code, tokens);
    expect(tokenKindOf(tokens!, "// greeting")).toBe("comment");
    expect(tokenKindOf(tokens!, "const")).toBe("keyword");
    expect(tokenKindOf(tokens!, "string")).toBe("type");
    expect(tokenKindOf(tokens!, "name")).toBe("property");
    expect(tokenKindOf(tokens!, "foo")).toBe("function");
    expect(tokenKindOf(tokens!, "${")).toBe("meta");
    expect(tokenKindOf(tokens!, "/foo\\/bar/g")).toBe("meta");
    expect(tokenKindOf(tokens!, "/")).toBe("operator");
    expect(tokenKindOf(tokens!, "MyType")).toBe("type");
    expect(tokenKindOf(tokens!, "greet")).toBe("function");
    expect(tokenKindOf(tokens!, "return")).toBe("keyword");
  });

  test("highlights JSON and JSONC keys, values, numbers, literals, and comments", () => {
    const code = `{\n  // comment\n  "name": "tailrex",\n  "count": -42.5,\n  "ok": true,\n  "empty": null\n}`;
    const tokens = tokenizeCode(code, "json");
    assertInvariants(code, tokens);
    expect(tokenKindOf(tokens!, "// comment")).toBe("comment");
    expect(tokenKindOf(tokens!, '"name"')).toBe("property");
    expect(tokenKindOf(tokens!, '"tailrex"')).toBe("string");
    expect(tokenKindOf(tokens!, "-42.5")).toBe("number");
    expect(tokenKindOf(tokens!, "true")).toBe("keyword");
    expect(tokenKindOf(tokens!, "null")).toBe("keyword");
  });

  test("highlights HTML/SVG with embedded script and style blocks", () => {
    const code = [
      "<!-- header -->",
      '<div class="box">',
      "  <style>.box { color: #ff00aa; }</style>",
      "  <script>const ok = true;</script>",
      "</div>",
    ].join("\n");
    const tokens = tokenizeCode(code, "html");
    assertInvariants(code, tokens);
    expect(tokenKindOf(tokens!, "<!-- header -->")).toBe("comment");
    expect(tokenKindOf(tokens!, "div")).toBe("tag");
    expect(tokenKindOf(tokens!, "class")).toBe("property");
    expect(tokenKindOf(tokens!, '"box"')).toBe("string");
    expect(tokenKindOf(tokens!, "color")).toBe("property");
    expect(tokenKindOf(tokens!, "#ff00aa")).toBe("number");
    expect(tokenKindOf(tokens!, "const")).toBe("keyword");
    expect(tokenKindOf(tokens!, "true")).toBe("number");
  });

  test("highlights CSS rules, custom properties, hex colors, units, and pseudo-elements", () => {
    const code = [
      "/* theme */",
      "@layer base {",
      "  .card:hover {",
      "    --fg: #12ab34;",
      "    padding: 12px 0.5rem;",
      "    color: var(--fg) !important;",
      "  }",
      "  #hero::backdrop { opacity: 50%; }",
      "}",
    ].join("\n");
    const tokens = tokenizeCode(code, "css");
    assertInvariants(code, tokens);
    expect(tokenKindOf(tokens!, "/* theme */")).toBe("comment");
    expect(tokenKindOf(tokens!, "@layer")).toBe("keyword");
    expect(tokenKindOf(tokens!, ".card")).toBe("type");
    expect(tokenKindOf(tokens!, ":hover")).toBe("meta");
    expect(tokenKindOf(tokens!, "--fg")).toBe("property");
    expect(tokenKindOf(tokens!, "#12ab34")).toBe("number");
    expect(tokenKindOf(tokens!, "12px")).toBe("number");
    expect(tokenKindOf(tokens!, "0.5rem")).toBe("number");
    expect(tokenKindOf(tokens!, "var")).toBe("function");
    expect(tokenKindOf(tokens!, "!important")).toBe("keyword");
    expect(tokenKindOf(tokens!, "#hero")).toBe("type");
    expect(tokenKindOf(tokens!, "::backdrop")).toBe("meta");
    expect(tokenKindOf(tokens!, "50%")).toBe("number");
  });

  test("highlights Python decorators, prefixed strings, and triple quotes", () => {
    const code = [
      "# note",
      "@cache",
      "def hello(name: str):",
      '    """doc"""',
      '    return f"hi {name}"',
      '    pat = r"\\d+"',
    ].join("\n");
    const tokens = tokenizeCode(code, "python");
    assertInvariants(code, tokens);
    expect(tokenKindOf(tokens!, "# note")).toBe("comment");
    expect(tokenKindOf(tokens!, "@cache")).toBe("tag");
    expect(tokenKindOf(tokens!, "def")).toBe("keyword");
    expect(tokenKindOf(tokens!, "hello")).toBe("function");
    expect(tokenKindOf(tokens!, "str")).toBe("type");
    expect(tokenKindOf(tokens!, '"""doc"""')).toBe("string");
    expect(tokenKindOf(tokens!, 'f"hi {name}"')).toBe("string");
    expect(tokenKindOf(tokens!, 'r"\\d+"')).toBe("string");
  });

  test("distinguishes Rust lifetimes from char literals and highlights raw strings and attributes", () => {
    const code = [
      "#[derive(Debug)]",
      "struct Foo<'a> {",
      "    ch: char,",
      "    s: &'a str,",
      "}",
      `let c = 'x';`,
      `let esc = '\\n';`,
      `let raw = r#"hello "world""#;`,
    ].join("\n");
    const tokens = tokenizeCode(code, "rust");
    assertInvariants(code, tokens);
    expect(tokenKindOf(tokens!, "#[derive")).toBe("tag");
    expect(tokenKindOf(tokens!, "'a")).toBe("meta");
    expect(tokenKindOf(tokens!, "'x'")).toBe("string");
    expect(tokenKindOf(tokens!, "'\\n'")).toBe("string");
    expect(tokenKindOf(tokens!, 'r#"hello "world""#')).toBe("string");
  });

  test("highlights Zig builtins, types, and multiline strings", () => {
    const code = [
      'const std = @import("std");',
      "pub fn add(a: u32, b: usize) u32 {",
      "    return a;",
      "}",
      "const banner =",
      "    \\\\hello zig",
      ";",
    ].join("\n");
    const tokens = tokenizeCode(code, "zig");
    assertInvariants(code, tokens);
    expect(tokenKindOf(tokens!, "@import")).toBe("tag");
    expect(tokenKindOf(tokens!, "pub")).toBe("keyword");
    expect(tokenKindOf(tokens!, "u32")).toBe("type");
    expect(tokenKindOf(tokens!, "usize")).toBe("type");
    expect(tokenKindOf(tokens!, "\\\\hello zig")).toBe("string");
  });

  test("highlights Shell assignments, quotes with variable expansion, and keywords", () => {
    const code = [
      "# deploy",
      'NAME="world"',
      `echo 'raw $NAME' "hi $NAME \${HOME}"`,
      "if true; then echo ok; fi",
    ].join("\n");
    const tokens = tokenizeCode(code, "shell");
    assertInvariants(code, tokens);
    expect(tokenKindOf(tokens!, "# deploy")).toBe("comment");
    expect(tokenKindOf(tokens!, "NAME")).toBe("property");
    expect(tokenKindOf(tokens!, "'raw $NAME'")).toBe("string");
    expect(tokenKindOf(tokens!, "$NAME")).toBe("property");
    expect(tokenKindOf(tokens!, "${HOME}")).toBe("property");
    expect(tokenKindOf(tokens!, "if")).toBe("keyword");
    expect(tokenKindOf(tokens!, "then")).toBe("keyword");
    expect(tokenKindOf(tokens!, "fi")).toBe("keyword");
  });

  test("highlights YAML, TOML, and INI", () => {
    const yaml = [
      "---",
      "name: tailrex # app",
      "enabled: true",
      "port: 7298",
      "script: |-",
      "  echo hello",
      "  true",
    ].join("\n");
    const yamlTokens = tokenizeCode(yaml, "yaml");
    assertInvariants(yaml, yamlTokens);
    expect(tokenKindOf(yamlTokens!, "---")).toBe("meta");
    expect(tokenKindOf(yamlTokens!, "name")).toBe("property");
    expect(tokenKindOf(yamlTokens!, "# app")).toBe("comment");
    expect(tokenKindOf(yamlTokens!, "true")).toBe("keyword");
    expect(tokenKindOf(yamlTokens!, "7298")).toBe("number");
    expect(tokenKindOf(yamlTokens!, "|-")).toBe("meta");
    expect(
      yamlTokens!.some(
        (t) => t.kind === "string" && t.text.includes("echo hello"),
      ),
    ).toBe(true);

    const toml = `[server]\nport = 8080\ndebug = false\nname = "rex" # ok\n`;
    const tomlTokens = tokenizeCode(toml, "toml");
    assertInvariants(toml, tomlTokens);
    expect(tokenKindOf(tomlTokens!, "[server]")).toBe("tag");
    expect(tokenKindOf(tomlTokens!, "port")).toBe("property");
    expect(tokenKindOf(tomlTokens!, "8080")).toBe("number");
    expect(tokenKindOf(tomlTokens!, "false")).toBe("keyword");
    expect(tokenKindOf(tomlTokens!, '"rex"')).toBe("string");
    expect(tokenKindOf(tomlTokens!, "# ok")).toBe("comment");

    const ini = "; comment\n[db]\nhost = localhost\n";
    const iniTokens = tokenizeCode(ini, "ini");
    assertInvariants(ini, iniTokens);
    expect(tokenKindOf(iniTokens!, "; comment")).toBe("comment");
    expect(tokenKindOf(iniTokens!, "[db]")).toBe("tag");
    expect(tokenKindOf(iniTokens!, "host")).toBe("property");
  });

  test("highlights Markdown headings, inline elements, and fenced code blocks", () => {
    const md = [
      "# Title",
      "See `code` and **bold** and [docs](https://example.com).",
      "```ts",
      "const n = 42;",
      "```",
    ].join("\n");
    const tokens = tokenizeCode(md, "markdown");
    assertInvariants(md, tokens);
    expect(tokenKindOf(tokens!, "# Title")).toBe("function");
    expect(tokenKindOf(tokens!, "`code`")).toBe("string");
    expect(tokenKindOf(tokens!, "**bold**")).toBe("meta");
    expect(tokenKindOf(tokens!, "[docs]")).toBe("function");
    expect(tokenKindOf(tokens!, "(https://example.com)")).toBe("string");
    expect(tokenKindOf(tokens!, "```ts\n")).toBe("meta");
    expect(tokenKindOf(tokens!, "const")).toBe("keyword");
    expect(tokenKindOf(tokens!, "42")).toBe("number");
    expect(tokenKindOf(tokens!, "```\n") ?? tokenKindOf(tokens!, "```")).toBe(
      "meta",
    );
  });

  test("highlights Diff, Makefile, Dockerfile, SQL, Go, C, and C++", () => {
    const diff =
      "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n";
    const diffTokens = tokenizeCode(diff, "diff");
    assertInvariants(diff, diffTokens);
    expect(tokenKindOf(diffTokens!, "@@ -1 +1 @@\n")).toBe("function");
    expect(tokenKindOf(diffTokens!, "-old\n")).toBe("removed");
    expect(tokenKindOf(diffTokens!, "+new\n")).toBe("added");

    const mk = ".PHONY: build\nCC := clang\nbuild:\n\t$(CC) -o out\n";
    const mkTokens = tokenizeCode(mk, "makefile");
    assertInvariants(mk, mkTokens);
    expect(tokenKindOf(mkTokens!, ".PHONY")).toBe("keyword");
    expect(tokenKindOf(mkTokens!, "CC")).toBe("property");
    expect(tokenKindOf(mkTokens!, "build")).toBe("function");
    expect(tokenKindOf(mkTokens!, "$(CC)")).toBe("property");

    const docker =
      "FROM oven/bun:1 AS base\nCOPY --from=base /app /app\nENV PORT=$PORT\n";
    const dockerTokens = tokenizeCode(docker, "dockerfile");
    assertInvariants(docker, dockerTokens);
    expect(tokenKindOf(dockerTokens!, "FROM")).toBe("keyword");
    expect(tokenKindOf(dockerTokens!, "AS")).toBe("keyword");
    expect(tokenKindOf(dockerTokens!, "--from")).toBe("meta");
    expect(tokenKindOf(dockerTokens!, "$PORT")).toBe("property");

    const sql = "select id, name from users where active = true -- filter\n";
    const sqlTokens = tokenizeCode(sql, "sql");
    assertInvariants(sql, sqlTokens);
    expect(tokenKindOf(sqlTokens!, "select")).toBe("keyword");
    expect(tokenKindOf(sqlTokens!, "true")).toBe("number");
    expect(tokenKindOf(sqlTokens!, "-- filter")).toBe("comment");

    const go = "package main\nfunc main() { s := `hi`; _ = s }\n";
    const goTokens = tokenizeCode(go, "go");
    assertInvariants(go, goTokens);
    expect(tokenKindOf(goTokens!, "package")).toBe("keyword");
    expect(tokenKindOf(goTokens!, "`hi`")).toBe("string");

    const cCode = "#include <stdio.h>\nint main() { return 0; }\n";
    const cTokens = tokenizeCode(cCode, "c");
    assertInvariants(cCode, cTokens);
    expect(tokenKindOf(cTokens!, "#include")).toBe("tag");
    expect(tokenKindOf(cTokens!, "int")).toBe("type");
    expect(tokenKindOf(cTokens!, "return")).toBe("keyword");

    const cpp = "#pragma once\nclass Widget { public: nullptr; };\n";
    const cppTokens = tokenizeCode(cpp, "cpp");
    assertInvariants(cpp, cppTokens);
    expect(tokenKindOf(cppTokens!, "#pragma")).toBe("tag");
    expect(tokenKindOf(cppTokens!, "class")).toBe("keyword");
    expect(tokenKindOf(cppTokens!, "nullptr")).toBe("number");
  });

  test("preserves exact text on unclosed constructs, multibyte chars, CRLF, and empty input", () => {
    expect(tokenizeCode("", "typescript")).toEqual([]);
    const samples: readonly [string, SyntaxLanguage][] = [
      ['const s = "日本語の未閉じ文字列', "typescript"],
      ["/* unclosed block comment 日本語", "c"],
      ["/* outer /* nested unclosed", "rust"],
      ["const t = `template ${unclosed", "javascript"],
      ["```ts\nconst x = 1;\n", "markdown"],
      ["const a = 1;\r\nconst b = 2;\r\n", "typescript"],
    ];
    for (const [sample, lang] of samples) {
      assertInvariants(sample, tokenizeCode(sample, lang));
    }
  });

  test("returns null when input exceeds char or token limits", () => {
    const tooLong = "a".repeat(MAX_HIGHLIGHT_CHARS + 1);
    expect(tokenizeCode(tooLong, "typescript")).toBeNull();

    const manyTokens = "a + ".repeat(Math.ceil(MAX_HIGHLIGHT_TOKENS / 2) + 10);
    expect(tokenizeCode(manyTokens, "typescript")).toBeNull();
  });
});

describe("splitTokensAroundLine", () => {
  test("splits tokens cleanly across lines including empty lines, CRLF, and multiline tokens", () => {
    const code = "/* line1\nline2\n*/\n\nconst x = 1;\r\nconst y = 2;";
    const tokens = tokenizeCode(code, "typescript")!;

    for (let line = 1; line <= 6; line++) {
      const textSplit = splitTextAroundLine(code, line);
      const tokenSplit = splitTokensAroundLine(tokens, line);
      expect(textSplit).not.toBeNull();
      expect(tokenSplit).not.toBeNull();
      expect(tokenSplit!.before.map((t) => t.text).join("")).toBe(
        textSplit!.before,
      );
      expect(tokenSplit!.target.map((t) => t.text).join("")).toBe(
        textSplit!.target,
      );
      expect(tokenSplit!.after.map((t) => t.text).join("")).toBe(
        textSplit!.after,
      );
    }

    const line2 = splitTokensAroundLine(tokens, 2)!;
    expect(line2.target).toEqual([{ kind: "comment", text: "line2" }]);

    expect(splitTokensAroundLine(tokens, 0)).toBeNull();
    expect(splitTokensAroundLine(tokens, -1)).toBeNull();
    expect(splitTokensAroundLine(tokens, 7)).toBeNull();
  });
});
