import { extractProcessBaseName } from "./math";
import type { BlockProcess, ProcessEntry } from "./model";
import {
  AUDIO_CREATOR,
  FILE_VIEWER_FLAVOR,
  FS_BROWSER_FLAVOR,
  TERMINAL_CREATOR,
  TUNNEL_CREATOR,
} from "./rex-capabilities";

export type ToolId =
  | "claude"
  | "antigravity"
  | "codex"
  | "gemini"
  | "opencode"
  | "copilot"
  | "cursor"
  | "aider"
  | "amp"
  | "vercel"
  | "cloudflare"
  | "docker"
  | "git"
  | "vim"
  | "bun"
  | "node"
  | "python"
  | "rust"
  | "go"
  | "zig"
  | "database"
  | "k8s"
  | "ssh"
  | "file-browser"
  | "file-viewer"
  | "plugin-block"
  | "audio"
  | "tunnel"
  | "shell"
  | "process";

export type ToolDescriptor = { id: ToolId; label: string; color: string };

export type ToolInput = {
  app?: string;
  process?: BlockProcess;
  title?: string;
  hasActiveStatus?: boolean;
  creatorName?: string;
  flavor?: string;
};

export const TOOL_META: Record<ToolId, ToolDescriptor> = {
  claude: { id: "claude", label: "Claude Code", color: "#d97757" },
  antigravity: { id: "antigravity", label: "Antigravity", color: "#6ea8fe" },
  codex: { id: "codex", label: "Codex", color: "#10a37f" },
  gemini: { id: "gemini", label: "Gemini", color: "#8ab4f8" },
  opencode: { id: "opencode", label: "OpenCode", color: "#e6e8ef" },
  copilot: { id: "copilot", label: "Copilot", color: "#a78bfa" },
  cursor: { id: "cursor", label: "Cursor", color: "#e6e8ef" },
  aider: { id: "aider", label: "Aider", color: "#34d399" },
  amp: { id: "amp", label: "Amp", color: "#f59e0b" },
  vercel: { id: "vercel", label: "Vercel", color: "#f8fafc" },
  cloudflare: { id: "cloudflare", label: "Cloudflare", color: "#f38020" },
  docker: { id: "docker", label: "Docker", color: "#38bdf8" },
  git: { id: "git", label: "Git", color: "#f05032" },
  vim: { id: "vim", label: "Neovim", color: "#57a143" },
  bun: { id: "bun", label: "Bun", color: "#fbf0df" },
  node: { id: "node", label: "Node.js", color: "#68a063" },
  python: { id: "python", label: "Python", color: "#ffd43b" },
  rust: { id: "rust", label: "Rust", color: "#dea584" },
  go: { id: "go", label: "Go", color: "#00add8" },
  zig: { id: "zig", label: "Zig", color: "#f7a41d" },
  database: { id: "database", label: "Database", color: "#60a5fa" },
  k8s: { id: "k8s", label: "Kubernetes", color: "#3b82f6" },
  ssh: { id: "ssh", label: "SSH", color: "#38bdf8" },
  "file-browser": {
    id: "file-browser",
    label: "File browser",
    color: "#60a5fa",
  },
  "file-viewer": { id: "file-viewer", label: "File viewer", color: "#a78bfa" },
  "plugin-block": { id: "plugin-block", label: "Block", color: "#34d399" },
  audio: { id: "audio", label: "Audio", color: "#f472b6" },
  tunnel: { id: "tunnel", label: "Tunnel", color: "#fbbf24" },
  shell: { id: "shell", label: "Shell", color: "#9097a8" },
  process: { id: "process", label: "Terminal", color: "#a9b1d6" },
};

