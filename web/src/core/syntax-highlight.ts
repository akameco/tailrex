export type SyntaxLanguage =
  | "javascript"
  | "typescript"
  | "json"
  | "html"
  | "css"
  | "markdown"
  | "yaml"
  | "toml"
  | "ini"
  | "diff"
  | "shell"
  | "python"
  | "ruby"
  | "go"
  | "rust"
  | "zig"
  | "c"
  | "cpp"
  | "java"
  | "kotlin"
  | "swift"
  | "dart"
  | "php"
  | "lua"
  | "elixir"
  | "r"
  | "sql"
  | "makefile"
  | "dockerfile";

export type SyntaxTokenKind =
  | "plain"
  | "comment"
  | "keyword"
  | "string"
  | "number"
  | "type"
  | "function"
  | "property"
  | "tag"
  | "operator"
  | "meta"
  | "added"
  | "removed";

export type SyntaxToken = { kind: SyntaxTokenKind; text: string };

export const MAX_HIGHLIGHT_CHARS = 256 * 1024;
export const MAX_HIGHLIGHT_TOKENS = 50_000;

const EXTENSION_LANGUAGES: Readonly<Record<string, SyntaxLanguage>> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  jsonl: "json",
  html: "html",
  htm: "html",
  xml: "html",
  xhtml: "html",
  svg: "html",
  vue: "html",
  svelte: "html",
  astro: "html",
  css: "css",
  scss: "css",
  less: "css",
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  ini: "ini",
  conf: "ini",
  cfg: "ini",
  env: "ini",
  gitignore: "ini",
  editorconfig: "ini",
  diff: "diff",
  patch: "diff",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  fish: "shell",
  py: "python",
  pyi: "python",
  pyw: "python",
  rb: "ruby",
  rake: "ruby",
  gemspec: "ruby",
  go: "go",
  rs: "rust",
  zig: "zig",
  zon: "zig",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  swift: "swift",
  dart: "dart",
  php: "php",
  lua: "lua",
  ex: "elixir",
  exs: "elixir",
  r: "r",
  sql: "sql",
  mk: "makefile",
  dockerfile: "dockerfile",
};

const FENCE_ALIASES: Readonly<Record<string, SyntaxLanguage>> = {
  ...EXTENSION_LANGUAGES,
  typescript: "typescript",
  javascript: "javascript",
  python: "python",
  ruby: "ruby",
  rust: "rust",
  golang: "go",
  shell: "shell",
  shellscript: "shell",
  console: "shell",
  dockerfile: "dockerfile",
  docker: "dockerfile",
  makefile: "makefile",
  make: "makefile",
  markdown: "markdown",
  yaml: "yaml",
  toml: "toml",
  ini: "ini",
  json: "json",
  html: "html",
  css: "css",
  scss: "css",
  less: "css",
  diff: "diff",
  sql: "sql",
  "c++": "cpp",
  elixir: "elixir",
  java: "java",
  kotlin: "kotlin",
  swift: "swift",
  dart: "dart",
  php: "php",
  lua: "lua",
  zig: "zig",
};

const SHEBANG_LANGUAGES: Readonly<Record<string, SyntaxLanguage>> = {
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  fish: "shell",
  dash: "shell",
  ash: "shell",
  python: "python",
  python3: "python",
  python2: "python",
  ruby: "ruby",
  node: "javascript",
  deno: "javascript",
  bun: "typescript",
  tsx: "typescript",
  "ts-node": "typescript",
  php: "php",
  lua: "lua",
  elixir: "elixir",
};

const PLAIN_TEXT_EXTENSIONS = new Set(["txt", "log", "csv", "tsv"]);
const PLAIN_TEXT_NAMES = new Set(["license", "changelog"]);

const SHELL_DOTFILES = new Set([
  ".bashrc",
  ".zshrc",
  ".bash_profile",
  ".zprofile",
  ".profile",
]);

function detectSpecialName(base: string): SyntaxLanguage | null {
  if (
    base === "makefile" ||
    base === "gnumakefile" ||
    base.startsWith("makefile.")
  ) {
    return "makefile";
  }
  if (base === "dockerfile" || base.startsWith("dockerfile.")) {
    return "dockerfile";
  }
  if (base === "gemfile" || base === "rakefile") return "ruby";
  if (
    base === ".env" ||
    base.startsWith(".env.") ||
    base === ".gitignore" ||
    base === ".editorconfig"
  ) {
    return "ini";
  }
  if (SHELL_DOTFILES.has(base)) return "shell";
  return null;
}

function detectShebang(text: string): SyntaxLanguage | null {
  if (!text.startsWith("#!")) return null;
  const nl = text.indexOf("\n");
  const firstLine = (nl < 0 ? text : text.slice(0, nl)).slice(2).trim();
  const parts = firstLine.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  const first = parts[0]!;
  const binName = first.slice(first.lastIndexOf("/") + 1).toLowerCase();
  if (binName === "env") {
    for (let i = 1; i < parts.length; i++) {
      const arg = parts[i]!;
      if (arg === "-S" || arg === "-i" || arg.startsWith("-")) continue;
      if (arg.includes("=")) continue;
      const target = arg.slice(arg.lastIndexOf("/") + 1).toLowerCase();
      return SHEBANG_LANGUAGES[target] ?? null;
    }
    return null;
  }
  return SHEBANG_LANGUAGES[binName] ?? null;
}

export function detectSyntaxLanguage(
  fileName: string,
  text?: string,
): SyntaxLanguage | null {
  const base = fileName.slice(fileName.lastIndexOf("/") + 1).toLowerCase();
  const special = detectSpecialName(base);
  if (special) return special;

  const dot = base.lastIndexOf(".");
  const ext =
    dot >= 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : "";

  if (ext) {
    const mapped = EXTENSION_LANGUAGES[ext];
    if (mapped) return mapped;
  }

  if (
    text &&
    (!ext || PLAIN_TEXT_EXTENSIONS.has(ext) || PLAIN_TEXT_NAMES.has(base))
  ) {
    return detectShebang(text);
  }
  return null;
}

function resolveFenceLanguage(info: string): SyntaxLanguage | null {
  const trimmed = info.trim();
  if (!trimmed) return null;
  const lang = trimmed.split(/[\s{,]/, 1)[0]?.toLowerCase() ?? "";
  return FENCE_ALIASES[lang] ?? null;
}

class TokenWriter {
  readonly tokens: SyntaxToken[] = [];
  overflow = false;

  emit(kind: SyntaxTokenKind, text: string): void {
    if (this.overflow || text.length === 0) return;
    const last = this.tokens[this.tokens.length - 1];
    if (last && last.kind === kind) {
      last.text += text;
      return;
    }
    if (this.tokens.length >= MAX_HIGHLIGHT_TOKENS) {
      this.overflow = true;
      return;
    }
    this.tokens.push({ kind, text });
  }
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isHexDigit(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 70) ||
    (code >= 97 && code <= 102)
  );
}

function isAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isIdentStart(code: number): boolean {
  return isAlpha(code) || code === 95;
}

function isIdentPart(code: number): boolean {
  return isAlpha(code) || isDigit(code) || code === 95;
}

function isWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function isHorizontalSpace(code: number): boolean {
  return code === 32 || code === 9;
}

function isPascalCase(word: string): boolean {
  if (word.length < 2) return false;
  const first = word.charCodeAt(0);
  if (first < 65 || first > 90) return false;
  for (let i = 1; i < word.length; i++) {
    const c = word.charCodeAt(i);
    if (c >= 97 && c <= 122) return true;
  }
  return false;
}

function findLineEnd(text: string, start: number): number {
  const nl = text.indexOf("\n", start);
  return nl < 0 ? text.length : nl;
}

function scanQuoted(
  text: string,
  start: number,
  quote: string,
  allowNewline: boolean,
  allowEscape = true,
): number {
  const len = text.length;
  let i = start + quote.length;
  while (i < len) {
    const ch = text[i]!;
    if (allowEscape && ch === "\\") {
      i += i + 1 < len ? 2 : 1;
      continue;
    }
    if (!allowNewline && ch === "\n") return i;
    if (ch === quote) return i + 1;
    i += 1;
  }
  return len;
}

function scanTripleQuoted(text: string, start: number, quote: string): number {
  const len = text.length;
  let i = start + 3;
  while (i < len) {
    if (text[i] === "\\") {
      i += i + 1 < len ? 2 : 1;
      continue;
    }
    if (text.startsWith(quote, i)) return i + 3;
    i += 1;
  }
  return len;
}

function scanBlockComment(
  text: string,
  start: number,
  open: string,
  close: string,
  nested: boolean,
): number {
  const len = text.length;
  let i = start + open.length;
  let depth = 1;
  while (i < len) {
    if (nested && text.startsWith(open, i)) {
      depth += 1;
      i += open.length;
      continue;
    }
    if (text.startsWith(close, i)) {
      depth -= 1;
      i += close.length;
      if (depth === 0) return i;
      continue;
    }
    i += 1;
  }
  return len;
}

function scanNumber(text: string, start: number): number {
  const len = text.length;
  let i = start;
  if (text[i] === "0" && i + 1 < len) {
    const next = text[i + 1]!.toLowerCase();
    if (next === "x" || next === "b" || next === "o") {
      i += 2;
      while (i < len) {
        const c = text.charCodeAt(i);
        if (next === "x" ? isHexDigit(c) || c === 95 : isDigit(c) || c === 95) {
          i += 1;
        } else {
          break;
        }
      }
      while (i < len && isIdentPart(text.charCodeAt(i))) i += 1;
      return i;
    }
  }
  while (i < len && (isDigit(text.charCodeAt(i)) || text[i] === "_")) i += 1;
  if (
    i + 1 < len &&
    text[i] === "." &&
    isDigit(text.charCodeAt(i + 1)) &&
    text[i + 1] !== "."
  ) {
    i += 1;
    while (i < len && (isDigit(text.charCodeAt(i)) || text[i] === "_")) i += 1;
  }
  if (i < len && (text[i] === "e" || text[i] === "E")) {
    let j = i + 1;
    if (j < len && (text[j] === "+" || text[j] === "-")) j += 1;
    if (j < len && isDigit(text.charCodeAt(j))) {
      i = j;
      while (i < len && (isDigit(text.charCodeAt(i)) || text[i] === "_"))
        i += 1;
    }
  }
  while (i < len && isIdentStart(text.charCodeAt(i))) i += 1;
  while (i < len && isDigit(text.charCodeAt(i))) i += 1;
  return i;
}

function nextNonSpaceChar(
  text: string,
  from: number,
  end = text.length,
): string {
  let i = from;
  while (i < end && isWhitespace(text.charCodeAt(i))) i += 1;
  return i < end ? text[i]! : "";
}

function isLineStart(text: string, index: number): boolean {
  let i = index - 1;
  while (i >= 0 && isHorizontalSpace(text.charCodeAt(i))) i -= 1;
  return i < 0 || text[i] === "\n";
}