const ALIAS_ENTRIES: readonly [ToolId, readonly string[]][] = [
  ["claude", ["claude", "claude-code", "claudecode"]],
  ["antigravity", ["agy", "antigravity", "antigravity-cli"]],
  ["codex", ["codex", "openai-codex"]],
  ["gemini", ["gemini", "gemini-cli"]],
  ["opencode", ["opencode"]],
  ["copilot", ["copilot", "gh-copilot", "github-copilot"]],
  ["cursor", ["cursor", "cursor-agent"]],
  ["aider", ["aider"]],
  ["amp", ["amp", "ampcode"]],
  ["vercel", ["vercel", "vc", "next", "next-server", "turbo"]],
  ["cloudflare", ["wrangler", "cloudflared", "workerd"]],
  [
    "docker",
    ["docker", "docker-compose", "lazydocker", "podman", "orb", "orbctl"],
  ],
  ["git", ["git", "lazygit", "tig", "gh", "jj", "jujutsu", "delta"]],
  ["vim", ["nvim", "vim", "vi", "hx", "helix", "nano", "emacs"]],
  ["bun", ["bun", "bunx"]],
  [
    "node",
    [
      "node",
      "nodejs",
      "npm",
      "npx",
      "pnpm",
      "yarn",
      "deno",
      "tsx",
      "vite",
      "vitest",
    ],
  ],
  [
    "python",
    [
      "python",
      "python3",
      "python3.11",
      "python3.12",
      "python3.13",
      "uv",
      "pytest",
      "ipython",
      "pip",
      "pip3",
    ],
  ],
  ["rust", ["cargo", "rustc", "rustup"]],
  ["go", ["go", "gofmt", "air", "dlv"]],
  ["zig", ["zig"]],
  [
    "database",
    [
      "psql",
      "mysql",
      "sqlite3",
      "redis-cli",
      "mongosh",
      "pgcli",
      "mycli",
      "duckdb",
    ],
  ],
  ["k8s", ["kubectl", "k9s", "helm", "kubectx", "kubens", "minikube", "kind"]],
  ["ssh", ["ssh", "mosh", "sftp", "scp", "tailscale"]],
  [
    "shell",
    [
      "zsh",
      "bash",
      "fish",
      "sh",
      "dash",
      "ash",
      "ksh",
      "csh",
      "tcsh",
      "nu",
      "nushell",
      "pwsh",
      "login",
      "tmux",
      "zellij",
    ],
  ],
];

const TOOL_BY_ALIAS = new Map<string, ToolId>(
  ALIAS_ENTRIES.flatMap(([tool, aliases]) =>
    aliases.map((alias) => [alias, tool] as const),
  ),
);

const RUNTIME_TOOLS = new Set<ToolId>(["node", "bun", "python"]);

const SCRIPT_EXTENSIONS = /\.(exe|cmd|bat|mjs|cjs|js|ts|py|sh)$/i;

const TITLE_HINTS: readonly [RegExp, ToolId][] = [
  [/\bclaude(?:\s+code)?\b/i, "claude"],
  [/\bantigravity\b/i, "antigravity"],
  [/\bcodex\b/i, "codex"],
  [/\bgemini(?:\s+cli)?\b/i, "gemini"],
  [/\bopencode\b/i, "opencode"],
  [/\bcopilot\b/i, "copilot"],
  [/\bcursor\b/i, "cursor"],
  [/\baider\b/i, "aider"],
  [/\bvercel\b/i, "vercel"],
  [/\bwrangler\b/i, "cloudflare"],
  [/\bdocker\b/i, "docker"],
  [/\bnvim\b/i, "vim"],
  [/\bvim\b/i, "vim"],
  [/\blazygit\b/i, "git"],
  [/\bkubectl\b/i, "k8s"],
  [/\bssh\b/i, "ssh"],
];

const PACKAGE_HINTS: readonly [string, ToolId][] = [
  ["@anthropic-ai", "claude"],
  ["claude-code", "claude"],
  ["@openai/codex", "codex"],
  ["@google/gemini-cli", "gemini"],
  ["gemini-cli", "gemini"],
  ["antigravity", "antigravity"],
  ["opencode", "opencode"],
  ["vercel", "vercel"],
  ["wrangler", "cloudflare"],
];

function extractBaseName(raw: string): string {
  return extractProcessBaseName(raw, SCRIPT_EXTENSIONS);
}