type CodeLangSpec = {
  keywords: ReadonlySet<string>;
  constants: ReadonlySet<string>;
  types: ReadonlySet<string>;
  slashComments?: boolean;
  hashComments?: boolean;
  dashComments?: boolean;
  blockComments?: boolean;
  nestedBlockComments?: boolean;
  luaBlockComments?: boolean;
  shebang?: boolean;
  singleQuoteStrings?: boolean;
  doubleQuoteMultiline?: boolean;
  tripleQuotes?: boolean;
  templateLiterals?: boolean;
  backtickRawStrings?: boolean;
  regexLiterals?: boolean;
  preprocessor?: boolean;
  rustAttributes?: boolean;
  rustLifetimes?: boolean;
  rustRawStrings?: boolean;
  pythonPrefixes?: boolean;
  zigMultilineStrings?: boolean;
  decorators?: boolean;
  phpVars?: boolean;
  caseInsensitiveKeywords?: boolean;
  allowDollarIdent?: boolean;
  identHyphen?: boolean;
};

const JS_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "finally",
  "for",
  "from",
  "function",
  "get",
  "if",
  "import",
  "in",
  "instanceof",
  "let",
  "new",
  "of",
  "return",
  "set",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

const TS_KEYWORDS = new Set([
  ...JS_KEYWORDS,
  "abstract",
  "declare",
  "implements",
  "infer",
  "interface",
  "is",
  "keyof",
  "module",
  "namespace",
  "override",
  "private",
  "protected",
  "public",
  "readonly",
  "satisfies",
  "type",
]);

const JS_CONSTANTS = new Set([
  "true",
  "false",
  "null",
  "undefined",
  "NaN",
  "Infinity",
]);

const JS_TYPES = new Set([
  "Array",
  "BigInt",
  "Boolean",
  "Date",
  "Error",
  "Map",
  "Number",
  "Object",
  "Promise",
  "RegExp",
  "Set",
  "String",
  "Symbol",
  "Uint8Array",
  "WeakMap",
  "WeakSet",
  "any",
  "bigint",
  "boolean",
  "never",
  "number",
  "object",
  "string",
  "symbol",
  "unknown",
]);

const REGEX_PREV_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "typeof",
  "in",
  "of",
  "await",
  "yield",
  "new",
  "delete",
  "void",
  "else",
  "do",
]);

const CODE_SPECS: Readonly<Record<string, CodeLangSpec>> = {
  javascript: {
    keywords: JS_KEYWORDS,
    constants: JS_CONSTANTS,
    types: JS_TYPES,
    slashComments: true,
    blockComments: true,
    shebang: true,
    singleQuoteStrings: true,
    templateLiterals: true,
    regexLiterals: true,
    decorators: true,
    allowDollarIdent: true,
  },
  typescript: {
    keywords: TS_KEYWORDS,
    constants: JS_CONSTANTS,
    types: JS_TYPES,
    slashComments: true,
    blockComments: true,
    shebang: true,
    singleQuoteStrings: true,
    templateLiterals: true,
    regexLiterals: true,
    decorators: true,
    allowDollarIdent: true,
  },
  python: {
    keywords: new Set([
      "and",
      "as",
      "assert",
      "async",
      "await",
      "break",
      "class",
      "continue",
      "def",
      "del",
      "elif",
      "else",
      "except",
      "finally",
      "for",
      "from",
      "global",
      "if",
      "import",
      "in",
      "is",
      "lambda",
      "match",
      "nonlocal",
      "not",
      "or",
      "pass",
      "raise",
      "return",
      "try",
      "while",
      "with",
      "yield",
      "case",
    ]),
    constants: new Set(["True", "False", "None"]),
    types: new Set([
      "bool",
      "bytes",
      "dict",
      "float",
      "frozenset",
      "int",
      "list",
      "object",
      "set",
      "str",
      "tuple",
      "type",
    ]),
    hashComments: true,
    shebang: true,
    singleQuoteStrings: true,
    tripleQuotes: true,
    pythonPrefixes: true,
    decorators: true,
  },
  ruby: {
    keywords: new Set([
      "alias",
      "and",
      "begin",
      "break",
      "case",
      "class",
      "def",
      "defined?",
      "do",
      "else",
      "elsif",
      "end",
      "ensure",
      "for",
      "if",
      "in",
      "module",
      "next",
      "not",
      "or",
      "redo",
      "rescue",
      "retry",
      "return",
      "self",
      "super",
      "then",
      "undef",
      "unless",
      "until",
      "when",
      "while",
      "yield",
    ]),
    constants: new Set(["true", "false", "nil"]),
    types: new Set(["Array", "Hash", "Integer", "String", "Symbol"]),
    hashComments: true,
    shebang: true,
    singleQuoteStrings: true,
    doubleQuoteMultiline: true,
  },
  go: {
    keywords: new Set([
      "break",
      "case",
      "chan",
      "const",
      "continue",
      "default",
      "defer",
      "else",
      "fallthrough",
      "for",
      "func",
      "go",
      "goto",
      "if",
      "import",
      "interface",
      "map",
      "package",
      "range",
      "return",
      "select",
      "struct",
      "switch",
      "type",
      "var",
    ]),
    constants: new Set(["true", "false", "nil", "iota"]),
    types: new Set([
      "any",
      "bool",
      "byte",
      "comparable",
      "error",
      "float32",
      "float64",
      "int",
      "int8",
      "int16",
      "int32",
      "int64",
      "rune",
      "string",
      "uint",
      "uint8",
      "uint16",
      "uint32",
      "uint64",
      "uintptr",
    ]),
    slashComments: true,
    blockComments: true,
    singleQuoteStrings: true,
    backtickRawStrings: true,
  },
  rust: {
    keywords: new Set([
      "as",
      "async",
      "await",
      "break",
      "const",
      "continue",
      "crate",
      "dyn",
      "else",
      "enum",
      "extern",
      "fn",
      "for",
      "if",
      "impl",
      "in",
      "let",
      "loop",
      "match",
      "mod",
      "move",
      "mut",
      "pub",
      "ref",
      "return",
      "self",
      "Self",
      "static",
      "struct",
      "super",
      "trait",
      "type",
      "unsafe",
      "use",
      "where",
      "while",
    ]),
    constants: new Set(["true", "false"]),
    types: new Set([
      "bool",
      "char",
      "f32",
      "f64",
      "i8",
      "i16",
      "i32",
      "i64",
      "i128",
      "isize",
      "str",
      "String",
      "Option",
      "Result",
      "Vec",
      "Box",
      "u8",
      "u16",
      "u32",
      "u64",
      "u128",
      "usize",
    ]),
    slashComments: true,
    blockComments: true,
    nestedBlockComments: true,
    doubleQuoteMultiline: true,
    rustAttributes: true,
    rustLifetimes: true,
    rustRawStrings: true,
  },
  zig: {
    keywords: new Set([
      "addrspace",
      "align",
      "allowzero",
      "and",
      "anyframe",
      "anytype",
      "asm",
      "async",
      "await",
      "break",
      "callconv",
      "catch",
      "comptime",
      "const",
      "continue",
      "defer",
      "else",
      "enum",
      "errdefer",
      "error",
      "export",
      "extern",
      "fn",
      "for",
      "if",
      "inline",
      "linksection",
      "noalias",
      "noinline",
      "nosuspend",
      "opaque",
      "or",
      "orelse",
      "packed",
      "pub",
      "resume",
      "return",
      "struct",
      "suspend",
      "switch",
      "test",
      "threadlocal",
      "try",
      "union",
      "unreachable",
      "usingnamespace",
      "var",
      "volatile",
      "while",
    ]),
    constants: new Set(["true", "false", "null", "undefined"]),
    types: new Set([
      "anyerror",
      "anyopaque",
      "bool",
      "comptime_float",
      "comptime_int",
      "f16",
      "f32",
      "f64",
      "f128",
      "i8",
      "i16",
      "i32",
      "i64",
      "i128",
      "isize",
      "noreturn",
      "type",
      "u1",
      "u8",
      "u16",
      "u32",
      "u64",
      "u128",
      "usize",
      "void",
    ]),
    slashComments: true,
    singleQuoteStrings: true,
    zigMultilineStrings: true,
    decorators: true,
  },
  c: {
    keywords: new Set([
      "auto",
      "break",
      "case",
      "const",
      "continue",
      "default",
      "do",
      "else",
      "enum",
      "extern",
      "for",
      "goto",
      "if",
      "inline",
      "register",
      "restrict",
      "return",
      "sizeof",
      "static",
      "struct",
      "switch",
      "typedef",
      "union",
      "volatile",
      "while",
    ]),
    constants: new Set(["true", "false", "NULL"]),
    types: new Set([
      "bool",
      "char",
      "double",
      "float",
      "int",
      "int8_t",
      "int16_t",
      "int32_t",
      "int64_t",
      "long",
      "short",
      "signed",
      "size_t",
      "ssize_t",
      "uint8_t",
      "uint16_t",
      "uint32_t",
      "uint64_t",
      "unsigned",
      "void",
    ]),
    slashComments: true,
    blockComments: true,
    singleQuoteStrings: true,
    preprocessor: true,
  },
  cpp: {
    keywords: new Set([
      "alignas",
      "alignof",
      "auto",
      "break",
      "case",
      "catch",
      "class",
      "concept",
      "const",
      "consteval",
      "constexpr",
      "constinit",
      "continue",
      "co_await",
      "co_return",
      "co_yield",
      "decltype",
      "default",
      "delete",
      "do",
      "else",
      "enum",
      "explicit",
      "export",
      "extern",
      "for",
      "friend",
      "goto",
      "if",
      "inline",
      "mutable",
      "namespace",
      "new",
      "noexcept",
      "operator",
      "override",
      "private",
      "protected",
      "public",
      "requires",
      "return",
      "sizeof",
      "static",
      "struct",
      "switch",
      "template",
      "this",
      "throw",
      "try",
      "typedef",
      "typename",
      "union",
      "using",
      "virtual",
      "volatile",
      "while",
    ]),
    constants: new Set(["true", "false", "nullptr", "NULL"]),
    types: new Set([
      "bool",
      "char",
      "double",
      "float",
      "int",
      "int8_t",
      "int16_t",
      "int32_t",
      "int64_t",
      "long",
      "short",
      "size_t",
      "string",
      "uint8_t",
      "uint16_t",
      "uint32_t",
      "uint64_t",
      "unsigned",
      "vector",
      "void",
    ]),
    slashComments: true,
    blockComments: true,
    singleQuoteStrings: true,
    preprocessor: true,
  },
  java: {
    keywords: new Set([
      "abstract",
      "break",
      "case",
      "catch",
      "class",
      "continue",
      "default",
      "do",
      "else",
      "enum",
      "extends",
      "final",
      "finally",
      "for",
      "if",
      "implements",
      "import",
      "instanceof",
      "interface",
      "native",
      "new",
      "package",
      "private",
      "protected",
      "public",
      "record",
      "return",
      "sealed",
      "static",
      "super",
      "switch",
      "synchronized",
      "this",
      "throw",
      "throws",
      "transient",
      "try",
      "var",
      "void",
      "volatile",
      "while",
    ]),
    constants: new Set(["true", "false", "null"]),
    types: new Set([
      "boolean",
      "byte",
      "char",
      "double",
      "float",
      "int",
      "long",
      "short",
      "String",
      "Object",
      "void",
    ]),
    slashComments: true,
    blockComments: true,
    singleQuoteStrings: true,
    tripleQuotes: true,
    decorators: true,
  },
  kotlin: {
    keywords: new Set([
      "abstract",
      "as",
      "break",
      "by",
      "class",
      "companion",
      "const",
      "continue",
      "data",
      "do",
      "else",
      "enum",
      "for",
      "fun",
      "if",
      "import",
      "in",
      "init",
      "interface",
      "internal",
      "is",
      "object",
      "open",
      "override",
      "package",
      "private",
      "protected",
      "public",
      "return",
      "sealed",
      "super",
      "suspend",
      "this",
      "throw",
      "try",
      "typealias",
      "val",
      "var",
      "when",
      "while",
    ]),
    constants: new Set(["true", "false", "null"]),
    types: new Set([
      "Any",
      "Boolean",
      "Byte",
      "Char",
      "Double",
      "Float",
      "Int",
      "Long",
      "Nothing",
      "Short",
      "String",
      "Unit",
    ]),
    slashComments: true,
    blockComments: true,
    nestedBlockComments: true,
    singleQuoteStrings: true,
    tripleQuotes: true,
    decorators: true,
  },
  swift: {
    keywords: new Set([
      "actor",
      "as",
      "async",
      "await",
      "break",
      "case",
      "catch",
      "class",
      "continue",
      "default",
      "defer",
      "do",
      "else",
      "enum",
      "extension",
      "fallthrough",
      "fileprivate",
      "for",
      "func",
      "guard",
      "if",
      "import",
      "in",
      "init",
      "internal",
      "is",
      "let",
      "mutating",
      "open",
      "override",
      "private",
      "protocol",
      "public",
      "repeat",
      "return",
      "self",
      "static",
      "struct",
      "super",
      "switch",
      "throw",
      "throws",
      "try",
      "typealias",
      "var",
      "where",
      "while",
    ]),
    constants: new Set(["true", "false", "nil"]),
    types: new Set([
      "Any",
      "Bool",
      "Character",
      "Double",
      "Float",
      "Int",
      "String",
      "Void",
    ]),
    slashComments: true,
    blockComments: true,
    nestedBlockComments: true,
    tripleQuotes: true,
    decorators: true,
  },
  dart: {
    keywords: new Set([
      "abstract",
      "as",
      "async",
      "await",
      "break",
      "case",
      "catch",
      "class",
      "const",
      "continue",
      "default",
      "do",
      "else",
      "enum",
      "extends",
      "factory",
      "final",
      "finally",
      "for",
      "get",
      "if",
      "implements",
      "import",
      "in",
      "is",
      "late",
      "mixin",
      "new",
      "on",
      "override",
      "part",
      "required",
      "return",
      "set",
      "static",
      "super",
      "switch",
      "this",
      "throw",
      "try",
      "typedef",
      "var",
      "void",
      "while",
      "with",
      "yield",
    ]),
    constants: new Set(["true", "false", "null"]),
    types: new Set([
      "bool",
      "double",
      "dynamic",
      "Future",
      "int",
      "List",
      "Map",
      "num",
      "Object",
      "Set",
      "String",
      "void",
    ]),
    slashComments: true,
    blockComments: true,
    singleQuoteStrings: true,
    tripleQuotes: true,
    decorators: true,
  },
  php: {
    keywords: new Set([
      "abstract",
      "and",
      "array",
      "as",
      "break",
      "case",
      "catch",
      "class",
      "const",
      "continue",
      "declare",
      "default",
      "do",
      "echo",
      "else",
      "elseif",
      "enum",
      "extends",
      "final",
      "finally",
      "fn",
      "for",
      "foreach",
      "function",
      "global",
      "if",
      "implements",
      "include",
      "interface",
      "match",
      "namespace",
      "new",
      "or",
      "private",
      "protected",
      "public",
      "readonly",
      "require",
      "return",
      "static",
      "switch",
      "throw",
      "trait",
      "try",
      "use",
      "var",
      "while",
    ]),
    constants: new Set(["true", "false", "null"]),
    types: new Set([
      "bool",
      "float",
      "int",
      "iterable",
      "mixed",
      "never",
      "object",
      "string",
      "void",
    ]),
    slashComments: true,
    hashComments: true,
    blockComments: true,
    shebang: true,
    singleQuoteStrings: true,
    doubleQuoteMultiline: true,
    phpVars: true,
  },
  lua: {
    keywords: new Set([
      "and",
      "break",
      "do",
      "else",
      "elseif",
      "end",
      "for",
      "function",
      "goto",
      "if",
      "in",
      "local",
      "not",
      "or",
      "repeat",
      "return",
      "then",
      "until",
      "while",
    ]),
    constants: new Set(["true", "false", "nil"]),
    types: new Set(),
    dashComments: true,
    luaBlockComments: true,
    shebang: true,
    singleQuoteStrings: true,
  },
  elixir: {
    keywords: new Set([
      "after",
      "alias",
      "and",
      "case",
      "catch",
      "cond",
      "def",
      "defimpl",
      "defmacro",
      "defmodule",
      "defp",
      "defprotocol",
      "defstruct",
      "do",
      "else",
      "end",
      "fn",
      "for",
      "if",
      "import",
      "in",
      "not",
      "or",
      "quote",
      "raise",
      "receive",
      "require",
      "rescue",
      "try",
      "unless",
      "unquote",
      "use",
      "when",
      "with",
    ]),
    constants: new Set(["true", "false", "nil"]),
    types: new Set(),
    hashComments: true,
    shebang: true,
    singleQuoteStrings: true,
    doubleQuoteMultiline: true,
    tripleQuotes: true,
    decorators: true,
  },
  r: {
    keywords: new Set([
      "break",
      "else",
      "for",
      "function",
      "if",
      "in",
      "next",
      "repeat",
      "return",
      "while",
    ]),
    constants: new Set(["TRUE", "FALSE", "NULL", "NA", "NaN", "Inf"]),
    types: new Set(),
    hashComments: true,
    shebang: true,
    singleQuoteStrings: true,
  },
  sql: {
    keywords: new Set([
      "ADD",
      "ALL",
      "ALTER",
      "AND",
      "AS",
      "ASC",
      "BETWEEN",
      "BY",
      "CASE",
      "CHECK",
      "COLUMN",
      "CONSTRAINT",
      "CREATE",
      "CROSS",
      "DATABASE",
      "DEFAULT",
      "DELETE",
      "DESC",
      "DISTINCT",
      "DROP",
      "ELSE",
      "END",
      "EXISTS",
      "FOREIGN",
      "FROM",
      "FULL",
      "GROUP",
      "HAVING",
      "IN",
      "INDEX",
      "INNER",
      "INSERT",
      "INTO",
      "IS",
      "JOIN",
      "KEY",
      "LEFT",
      "LIKE",
      "LIMIT",
      "NOT",
      "OFFSET",
      "ON",
      "OR",
      "ORDER",
      "OUTER",
      "PRIMARY",
      "REFERENCES",
      "RIGHT",
      "SELECT",
      "SET",
      "TABLE",
      "THEN",
      "UNION",
      "UNIQUE",
      "UPDATE",
      "VALUES",
      "VIEW",
      "WHEN",
      "WHERE",
      "WITH",
    ]),
    constants: new Set(["TRUE", "FALSE", "NULL"]),
    types: new Set([
      "BIGINT",
      "BLOB",
      "BOOLEAN",
      "CHAR",
      "DATE",
      "DATETIME",
      "DECIMAL",
      "DOUBLE",
      "FLOAT",
      "INT",
      "INTEGER",
      "JSON",
      "JSONB",
      "NUMERIC",
      "REAL",
      "TEXT",
      "TIME",
      "TIMESTAMP",
      "UUID",
      "VARCHAR",
    ]),
    dashComments: true,
    blockComments: true,
    singleQuoteStrings: true,
    backtickRawStrings: true,
    caseInsensitiveKeywords: true,
  },
};

function scanRustRawString(text: string, start: number): number | null {
  const len = text.length;
  let i = start;
  if (text[i] === "b" || text[i] === "c") i += 1;
  if (text[i] !== "r") return null;
  i += 1;
  let hashes = 0;
  while (i < len && text[i] === "#") {
    hashes += 1;
    i += 1;
  }
  if (i >= len || text[i] !== '"') return null;
  i += 1;
  const close = '"' + "#".repeat(hashes);
  const found = text.indexOf(close, i);
  return found < 0 ? len : found + close.length;
}

function scanRustSingleQuote(
  text: string,
  start: number,
): { kind: SyntaxTokenKind; end: number } {
  const len = text.length;
  const next = text[start + 1];
  if (!next) return { kind: "plain", end: start + 1 };
  if (next === "\\") {
    let i = start + 2;
    while (i < len && text[i] !== "'" && text[i] !== "\n" && i - start <= 12) {
      i += 1;
    }
    if (i < len && text[i] === "'") return { kind: "string", end: i + 1 };
    return { kind: "plain", end: start + 1 };
  }
  if (start + 2 < len && text[start + 2] === "'") {
    return { kind: "string", end: start + 3 };
  }
  if (isIdentStart(text.charCodeAt(start + 1))) {
    let i = start + 2;
    while (i < len && isIdentPart(text.charCodeAt(i))) i += 1;
    return { kind: "meta", end: i };
  }
  return { kind: "plain", end: start + 1 };
}

function scanPythonPrefixedString(text: string, start: number): number | null {
  const len = text.length;
  let i = start;
  let count = 0;
  while (i < len && count < 2) {
    const ch = text[i]!.toLowerCase();
    if (ch === "r" || ch === "b" || ch === "f" || ch === "u") {
      i += 1;
      count += 1;
    } else {
      break;
    }
  }
  if (count === 0 || i >= len) return null;
  const ch = text[i]!;
  if (ch !== '"' && ch !== "'") return null;
  const triple = ch.repeat(3);
  if (text.startsWith(triple, i)) return scanTripleQuoted(text, i, triple);
  return scanQuoted(text, i, ch, false);
}