function matchExactAlias(token: string): ToolId | null {
  const normalized = token.trim().toLowerCase();
  if (!normalized) return null;
  const direct = TOOL_BY_ALIAS.get(normalized);
  if (direct) return direct;
  if (/^python3(\.\d+)?$/.test(normalized)) return "python";
  const prefix = normalized.split(".")[0];
  if (prefix) return TOOL_BY_ALIAS.get(prefix) ?? null;
  return null;
}

export function matchToken(raw: string | undefined): ToolId | null {
  if (!raw) return null;
  const cleaned = extractBaseName(raw);
  const direct = matchExactAlias(cleaned);
  if (direct) return direct;
  const lower = raw.toLowerCase().replaceAll("\\", "/");
  for (const [hint, tool] of PACKAGE_HINTS) {
    if (
      lower.includes(`/${hint}/`) ||
      lower.endsWith(`/${hint}`) ||
      lower === hint
    )
      return tool;
  }
  return null;
}

function matchProcess(entry: ProcessEntry | null | undefined): ToolId | null {
  if (!entry) return null;
  const candidates = [
    entry.script,
    entry.invoked_path,
    entry.argv0,
    entry.name,
    entry.path,
  ];
  for (const candidate of candidates) {
    const matched = matchToken(candidate);
    if (matched) return matched;
  }
  return null;
}

function firstNonShellTool(
  ancestors: readonly ProcessEntry[] | null | undefined,
): ToolId | null {
  for (const ancestor of ancestors ?? []) {
    const tool = matchProcess(ancestor);
    if (tool && tool !== "shell") return tool;
  }
  return null;
}

function detectBlockKindTool(input: ToolInput): ToolId | null {
  if (input.flavor === FS_BROWSER_FLAVOR) return "file-browser";
  if (input.flavor === FILE_VIEWER_FLAVOR) return "file-viewer";
  if (input.creatorName === AUDIO_CREATOR) return "audio";
  if (input.creatorName === TUNNEL_CREATOR) return "tunnel";
  if (input.creatorName && input.creatorName !== TERMINAL_CREATOR)
    return "plugin-block";
  return null;
}

export function detectTool(input: ToolInput): ToolId {
  const blockKindTool = detectBlockKindTool(input);
  if (blockKindTool) return blockKindTool;
  const fgTool = matchProcess(input.process?.foreground);
  const appTool = matchToken(input.app);
  const ancestorTool = firstNonShellTool(input.process?.ancestors);

  if (fgTool && fgTool !== "shell" && !RUNTIME_TOOLS.has(fgTool)) return fgTool;
  if (appTool && appTool !== "shell") {
    if (
      !fgTool ||
      fgTool !== "shell" ||
      ancestorTool !== null ||
      input.hasActiveStatus
    )
      return appTool;
  }
  if (fgTool && RUNTIME_TOOLS.has(fgTool)) {
    return ancestorTool && !RUNTIME_TOOLS.has(ancestorTool)
      ? ancestorTool
      : fgTool;
  }
  if (ancestorTool) return ancestorTool;
  if (fgTool === "shell") return "shell";
  if (appTool) return appTool;
  if (input.process?.foreground) return "process";
  if (input.title) {
    for (const [pattern, tool] of TITLE_HINTS) {
      if (pattern.test(input.title)) return tool;
    }
  }
  return "shell";
}

function cleanProcessLabel(
  entry: ProcessEntry | null | undefined,
): string | undefined {
  if (!entry) return undefined;
  for (const candidate of [entry.script, entry.argv0, entry.name]) {
    if (!candidate) continue;
    const base = extractBaseName(candidate);
    if (base) return base;
  }
  return undefined;
}

export function processFallbackLabel(
  process: BlockProcess | undefined,
  toolId: ToolId,
): string | undefined {
  if (toolId !== "shell" && toolId !== "process")
    return TOOL_META[toolId].label;
  if (toolId === "process") return cleanProcessLabel(process?.foreground);
  const cwd = process?.foreground?.cwd;
  if (cwd) {
    const segment = cwd.split(/[\\/]/).filter(Boolean).pop();
    if (segment) return segment;
  }
  return cleanProcessLabel(process?.foreground);
}