function scanJsRegex(text: string, start: number): number | null {
  const len = text.length;
  let i = start + 1;
  let inClass = false;
  if (i >= len || text[i] === "\n" || text[i] === "/" || text[i] === "*") {
    return null;
  }
  while (i < len) {
    const ch = text[i]!;
    if (ch === "\n") return null;
    if (ch === "\\") {
      if (i + 1 >= len || text[i + 1] === "\n") return null;
      i += 2;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      i += 1;
      continue;
    }
    if (ch === "]" && inClass) {
      inClass = false;
      i += 1;
      continue;
    }
    if (ch === "/" && !inClass) {
      i += 1;
      while (i < len && isAlpha(text.charCodeAt(i))) i += 1;
      return i;
    }
    i += 1;
  }
  return null;
}

const CODE_OPERATOR_CHARS = new Set([
  "+",
  "-",
  "*",
  "/",
  "%",
  "=",
  "<",
  ">",
  "!",
  "&",
  "|",
  "^",
  "~",
  "?",
  ":",
]);

function scanOperator(text: string, start: number): number {
  const rest = text.slice(start, start + 3);
  if (
    rest === "===" ||
    rest === "!==" ||
    rest === "..." ||
    rest === ">>>" ||
    rest === "<<=" ||
    rest === ">>="
  ) {
    return start + 3;
  }
  const pair = text.slice(start, start + 2);
  if (
    pair === "=>" ||
    pair === "==" ||
    pair === "!=" ||
    pair === "<=" ||
    pair === ">=" ||
    pair === "&&" ||
    pair === "||" ||
    pair === "??" ||
    pair === "?." ||
    pair === "::" ||
    pair === "->" ||
    pair === ".." ||
    pair === "++" ||
    pair === "--" ||
    pair === "+=" ||
    pair === "-=" ||
    pair === "*=" ||
    pair === "/=" ||
    pair === ":="
  ) {
    return start + 2;
  }
  return start + 1;
}

function scanCodeRange(
  text: string,
  start: number,
  end: number,
  spec: CodeLangSpec,
  writer: TokenWriter,
  stopOnBraceClose: boolean,
): number {
  let i = start;
  let braceDepth = 0;
  let prevDot = false;
  let allowRegex = true;

  while (i < end && !writer.overflow) {
    const ch = text[i]!;
    const code = text.charCodeAt(i);

    if (isWhitespace(code)) {
      let j = i + 1;
      while (j < end && isWhitespace(text.charCodeAt(j))) j += 1;
      writer.emit("plain", text.slice(i, j));
      i = j;
      continue;
    }

    if (i === 0 && spec.shebang && ch === "#" && text[i + 1] === "!") {
      const lineEnd = Math.min(end, findLineEnd(text, i));
      writer.emit("comment", text.slice(i, lineEnd));
      i = lineEnd;
      continue;
    }

    if (spec.slashComments && ch === "/" && text[i + 1] === "/") {
      const lineEnd = Math.min(end, findLineEnd(text, i));
      writer.emit("comment", text.slice(i, lineEnd));
      i = lineEnd;
      continue;
    }

    if (spec.blockComments && ch === "/" && text[i + 1] === "*") {
      const commentEnd = Math.min(
        end,
        scanBlockComment(
          text,
          i,
          "/*",
          "*/",
          Boolean(spec.nestedBlockComments),
        ),
      );
      writer.emit("comment", text.slice(i, commentEnd));
      i = commentEnd;
      continue;
    }

    if (spec.dashComments && ch === "-" && text[i + 1] === "-") {
      if (spec.luaBlockComments && text.startsWith("--[[", i)) {
        const commentEnd = Math.min(
          end,
          scanBlockComment(text, i, "--[[", "]]", false),
        );
        writer.emit("comment", text.slice(i, commentEnd));
        i = commentEnd;
        continue;
      }
      const lineEnd = Math.min(end, findLineEnd(text, i));
      writer.emit("comment", text.slice(i, lineEnd));
      i = lineEnd;
      continue;
    }

    if (spec.rustAttributes && ch === "#") {
      const bang = text[i + 1] === "!" ? 1 : 0;
      if (text[i + 1 + bang] === "[") {
        let j = i + 2 + bang;
        while (j < end && isIdentPart(text.charCodeAt(j))) j += 1;
        writer.emit("tag", text.slice(i, j));
        i = j;
        continue;
      }
    }

    if (spec.preprocessor && ch === "#" && isLineStart(text, i)) {
      let j = i + 1;
      while (j < end && isHorizontalSpace(text.charCodeAt(j))) j += 1;
      while (j < end && isIdentPart(text.charCodeAt(j))) j += 1;
      writer.emit("tag", text.slice(i, j));
      i = j;
      prevDot = false;
      allowRegex = true;
      continue;
    }

    if (spec.hashComments && ch === "#") {
      const lineEnd = Math.min(end, findLineEnd(text, i));
      writer.emit("comment", text.slice(i, lineEnd));
      i = lineEnd;
      continue;
    }

    if (
      spec.zigMultilineStrings &&
      ch === "\\" &&
      text[i + 1] === "\\" &&
      isLineStart(text, i)
    ) {
      const lineEnd = Math.min(end, findLineEnd(text, i));
      writer.emit("string", text.slice(i, lineEnd));
      i = lineEnd;
      prevDot = false;
      allowRegex = false;
      continue;
    }

    if (spec.templateLiterals && ch === "`") {
      i = scanTemplateLiteral(text, i, end, spec, writer);
      prevDot = false;
      allowRegex = false;
      continue;
    }

    if (spec.backtickRawStrings && ch === "`") {
      const strEnd = Math.min(end, scanQuoted(text, i, "`", true, false));
      writer.emit("string", text.slice(i, strEnd));
      i = strEnd;
      prevDot = false;
      allowRegex = false;
      continue;
    }

    if (spec.tripleQuotes && (ch === '"' || ch === "'")) {
      const triple = ch.repeat(3);
      if (text.startsWith(triple, i)) {
        const strEnd = Math.min(end, scanTripleQuoted(text, i, triple));
        writer.emit("string", text.slice(i, strEnd));
        i = strEnd;
        prevDot = false;
        allowRegex = false;
        continue;
      }
    }

    if (
      spec.pythonPrefixes &&
      (ch === "r" ||
        ch === "R" ||
        ch === "f" ||
        ch === "F" ||
        ch === "b" ||
        ch === "B" ||
        ch === "u" ||
        ch === "U")
    ) {
      const strEnd = scanPythonPrefixedString(text, i);
      if (strEnd !== null) {
        const clamped = Math.min(end, strEnd);
        writer.emit("string", text.slice(i, clamped));
        i = clamped;
        prevDot = false;
        allowRegex = false;
        continue;
      }
    }

    if (spec.rustRawStrings && (ch === "r" || ch === "b" || ch === "c")) {
      const rawEnd = scanRustRawString(text, i);
      if (rawEnd !== null) {
        const clamped = Math.min(end, rawEnd);
        writer.emit("string", text.slice(i, clamped));
        i = clamped;
        prevDot = false;
        allowRegex = false;
        continue;
      }
      if ((ch === "b" || ch === "c") && text[i + 1] === '"') {
        const strEnd = Math.min(end, scanQuoted(text, i + 1, '"', true));
        writer.emit("string", text.slice(i, strEnd));
        i = strEnd;
        prevDot = false;
        allowRegex = false;
        continue;
      }
    }

    if (ch === '"') {
      const strEnd = Math.min(
        end,
        scanQuoted(text, i, '"', Boolean(spec.doubleQuoteMultiline)),
      );
      writer.emit("string", text.slice(i, strEnd));
      i = strEnd;
      prevDot = false;
      allowRegex = false;
      continue;
    }

    if (ch === "'") {
      if (spec.rustLifetimes) {
        const res = scanRustSingleQuote(text, i);
        const clamped = Math.min(end, res.end);
        writer.emit(res.kind, text.slice(i, clamped));
        i = clamped;
        prevDot = false;
        allowRegex = false;
        continue;
      }
      if (spec.singleQuoteStrings) {
        const strEnd = Math.min(end, scanQuoted(text, i, "'", false));
        writer.emit("string", text.slice(i, strEnd));
        i = strEnd;
        prevDot = false;
        allowRegex = false;
        continue;
      }
    }

    if (spec.decorators && ch === "@" && isIdentStart(text.charCodeAt(i + 1))) {
      let j = i + 2;
      while (j < end && isIdentPart(text.charCodeAt(j))) j += 1;
      writer.emit("tag", text.slice(i, j));
      i = j;
      prevDot = false;
      allowRegex = true;
      continue;
    }

    if (spec.phpVars && ch === "$" && isIdentStart(text.charCodeAt(i + 1))) {
      let j = i + 2;
      while (j < end && isIdentPart(text.charCodeAt(j))) j += 1;
      writer.emit("property", text.slice(i, j));
      i = j;
      prevDot = false;
      allowRegex = false;
      continue;
    }

    if (spec.regexLiterals && ch === "/" && allowRegex) {
      const regexEnd = scanJsRegex(text, i);
      if (regexEnd !== null && regexEnd <= end) {
        writer.emit("meta", text.slice(i, regexEnd));
        i = regexEnd;
        prevDot = false;
        allowRegex = false;
        continue;
      }
    }

    if (isDigit(code)) {
      const numEnd = Math.min(end, scanNumber(text, i));
      writer.emit("number", text.slice(i, numEnd));
      i = numEnd;
      prevDot = false;
      allowRegex = false;
      continue;
    }

    if (isIdentStart(code) || (spec.allowDollarIdent && ch === "$")) {
      let j = i + 1;
      while (
        j < end &&
        (isIdentPart(text.charCodeAt(j)) ||
          (spec.allowDollarIdent && text[j] === "$"))
      ) {
        j += 1;
      }
      const word = text.slice(i, j);
      const lookup = spec.caseInsensitiveKeywords ? word.toUpperCase() : word;
      const next = nextNonSpaceChar(text, j, end);
      let kind: SyntaxTokenKind = "plain";
      if (spec.keywords.has(lookup)) {
        kind = "keyword";
        allowRegex = REGEX_PREV_KEYWORDS.has(word);
      } else if (spec.constants.has(lookup)) {
        kind = "number";
        allowRegex = false;
      } else if (spec.types.has(lookup)) {
        kind = "type";
        allowRegex = false;
      } else if (next === "(") {
        kind = "function";
        allowRegex = false;
      } else if (prevDot) {
        kind = "property";
        allowRegex = false;
      } else if (isPascalCase(word)) {
        kind = "type";
        allowRegex = false;
      } else {
        allowRegex = false;
      }
      writer.emit(kind, word);
      i = j;
      prevDot = false;
      continue;
    }

    if (ch === "{") {
      braceDepth += 1;
      writer.emit("plain", ch);
      i += 1;
      prevDot = false;
      allowRegex = true;
      continue;
    }

    if (ch === "}") {
      if (stopOnBraceClose && braceDepth === 0) {
        return i;
      }
      braceDepth = Math.max(0, braceDepth - 1);
      writer.emit("plain", ch);
      i += 1;
      prevDot = false;
      allowRegex = true;
      continue;
    }

    if (
      ch === "." ||
      ch === "," ||
      ch === ";" ||
      ch === "(" ||
      ch === ")" ||
      ch === "[" ||
      ch === "]"
    ) {
      writer.emit("plain", ch);
      i += 1;
      prevDot = ch === ".";
      allowRegex = ch === "(" || ch === "[" || ch === "," || ch === ";";
      continue;
    }

    if (CODE_OPERATOR_CHARS.has(ch)) {
      const opEnd = Math.min(end, scanOperator(text, i));
      const op = text.slice(i, opEnd);
      writer.emit("operator", op);
      i = opEnd;
      prevDot = op === "?." || op === "::";
      allowRegex = op !== "++" && op !== "--";
      continue;
    }

    writer.emit("plain", ch);
    i += 1;
    prevDot = false;
    allowRegex = false;
  }
  return i;
}

function scanTemplateLiteral(
  text: string,
  start: number,
  end: number,
  spec: CodeLangSpec,
  writer: TokenWriter,
): number {
  writer.emit("string", "`");
  let i = start + 1;
  let chunkStart = i;
  while (i < end && !writer.overflow) {
    const ch = text[i]!;
    if (ch === "\\") {
      i += i + 1 < end ? 2 : 1;
      continue;
    }
    if (ch === "`") {
      writer.emit("string", text.slice(chunkStart, i + 1));
      return i + 1;
    }
    if (ch === "$" && text[i + 1] === "{") {
      writer.emit("string", text.slice(chunkStart, i));
      writer.emit("meta", "${");
      i = scanCodeRange(text, i + 2, end, spec, writer, true);
      if (i < end && text[i] === "}") {
        writer.emit("meta", "}");
        i += 1;
      }
      chunkStart = i;
      continue;
    }
    i += 1;
  }
  writer.emit("string", text.slice(chunkStart, i));
  return i;
}

function tokenizeJson(text: string, writer: TokenWriter): void {
  const len = text.length;
  let i = 0;
  while (i < len && !writer.overflow) {
    const ch = text[i]!;
    const code = text.charCodeAt(i);
    if (isWhitespace(code)) {
      let j = i + 1;
      while (j < len && isWhitespace(text.charCodeAt(j))) j += 1;
      writer.emit("plain", text.slice(i, j));
      i = j;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      const lineEnd = findLineEnd(text, i);
      writer.emit("comment", text.slice(i, lineEnd));
      i = lineEnd;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const end = scanBlockComment(text, i, "/*", "*/", false);
      writer.emit("comment", text.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '"') {
      const end = scanQuoted(text, i, '"', false);
      const isKey = nextNonSpaceChar(text, end) === ":";
      writer.emit(isKey ? "property" : "string", text.slice(i, end));
      i = end;
      continue;
    }
    if (ch === "-" && isDigit(text.charCodeAt(i + 1))) {
      const end = scanNumber(text, i + 1);
      writer.emit("number", text.slice(i, end));
      i = end;
      continue;
    }
    if (isDigit(code)) {
      const end = scanNumber(text, i);
      writer.emit("number", text.slice(i, end));
      i = end;
      continue;
    }
    if (isIdentStart(code)) {
      let j = i + 1;
      while (j < len && isIdentPart(text.charCodeAt(j))) j += 1;
      const word = text.slice(i, j);
      const kind: SyntaxTokenKind =
        word === "true" || word === "false" || word === "null"
          ? "keyword"
          : "plain";
      writer.emit(kind, word);
      i = j;
      continue;
    }
    writer.emit("plain", ch);
    i += 1;
  }
}

function findClosingTagIndex(
  text: string,
  from: number,
  tagName: string,
): number {
  const lower = tagName.toLowerCase();
  const needleLen = 2 + lower.length;
  let idx = from;
  while (idx < text.length) {
    const found = text.indexOf("</", idx);
    if (found < 0 || found + needleLen > text.length) return -1;
    if (text.slice(found + 2, found + needleLen).toLowerCase() === lower) {
      const after = text[found + needleLen] ?? "";
      if (
        after === ">" ||
        after === " " ||
        after === "\t" ||
        after === "\n" ||
        after === "\r"
      ) {
        return found;
      }
    }
    idx = found + 2;
  }
  return -1;
}

function tokenizeMarkup(text: string, writer: TokenWriter): void {
  const len = text.length;
  let i = 0;
  while (i < len && !writer.overflow) {
    const lt = text.indexOf("<", i);
    if (lt < 0) {
      writer.emit("plain", text.slice(i));
      return;
    }
    if (lt > i) {
      writer.emit("plain", text.slice(i, lt));
      i = lt;
    }
    if (text.startsWith("<!--", i)) {
      const close = text.indexOf("-->", i + 4);
      const end = close < 0 ? len : close + 3;
      writer.emit("comment", text.slice(i, end));
      i = end;
      continue;
    }
    if (text.startsWith("<![CDATA[", i)) {
      const close = text.indexOf("]]>", i + 9);
      const end = close < 0 ? len : close + 3;
      writer.emit("meta", text.slice(i, end));
      i = end;
      continue;
    }
    if (text.startsWith("<?", i)) {
      const close = text.indexOf("?>", i + 2);
      const end = close < 0 ? len : close + 2;
      writer.emit("meta", text.slice(i, end));
      i = end;
      continue;
    }
    if (text.startsWith("<!", i)) {
      const close = text.indexOf(">", i + 2);
      const end = close < 0 ? len : close + 1;
      writer.emit("meta", text.slice(i, end));
      i = end;
      continue;
    }

    let j = i + 1;
    let isClosing = false;
    if (text[j] === "/") {
      isClosing = true;
      writer.emit("operator", "</");
      j += 1;
    } else {
      writer.emit("operator", "<");
    }

    const nameStart = j;
    while (j < len) {
      const c = text[j]!;
      if (
        isWhitespace(text.charCodeAt(j)) ||
        c === ">" ||
        c === "/" ||
        c === "="
      ) {
        break;
      }
      j += 1;
    }
    const tagName = text.slice(nameStart, j);
    if (tagName) {
      writer.emit("tag", tagName);
    } else {
      i = j;
      continue;
    }

    let selfClosing = false;
    while (j < len && !writer.overflow) {
      const c = text[j]!;
      if (isWhitespace(text.charCodeAt(j))) {
        let k = j + 1;
        while (k < len && isWhitespace(text.charCodeAt(k))) k += 1;
        writer.emit("plain", text.slice(j, k));
        j = k;
        continue;
      }
      if (c === "/" && text[j + 1] === ">") {
        writer.emit("operator", "/>");
        selfClosing = true;
        j += 2;
        break;
      }
      if (c === ">") {
        writer.emit("operator", ">");
        j += 1;
        break;
      }
      if (c === "=") {
        writer.emit("operator", "=");
        j += 1;
        continue;
      }
      if (c === '"' || c === "'") {
        const end = scanQuoted(text, j, c, true);
        writer.emit("string", text.slice(j, end));
        j = end;
        continue;
      }
      const attrStart = j;
      while (j < len) {
        const ch = text[j]!;
        if (
          isWhitespace(text.charCodeAt(j)) ||
          ch === "=" ||
          ch === ">" ||
          (ch === "/" && text[j + 1] === ">")
        ) {
          break;
        }
        j += 1;
      }
      writer.emit("property", text.slice(attrStart, j));
      if (j === attrStart) {
        writer.emit("plain", c);
        j += 1;
      }
    }
    i = j;

    const lowerTag = tagName.toLowerCase();
    if (
      !isClosing &&
      !selfClosing &&
      (lowerTag === "script" || lowerTag === "style")
    ) {
      const closeIndex = findClosingTagIndex(text, i, lowerTag);
      const bodyEnd = closeIndex < 0 ? len : closeIndex;
      if (bodyEnd > i) {
        if (lowerTag === "script") {
          scanCodeRange(
            text,
            i,
            bodyEnd,
            CODE_SPECS.typescript!,
            writer,
            false,
          );
        } else {
          tokenizeCssRange(text, i, bodyEnd, writer);
        }
      }
      i = bodyEnd;
    }
  }
}

function isCssIdentPart(code: number): boolean {
  return isIdentPart(code) || code === 45;
}

function isCssDeclarationStart(
  text: string,
  from: number,
  end: number,
): boolean {
  let i = from;
  while (i < end && isWhitespace(text.charCodeAt(i))) i += 1;
  return i < end && text[i] === ":" && text[i + 1] !== ":";
}

function scanHexColor(text: string, start: number, end: number): number | null {
  let j = start + 1;
  while (j < end && isHexDigit(text.charCodeAt(j))) j += 1;
  const digits = j - (start + 1);
  if (digits === 3 || digits === 4 || digits === 6 || digits === 8) {
    if (j >= end || !isCssIdentPart(text.charCodeAt(j))) {
      return j;
    }
  }
  return null;
}

function tokenizeCssRange(
  text: string,
  start: number,
  end: number,
  writer: TokenWriter,
): void {
  let i = start;
  let inDeclarationValue = false;
  let braceDepth = 0;

  while (i < end && !writer.overflow) {
    const ch = text[i]!;
    const code = text.charCodeAt(i);

    if (isWhitespace(code)) {
      let j = i + 1;
      while (j < end && isWhitespace(text.charCodeAt(j))) j += 1;
      writer.emit("plain", text.slice(i, j));
      i = j;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const cEnd = Math.min(end, scanBlockComment(text, i, "/*", "*/", false));
      writer.emit("comment", text.slice(i, cEnd));
      i = cEnd;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      const lineEnd = Math.min(end, findLineEnd(text, i));
      writer.emit("comment", text.slice(i, lineEnd));
      i = lineEnd;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const sEnd = Math.min(end, scanQuoted(text, i, ch, false));
      writer.emit("string", text.slice(i, sEnd));
      i = sEnd;
      continue;
    }
    if (ch === "@") {
      let j = i + 1;
      while (j < end && isCssIdentPart(text.charCodeAt(j))) j += 1;
      writer.emit("keyword", text.slice(i, j));
      i = j;
      continue;
    }
    if (ch === "!" && text.startsWith("!important", i)) {
      writer.emit("keyword", "!important");
      i += 10;
      continue;
    }
    if (
      ch === "-" &&
      text[i + 1] === "-" &&
      isCssIdentPart(text.charCodeAt(i + 2))
    ) {
      let j = i + 2;
      while (j < end && isCssIdentPart(text.charCodeAt(j))) j += 1;
      writer.emit("property", text.slice(i, j));
      i = j;
      continue;
    }
    if (ch === "$" && isCssIdentPart(text.charCodeAt(i + 1))) {
      let j = i + 2;
      while (j < end && isCssIdentPart(text.charCodeAt(j))) j += 1;
      writer.emit("property", text.slice(i, j));
      i = j;
      continue;
    }
    if (ch === "{") {
      braceDepth += 1;
      inDeclarationValue = false;
      writer.emit("plain", ch);
      i += 1;
      continue;
    }
    if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      inDeclarationValue = false;
      writer.emit("plain", ch);
      i += 1;
      continue;
    }
    if (ch === ";") {
      inDeclarationValue = false;
      writer.emit("plain", ch);
      i += 1;
      continue;
    }
    if (ch === "#") {
      if (inDeclarationValue) {
        const hexEnd = scanHexColor(text, i, end);
        if (hexEnd !== null) {
          writer.emit("number", text.slice(i, hexEnd));
          i = hexEnd;
          continue;
        }
      }
      let j = i + 1;
      while (j < end && isCssIdentPart(text.charCodeAt(j))) j += 1;
      if (j > i + 1) {
        writer.emit("type", text.slice(i, j));
        i = j;
        continue;
      }
    }
    if (ch === "." && isAlpha(text.charCodeAt(i + 1)) && !inDeclarationValue) {
      let j = i + 1;
      while (j < end && isCssIdentPart(text.charCodeAt(j))) j += 1;
      writer.emit("type", text.slice(i, j));
      i = j;
      continue;
    }
    if (ch === ":") {
      if (text[i + 1] === ":" && isCssIdentPart(text.charCodeAt(i + 2))) {
        let j = i + 2;
        while (j < end && isCssIdentPart(text.charCodeAt(j))) j += 1;
        writer.emit("meta", text.slice(i, j));
        i = j;
        continue;
      }
      if (!inDeclarationValue && isAlpha(text.charCodeAt(i + 1))) {
        let j = i + 1;
        while (j < end && isCssIdentPart(text.charCodeAt(j))) j += 1;
        writer.emit("meta", text.slice(i, j));
        i = j;
        continue;
      }
      inDeclarationValue = braceDepth > 0;
      writer.emit("plain", ch);
      i += 1;
      continue;
    }
    if (
      isDigit(code) ||
      (ch === "." && isDigit(text.charCodeAt(i + 1))) ||
      ((ch === "-" || ch === "+") &&
        (isDigit(text.charCodeAt(i + 1)) ||
          (text[i + 1] === "." && isDigit(text.charCodeAt(i + 2)))) &&
        inDeclarationValue)
    ) {
      let j = i;
      if (ch === "-" || ch === "+") j += 1;
      while (j < end && isDigit(text.charCodeAt(j))) j += 1;
      if (j < end && text[j] === ".") {
        j += 1;
        while (j < end && isDigit(text.charCodeAt(j))) j += 1;
      }
      if (j < end && text[j] === "%") {
        j += 1;
      } else {
        while (j < end && isAlpha(text.charCodeAt(j))) j += 1;
      }
      writer.emit("number", text.slice(i, j));
      i = j;
      continue;
    }
    if (isCssIdentPart(code)) {
      let j = i + 1;
      while (j < end && isCssIdentPart(text.charCodeAt(j))) j += 1;
      const word = text.slice(i, j);
      const next = nextNonSpaceChar(text, j, end);
      if (next === "(") {
        writer.emit("function", word);
      } else if (
        braceDepth > 0 &&
        !inDeclarationValue &&
        isCssDeclarationStart(text, j, end)
      ) {
        writer.emit("property", word);
      } else {
        writer.emit("plain", word);
      }
      i = j;
      continue;
    }
    writer.emit("plain", ch);
    i += 1;
  }
}

const SHELL_KEYWORDS = new Set([
  "case",
  "do",
  "done",
  "elif",
  "else",
  "esac",
  "export",
  "fi",
  "for",
  "function",
  "if",
  "in",
  "local",
  "readonly",
  "return",
  "select",
  "then",
  "unset",
  "until",
  "while",
]);

function scanShellVar(text: string, start: number, end: number): number {
  let i = start + 1;
  if (i >= end) return start + 1;
  const ch = text[i]!;
  if (ch === "{" || ch === "(") {
    const close = ch === "{" ? "}" : ")";
    let depth = 1;
    i += 1;
    while (i < end && depth > 0) {
      if (text[i] === ch) depth += 1;
      else if (text[i] === close) depth -= 1;
      i += 1;
    }
    return i;
  }
  if (
    ch === "@" ||
    ch === "*" ||
    ch === "#" ||
    ch === "?" ||
    ch === "-" ||
    ch === "$" ||
    ch === "!" ||
    isDigit(text.charCodeAt(i))
  ) {
    return i + 1;
  }
  if (isIdentStart(text.charCodeAt(i))) {
    i += 1;
    while (i < end && isIdentPart(text.charCodeAt(i))) i += 1;
    return i;
  }
  return start + 1;
}

function scanShellDoubleQuote(
  text: string,
  start: number,
  end: number,
  writer: TokenWriter,
): number {
  let i = start + 1;
  let chunkStart = start;
  while (i < end && !writer.overflow) {
    const ch = text[i]!;
    if (ch === "\\") {
      i += i + 1 < end ? 2 : 1;
      continue;
    }
    if (ch === '"') {
      writer.emit("string", text.slice(chunkStart, i + 1));
      return i + 1;
    }
    if (ch === "$") {
      const varEnd = scanShellVar(text, i, end);
      if (varEnd > i + 1) {
        writer.emit("string", text.slice(chunkStart, i));
        writer.emit("property", text.slice(i, varEnd));
        i = varEnd;
        chunkStart = i;
        continue;
      }
    }
    i += 1;
  }
  writer.emit("string", text.slice(chunkStart, i));
  return i;
}

function tokenizeShellRange(
  text: string,
  start: number,
  end: number,
  writer: TokenWriter,
): void {
  let i = start;
  let canComment = true;
  while (i < end && !writer.overflow) {
    const ch = text[i]!;
    const code = text.charCodeAt(i);
    if (isWhitespace(code)) {
      let j = i + 1;
      while (j < end && isWhitespace(text.charCodeAt(j))) j += 1;
      writer.emit("plain", text.slice(i, j));
      i = j;
      canComment = true;
      continue;
    }
    if (ch === "#" && canComment) {
      const lineEnd = Math.min(end, findLineEnd(text, i));
      writer.emit("comment", text.slice(i, lineEnd));
      i = lineEnd;
      canComment = true;
      continue;
    }
    if (ch === "'") {
      const sEnd = Math.min(end, scanQuoted(text, i, "'", true, false));
      writer.emit("string", text.slice(i, sEnd));
      i = sEnd;
      canComment = false;
      continue;
    }
    if (ch === '"') {
      i = scanShellDoubleQuote(text, i, end, writer);
      canComment = false;
      continue;
    }
    if (ch === "$") {
      const varEnd = scanShellVar(text, i, end);
      if (varEnd > i + 1) {
        writer.emit("property", text.slice(i, varEnd));
        i = varEnd;
        canComment = false;
        continue;
      }
    }
    if (ch === "|" || ch === "&" || ch === ";" || ch === ">" || ch === "<") {
      const next = text[i + 1];
      const len =
        (ch === "|" && next === "|") ||
        (ch === "&" && next === "&") ||
        (ch === ">" && next === ">") ||
        (ch === "<" && next === "<")
          ? 2
          : 1;
      writer.emit("operator", text.slice(i, i + len));
      i += len;
      canComment = true;
      continue;
    }
    if (isDigit(code)) {
      let j = i + 1;
      while (j < end && isDigit(text.charCodeAt(j))) j += 1;
      const next = text[j];
      if (
        !next ||
        isWhitespace(text.charCodeAt(j)) ||
        next === ";" ||
        next === "|" ||
        next === ")" ||
        next === "&"
      ) {
        writer.emit("number", text.slice(i, j));
        i = j;
        canComment = false;
        continue;
      }
    }
    if (isIdentStart(code)) {
      let j = i + 1;
      while (j < end && isIdentPart(text.charCodeAt(j))) j += 1;
      const word = text.slice(i, j);
      if (j < end && text[j] === "=") {
        writer.emit("property", word);
        writer.emit("operator", "=");
        i = j + 1;
        canComment = false;
        continue;
      }
      if (SHELL_KEYWORDS.has(word)) {
        writer.emit("keyword", word);
      } else {
        writer.emit("plain", word);
      }
      i = j;
      canComment = false;
      continue;
    }
    writer.emit("plain", ch);
    i += 1;
    canComment = false;
  }
}

const YAML_NUMBER_RE =
  /^-?(?:0x[0-9a-fA-F_]+|0o[0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)$/;

function emitYamlScalar(value: string, writer: TokenWriter): void {
  const trimmed = value.trim();
  if (!trimmed) {
    writer.emit("plain", value);
    return;
  }
  const leadLen = value.indexOf(trimmed);
  const lead = value.slice(0, leadLen);
  const tail = value.slice(leadLen + trimmed.length);
  writer.emit("plain", lead);
  if (
    trimmed === "true" ||
    trimmed === "false" ||
    trimmed === "null" ||
    trimmed === "~"
  ) {
    writer.emit("keyword", trimmed);
  } else if (YAML_NUMBER_RE.test(trimmed)) {
    writer.emit("number", trimmed);
  } else if (
    (trimmed.startsWith("&") ||
      trimmed.startsWith("*") ||
      trimmed.startsWith("!")) &&
    !/\s/.test(trimmed)
  ) {
    writer.emit("meta", trimmed);
  } else if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    writer.emit("string", trimmed);
  } else {
    writer.emit("plain", trimmed);
  }
  writer.emit("plain", tail);
}

function findYamlComment(line: string, start: number): number {
  let quote: string | null = null;
  for (let i = start; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (quote === '"' && ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#" && (i === 0 || isHorizontalSpace(line.charCodeAt(i - 1)))) {
      return i;
    }
  }
  return -1;
}

function findYamlKeyColon(content: string): number {
  let quote: string | null = null;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i]!;
    if (quote) {
      if (quote === '"' && ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (
      ch === ":" &&
      (i + 1 === content.length || isHorizontalSpace(content.charCodeAt(i + 1)))
    ) {
      return i;
    }
  }
  return -1;
}

function tokenizeYaml(text: string, writer: TokenWriter): void {
  const len = text.length;
  let i = 0;
  let blockIndent: number | null = null;

  while (i < len && !writer.overflow) {
    const lineEnd = findLineEnd(text, i);
    const line = text.slice(i, lineEnd);
    const nl = lineEnd < len ? "\n" : "";

    let indent = 0;
    while (indent < line.length && line[indent] === " ") indent += 1;
    const isBlank = line.trim().length === 0;

    if (blockIndent !== null) {
      if (isBlank || indent > blockIndent) {
        writer.emit("string", line + nl);
        i = lineEnd + nl.length;
        continue;
      }
      blockIndent = null;
    }

    const trimmed = line.slice(indent);
    if (trimmed === "---" || trimmed === "...") {
      writer.emit("plain", line.slice(0, indent));
      writer.emit("meta", trimmed);
      writer.emit("plain", nl);
      i = lineEnd + nl.length;
      continue;
    }

    const commentIdx = findYamlComment(line, indent);
    const codePart = commentIdx >= 0 ? line.slice(0, commentIdx) : line;
    const commentPart = commentIdx >= 0 ? line.slice(commentIdx) : "";

    let pos = indent;
    writer.emit("plain", codePart.slice(0, pos));
    if (codePart.startsWith("- ", pos) || codePart.slice(pos) === "-") {
      writer.emit("operator", "-");
      pos += 1;
      if (codePart[pos] === " ") {
        writer.emit("plain", " ");
        pos += 1;
      }
    }

    const rest = codePart.slice(pos);
    const colonIdx = findYamlKeyColon(rest);
    if (colonIdx >= 0) {
      writer.emit("property", rest.slice(0, colonIdx));
      writer.emit("operator", ":");
      const valuePart = rest.slice(colonIdx + 1);
      const valueTrim = valuePart.trim();
      if (/^[|>][+-]?\d*$/.test(valueTrim)) {
        const valOffset = valuePart.indexOf(valueTrim);
        writer.emit("plain", valuePart.slice(0, valOffset));
        writer.emit("meta", valueTrim);
        writer.emit("plain", valuePart.slice(valOffset + valueTrim.length));
        blockIndent = indent;
      } else {
        emitYamlScalar(valuePart, writer);
      }
    } else {
      emitYamlScalar(rest, writer);
    }

    if (commentPart) writer.emit("comment", commentPart);
    writer.emit("plain", nl);
    i = lineEnd + nl.length;
  }
}

const TOML_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?/;

function tokenizeTomlOrIni(
  text: string,
  isToml: boolean,
  writer: TokenWriter,
): void {
  const len = text.length;
  let i = 0;
  while (i < len && !writer.overflow) {
    const lineEnd = findLineEnd(text, i);
    const nl = lineEnd < len ? "\n" : "";
    let pos = i;
    while (pos < lineEnd && isHorizontalSpace(text.charCodeAt(pos))) pos += 1;
    if (pos > i) writer.emit("plain", text.slice(i, pos));

    if (pos >= lineEnd) {
      writer.emit("plain", nl);
      i = lineEnd + nl.length;
      continue;
    }

    const ch = text[pos]!;
    if (ch === "#" || (!isToml && ch === ";")) {
      writer.emit("comment", text.slice(pos, lineEnd));
      writer.emit("plain", nl);
      i = lineEnd + nl.length;
      continue;
    }

    if (ch === "[") {
      const close = text.indexOf("]", pos + 1);
      if (close >= 0 && close < lineEnd) {
        const end =
          text[pos + 1] === "[" && text[close + 1] === "]"
            ? close + 2
            : close + 1;
        writer.emit("tag", text.slice(pos, end));
        pos = end;
        if (pos < lineEnd) {
          const commentIdx = text.indexOf("#", pos);
          if (commentIdx >= 0 && commentIdx < lineEnd) {
            writer.emit("plain", text.slice(pos, commentIdx));
            writer.emit("comment", text.slice(commentIdx, lineEnd));
          } else {
            writer.emit("plain", text.slice(pos, lineEnd));
          }
        }
        writer.emit("plain", nl);
        i = lineEnd + nl.length;
        continue;
      }
    }

    const eqIdx = text.indexOf("=", pos);
    if (eqIdx >= 0 && eqIdx < lineEnd) {
      const key = text.slice(pos, eqIdx).trimEnd();
      writer.emit("property", key);
      writer.emit("plain", text.slice(pos + key.length, eqIdx));
      writer.emit("operator", "=");
      pos = eqIdx + 1;
    }

    while (pos < lineEnd && !writer.overflow) {
      const c = text[pos]!;
      const cc = text.charCodeAt(pos);
      if (isHorizontalSpace(cc)) {
        let j = pos + 1;
        while (j < lineEnd && isHorizontalSpace(text.charCodeAt(j))) j += 1;
        writer.emit("plain", text.slice(pos, j));
        pos = j;
        continue;
      }
      if (c === "#" || (!isToml && c === ";")) {
        writer.emit("comment", text.slice(pos, lineEnd));
        pos = lineEnd;
        break;
      }
      if (isToml && (c === '"' || c === "'")) {
        const triple = c.repeat(3);
        if (text.startsWith(triple, pos)) {
          const sEnd = scanTripleQuoted(text, pos, triple);
          writer.emit("string", text.slice(pos, sEnd));
          if (sEnd > lineEnd) {
            i = sEnd;
            pos = sEnd;
            break;
          }
          pos = sEnd;
          continue;
        }
      }
      if (c === '"' || c === "'") {
        const sEnd = Math.min(
          lineEnd,
          scanQuoted(text, pos, c, false, c === '"'),
        );
        writer.emit("string", text.slice(pos, sEnd));
        pos = sEnd;
        continue;
      }
      if (isToml && isDigit(cc)) {
        const dateMatch = TOML_DATE_RE.exec(text.slice(pos, lineEnd));
        if (dateMatch) {
          writer.emit("number", dateMatch[0]);
          pos += dateMatch[0].length;
          continue;
        }
        const nEnd = Math.min(lineEnd, scanNumber(text, pos));
        writer.emit("number", text.slice(pos, nEnd));
        pos = nEnd;
        continue;
      }
      if (isIdentStart(cc)) {
        let j = pos + 1;
        while (j < lineEnd && isIdentPart(text.charCodeAt(j))) j += 1;
        const word = text.slice(pos, j);
        if (word === "true" || word === "false") {
          writer.emit("keyword", word);
        } else {
          writer.emit("plain", word);
        }
        pos = j;
        continue;
      }
      writer.emit("plain", c);
      pos += 1;
    }

    if (pos <= lineEnd) {
      writer.emit("plain", nl);
      i = lineEnd + nl.length;
    }
  }
}

function tokenizeMarkdownInline(line: string, writer: TokenWriter): void {
  const len = line.length;
  let i = 0;
  while (i < len && !writer.overflow) {
    const ch = line[i]!;
    if (ch === "`") {
      const close = line.indexOf("`", i + 1);
      if (close >= 0) {
        writer.emit("string", line.slice(i, close + 1));
        i = close + 1;
        continue;
      }
    }
    if (
      (ch === "*" && line[i + 1] === "*") ||
      (ch === "_" && line[i + 1] === "_")
    ) {
      const marker = ch + ch;
      const close = line.indexOf(marker, i + 2);
      if (close > i + 2) {
        writer.emit("meta", line.slice(i, close + 2));
        i = close + 2;
        continue;
      }
    }
    if (ch === "[") {
      const closeBracket = line.indexOf("]", i + 1);
      if (closeBracket > i && line[closeBracket + 1] === "(") {
        const closeParen = line.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 1) {
          writer.emit("function", line.slice(i, closeBracket + 1));
          writer.emit("string", line.slice(closeBracket + 1, closeParen + 1));
          i = closeParen + 1;
          continue;
        }
      }
    }
    writer.emit("plain", ch);
    i += 1;
  }
}

function tokenizeMarkdown(text: string, writer: TokenWriter): void {
  const len = text.length;
  let i = 0;
  while (i < len && !writer.overflow) {
    const lineEnd = findLineEnd(text, i);
    const line = text.slice(i, lineEnd);
    const nl = lineEnd < len ? "\n" : "";

    const fenceMatch = /^([ \t]{0,3})(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const fence = fenceMatch[2]!;
      const fenceChar = fence[0]!;
      const fenceLen = fence.length;
      const lang = resolveFenceLanguage(fenceMatch[3] ?? "");
      writer.emit("meta", line + nl);
      i = lineEnd + nl.length;

      const bodyStart = i;
      let closeStart = len;
      let closeEnd = len;
      while (i < len) {
        const nextEnd = findLineEnd(text, i);
        const nextLine = text.slice(i, nextEnd);
        const nextNl = nextEnd < len ? "\n" : "";
        const trimmed = nextLine.trim();
        if (
          trimmed.length >= fenceLen &&
          trimmed.split("").every((c) => c === fenceChar)
        ) {
          closeStart = i;
          closeEnd = nextEnd + nextNl.length;
          break;
        }
        i = nextEnd + nextNl.length;
      }

      if (closeStart > bodyStart) {
        const body = text.slice(bodyStart, closeStart);
        if (lang && lang !== "markdown") {
          tokenizeInto(body, lang, writer);
        } else {
          writer.emit("string", body);
        }
      }
      if (closeEnd > closeStart) {
        writer.emit("meta", text.slice(closeStart, closeEnd));
      }
      i = closeEnd;
      continue;
    }

    if (/^#{1,6}\s/.test(line)) {
      writer.emit("function", line);
    } else if (/^\s*>/.test(line)) {
      writer.emit("comment", line);
    } else if (/^\s*(?:---+|===+|\*\*\*+|___+)\s*$/.test(line)) {
      writer.emit("meta", line);
    } else {
      const listMatch = /^(\s*(?:[-*+]|\d+\.)\s)(.*)$/.exec(line);
      if (listMatch) {
        writer.emit("operator", listMatch[1]!);
        tokenizeMarkdownInline(listMatch[2]!, writer);
      } else {
        tokenizeMarkdownInline(line, writer);
      }
    }
    writer.emit("plain", nl);
    i = lineEnd + nl.length;
  }
}

function tokenizeDiff(text: string, writer: TokenWriter): void {
  const len = text.length;
  let i = 0;
  while (i < len && !writer.overflow) {
    const lineEnd = findLineEnd(text, i);
    const nl = lineEnd < len ? "\n" : "";
    const line = text.slice(i, lineEnd);
    let kind: SyntaxTokenKind = "plain";
    if (
      line.startsWith("diff ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("new file ") ||
      line.startsWith("deleted file ") ||
      line.startsWith("rename ")
    ) {
      kind = "meta";
    } else if (line.startsWith("@@ ")) {
      kind = "function";
    } else if (line.startsWith("+")) {
      kind = "added";
    } else if (line.startsWith("-")) {
      kind = "removed";
    }
    writer.emit(kind, line + nl);
    i = lineEnd + nl.length;
  }
}

const MAKE_DIRECTIVES = new Set([
  "include",
  "-include",
  "ifeq",
  "ifneq",
  "ifdef",
  "ifndef",
  "else",
  "endif",
  "define",
  "endef",
  "export",
  "unexport",
  "override",
  ".PHONY",
]);

function scanMakeVars(
  text: string,
  start: number,
  end: number,
  writer: TokenWriter,
): void {
  let i = start;
  let chunkStart = start;
  while (i < end && !writer.overflow) {
    if (text[i] === "$") {
      const next = text[i + 1];
      if (next === "(" || next === "{") {
        const close = next === "(" ? ")" : "}";
        let depth = 1;
        let j = i + 2;
        while (j < end && depth > 0) {
          if (text[j] === next) depth += 1;
          else if (text[j] === close) depth -= 1;
          j += 1;
        }
        writer.emit("plain", text.slice(chunkStart, i));
        writer.emit("property", text.slice(i, j));
        i = j;
        chunkStart = i;
        continue;
      }
      if (
        next === "@" ||
        next === "<" ||
        next === "^" ||
        next === "?" ||
        next === "*"
      ) {
        writer.emit("plain", text.slice(chunkStart, i));
        writer.emit("property", text.slice(i, i + 2));
        i += 2;
        chunkStart = i;
        continue;
      }
    }
    i += 1;
  }
  writer.emit("plain", text.slice(chunkStart, end));
}

function tokenizeMakefile(text: string, writer: TokenWriter): void {
  const len = text.length;
  let i = 0;
  while (i < len && !writer.overflow) {
    const lineEnd = findLineEnd(text, i);
    const nl = lineEnd < len ? "\n" : "";
    const line = text.slice(i, lineEnd);

    if (line.startsWith("\t")) {
      writer.emit("plain", "\t");
      tokenizeShellRange(text, i + 1, lineEnd, writer);
      writer.emit("plain", nl);
      i = lineEnd + nl.length;
      continue;
    }

    const trimmedStart = line.length - line.trimStart().length;
    const trimmed = line.slice(trimmedStart);
    if (trimmed.startsWith("#")) {
      writer.emit("plain", line.slice(0, trimmedStart));
      writer.emit("comment", trimmed);
      writer.emit("plain", nl);
      i = lineEnd + nl.length;
      continue;
    }

    const firstWordMatch = /^([.\-A-Za-z_][A-Za-z0-9_.-]*)/.exec(trimmed);
    if (firstWordMatch && MAKE_DIRECTIVES.has(firstWordMatch[1]!)) {
      writer.emit("plain", line.slice(0, trimmedStart));
      writer.emit("keyword", firstWordMatch[1]!);
      scanMakeVars(
        text,
        i + trimmedStart + firstWordMatch[1]!.length,
        lineEnd,
        writer,
      );
      writer.emit("plain", nl);
      i = lineEnd + nl.length;
      continue;
    }

    const assignMatch =
      /^([ \t]*)([A-Za-z0-9_.-]+)([ \t]*)(:=|\?=|\+=|=)(.*)$/.exec(line);
    if (assignMatch) {
      writer.emit("plain", assignMatch[1]!);
      writer.emit("property", assignMatch[2]!);
      writer.emit("plain", assignMatch[3]!);
      writer.emit("operator", assignMatch[4]!);
      const valOffset =
        assignMatch[1]!.length +
        assignMatch[2]!.length +
        assignMatch[3]!.length +
        assignMatch[4]!.length;
      scanMakeVars(text, i + valOffset, lineEnd, writer);
      writer.emit("plain", nl);
      i = lineEnd + nl.length;
      continue;
    }

    const targetMatch = /^([ \t]*)([^:=\s][^:=]*)(:)(.*)$/.exec(line);
    if (targetMatch) {
      writer.emit("plain", targetMatch[1]!);
      writer.emit("function", targetMatch[2]!);
      writer.emit("operator", ":");
      const depOffset = targetMatch[1]!.length + targetMatch[2]!.length + 1;
      scanMakeVars(text, i + depOffset, lineEnd, writer);
      writer.emit("plain", nl);
      i = lineEnd + nl.length;
      continue;
    }

    scanMakeVars(text, i, lineEnd, writer);
    writer.emit("plain", nl);
    i = lineEnd + nl.length;
  }
}

const DOCKER_INSTRUCTIONS = new Set([
  "ADD",
  "ARG",
  "CMD",
  "COPY",
  "ENTRYPOINT",
  "ENV",
  "EXPOSE",
  "FROM",
  "HEALTHCHECK",
  "LABEL",
  "MAINTAINER",
  "ONBUILD",
  "RUN",
  "SHELL",
  "STOPSIGNAL",
  "USER",
  "VOLUME",
  "WORKDIR",
]);

function tokenizeDockerfile(text: string, writer: TokenWriter): void {
  const len = text.length;
  let i = 0;
  let continued = false;

  while (i < len && !writer.overflow) {
    const lineEnd = findLineEnd(text, i);
    const nl = lineEnd < len ? "\n" : "";
    let pos = i;
    while (pos < lineEnd && isHorizontalSpace(text.charCodeAt(pos))) pos += 1;
    if (pos > i) writer.emit("plain", text.slice(i, pos));

    if (pos < lineEnd && text[pos] === "#") {
      writer.emit("comment", text.slice(pos, lineEnd));
      writer.emit("plain", nl);
      i = lineEnd + nl.length;
      continue;
    }

    let isFrom = false;
    if (!continued && pos < lineEnd && isAlpha(text.charCodeAt(pos))) {
      let j = pos + 1;
      while (j < lineEnd && isAlpha(text.charCodeAt(j))) j += 1;
      const word = text.slice(pos, j);
      const upper = word.toUpperCase();
      if (DOCKER_INSTRUCTIONS.has(upper)) {
        writer.emit("keyword", word);
        isFrom = upper === "FROM";
        pos = j;
      }
    }

    while (pos < lineEnd && !writer.overflow) {
      const ch = text[pos]!;
      const cc = text.charCodeAt(pos);
      if (isHorizontalSpace(cc)) {
        let j = pos + 1;
        while (j < lineEnd && isHorizontalSpace(text.charCodeAt(j))) j += 1;
        writer.emit("plain", text.slice(pos, j));
        pos = j;
        continue;
      }
      if (ch === '"' || ch === "'") {
        if (ch === '"') {
          pos = scanShellDoubleQuote(text, pos, lineEnd, writer);
        } else {
          const sEnd = Math.min(
            lineEnd,
            scanQuoted(text, pos, "'", false, false),
          );
          writer.emit("string", text.slice(pos, sEnd));
          pos = sEnd;
        }
        continue;
      }
      if (ch === "$") {
        const varEnd = scanShellVar(text, pos, lineEnd);
        if (varEnd > pos + 1) {
          writer.emit("property", text.slice(pos, varEnd));
          pos = varEnd;
          continue;
        }
      }
      if (ch === "-" && text[pos + 1] === "-") {
        let j = pos + 2;
        while (
          j < lineEnd &&
          (isIdentPart(text.charCodeAt(j)) || text[j] === "-")
        ) {
          j += 1;
        }
        writer.emit("meta", text.slice(pos, j));
        pos = j;
        continue;
      }
      if (isFrom && isAlpha(cc)) {
        let j = pos + 1;
        while (j < lineEnd && isAlpha(text.charCodeAt(j))) j += 1;
        const word = text.slice(pos, j);
        if (word.toUpperCase() === "AS") {
          writer.emit("keyword", word);
        } else {
          writer.emit("plain", word);
        }
        pos = j;
        continue;
      }
      writer.emit("plain", ch);
      pos += 1;
    }

    const lineText = text.slice(i, lineEnd).trimEnd();
    continued = lineText.endsWith("\\");
    writer.emit("plain", nl);
    i = lineEnd + nl.length;
  }
}

function tokenizeInto(
  text: string,
  language: SyntaxLanguage,
  writer: TokenWriter,
): void {
  if (language === "json") {
    tokenizeJson(text, writer);
    return;
  }
  if (language === "html") {
    tokenizeMarkup(text, writer);
    return;
  }
  if (language === "css") {
    tokenizeCssRange(text, 0, text.length, writer);
    return;
  }
  if (language === "shell") {
    tokenizeShellRange(text, 0, text.length, writer);
    return;
  }
  if (language === "yaml") {
    tokenizeYaml(text, writer);
    return;
  }
  if (language === "toml") {
    tokenizeTomlOrIni(text, true, writer);
    return;
  }
  if (language === "ini") {
    tokenizeTomlOrIni(text, false, writer);
    return;
  }
  if (language === "markdown") {
    tokenizeMarkdown(text, writer);
    return;
  }
  if (language === "diff") {
    tokenizeDiff(text, writer);
    return;
  }
  if (language === "makefile") {
    tokenizeMakefile(text, writer);
    return;
  }
  if (language === "dockerfile") {
    tokenizeDockerfile(text, writer);
    return;
  }
  const spec = CODE_SPECS[language];
  if (spec) {
    scanCodeRange(text, 0, text.length, spec, writer, false);
    return;
  }
  writer.emit("plain", text);
}

export function tokenizeCode(
  text: string,
  language: SyntaxLanguage,
): SyntaxToken[] | null {
  if (text.length > MAX_HIGHLIGHT_CHARS) return null;
  if (text.length === 0) return [];
  const writer = new TokenWriter();
  tokenizeInto(text, language, writer);
  if (writer.overflow) return null;
  return writer.tokens;
}

export function splitTokensAroundLine(
  tokens: readonly SyntaxToken[],
  line: number,
): {
  before: SyntaxToken[];
  target: SyntaxToken[];
  after: SyntaxToken[];
} | null {
  if (!Number.isInteger(line) || line < 1) return null;
  const before: SyntaxToken[] = [];
  const target: SyntaxToken[] = [];
  const after: SyntaxToken[] = [];
  let currentLine = 1;
  let reachedTarget = false;
  let finishedTarget = false;

  const pushToken = (
    list: SyntaxToken[],
    kind: SyntaxTokenKind,
    text: string,
  ) => {
    if (!text) return;
    const last = list[list.length - 1];
    if (last && last.kind === kind) {
      last.text += text;
    } else {
      list.push({ kind, text });
    }
  };

  for (const token of tokens) {
    if (finishedTarget) {
      pushToken(after, token.kind, token.text);
      continue;
    }
    let pos = 0;
    const text = token.text;
    while (pos < text.length) {
      if (finishedTarget) {
        pushToken(after, token.kind, text.slice(pos));
        break;
      }
      const nl = text.indexOf("\n", pos);
      if (currentLine < line) {
        if (nl < 0) {
          pushToken(before, token.kind, text.slice(pos));
          break;
        }
        pushToken(before, token.kind, text.slice(pos, nl + 1));
        pos = nl + 1;
        currentLine += 1;
        if (currentLine === line) reachedTarget = true;
      } else {
        reachedTarget = true;
        if (nl < 0) {
          pushToken(target, token.kind, text.slice(pos));
          break;
        }
        pushToken(target, token.kind, text.slice(pos, nl));
        pushToken(after, token.kind, text.slice(nl));
        finishedTarget = true;
        break;
      }
    }
  }

  if (line === 1) reachedTarget = true;
  if (!reachedTarget) return null;

  const lastTarget = target[target.length - 1];
  if (lastTarget && lastTarget.text.endsWith("\r")) {
    const trimmed = lastTarget.text.slice(0, -1);
    if (trimmed) {
      lastTarget.text = trimmed;
    } else {
      target.pop();
    }
    if (after.length > 0 && after[0]!.kind === lastTarget.kind) {
      after[0]!.text = "\r" + after[0]!.text;
    } else {
      after.unshift({ kind: lastTarget.kind, text: "\r" });
    }
  }

  return { before, target, after };
}
