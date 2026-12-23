import { describe, expect, test } from "bun:test";
import { filterSessions } from "../web/src/core/sidebar-filter";
import {
  detectTool,
  processFallbackLabel,
  TOOL_META,
  type ToolId,
} from "../web/src/core/tool-icon";
import type { RexEvent } from "../web/src/rex";
import { pickApp, Store, type SessionEntry } from "../web/src/store";

describe("detectTool", () => {
  test("recognizes real Rex foreground processes across AI tools, platforms, and runtimes", () => {
    expect(
      detectTool({
        app: "antigravity",
        process: {
          foreground: {
            pid: 1,
            name: "agy.1797317162069675000.old",
            argv0: "agy",
            path: "/Users/me/.local/bin/agy.1797317162069675000.old",
          },
        },
      }),
    ).toBe("antigravity");
    expect(
      detectTool({
        process: {
          foreground: {
            pid: 2,
            name: "agy.1797317162069675000.old",
            argv0: "agy",
          },
        },
      }),
    ).toBe("antigravity");
    expect(
      detectTool({
        process: {
          foreground: {
            pid: 3,
            name: "claude.exe",
            argv0:
              "/Users/me/.local/share/mise/installs/node/latest/bin/claude",
          },
        },
      }),
    ).toBe("claude");
    expect(
      detectTool({
        process: { foreground: { pid: 4, name: "claude", argv0: "claude" } },
      }),
    ).toBe("claude");
    expect(
      detectTool({
        process: {
          foreground: {
            pid: 5,
            name: "zsh",
            argv0: "-zsh",
            invoked_path: "/bin/zsh",
            path: "/bin/zsh",
          },
        },
      }),
    ).toBe("shell");
    expect(
      detectTool({
        process: {
          foreground: {
            pid: 6,
            name: "node",
            script: "/Users/me/app/node_modules/.bin/vercel",
          },
        },
      }),
    ).toBe("vercel");
    expect(
      detectTool({
        process: {
          foreground: {
            pid: 7,
            name: "node",
            script: "/usr/local/lib/node_modules/@openai/codex/bin/codex.js",
          },
        },
      }),
    ).toBe("codex");
    expect(
      detectTool({
        process: { foreground: { pid: 8, name: "htop", argv0: "htop" } },
      }),
    ).toBe("process");

    const directCases: [string, ToolId][] = [
      ["gemini", "gemini"],
      ["opencode", "opencode"],
      ["copilot", "copilot"],
      ["cursor", "cursor"],
      ["aider", "aider"],
      ["amp", "amp"],
      ["wrangler", "cloudflare"],
      ["docker", "docker"],
      ["lazygit", "git"],
      ["nvim", "vim"],
      ["bun", "bun"],
      ["python3.12", "python"],
      ["cargo", "rust"],
      ["go", "go"],
      ["zig", "zig"],
      ["psql", "database"],
      ["kubectl", "k8s"],
      ["ssh", "ssh"],
    ];
    for (const [name, expected] of directCases) {
      expect(
        detectTool({ process: { foreground: { pid: 10, name, argv0: name } } }),
      ).toBe(expected);
    }
  });

  test("handles subshells spawned by agents vs plain shell after idle exit", () => {
    expect(
      detectTool({
        app: "claude-code",
        process: {
          foreground: { pid: 20, name: "zsh", argv0: "-zsh" },
          ancestors: [{ pid: 10, name: "claude", argv0: "claude" }],
        },
      }),
    ).toBe("claude");

    expect(
      detectTool({
        app: "claude-code",
        hasActiveStatus: false,
        process: {
          foreground: { pid: 20, name: "zsh", argv0: "-zsh" },
          ancestors: [{ pid: 1, name: "login" }],
        },
      }),
    ).toBe("shell");

    expect(
      detectTool({
        app: "claude-code",
        hasActiveStatus: true,
        process: {
          foreground: { pid: 20, name: "zsh", argv0: "-zsh" },
        },
      }),
    ).toBe("claude");
  });

  test("formats smart fallback labels for tools, processes, and shell directories", () => {
    expect(
      processFallbackLabel(
        { foreground: { pid: 1, name: "agy" } },
        "antigravity",
      ),
    ).toBe(TOOL_META.antigravity.label);
    expect(
      processFallbackLabel(
        { foreground: { pid: 2, name: "htop", argv0: "htop" } },
        "process",
      ),
    ).toBe("htop");
    expect(
      processFallbackLabel(
        {
          foreground: {
            pid: 3,
            name: "zsh",
            argv0: "-zsh",
            cwd: "/Users/me/dev/tailrex",
          },
        },
        "shell",
      ),
    ).toBe("tailrex");
    expect(
      processFallbackLabel(
        { foreground: { pid: 4, name: "zsh", argv0: "-zsh" } },
        "shell",
      ),
    ).toBe("zsh");
  });

  test("detects non-terminal Rex 1.1 blocks by creator_name and flavor", () => {
    expect(
      detectTool({
        creatorName: "com.superlogical.fs",
        flavor: "com.superlogical.fs.browser",
      }),
    ).toBe("file-browser");
    expect(
      detectTool({
        creatorName: "com.superlogical.viewer",
        flavor: "com.superlogical.viewer.file",
      }),
    ).toBe("file-viewer");
    expect(
      detectTool({
        creatorName: "com.superlogical.audio",
        flavor: "com.superlogical.audio.microphone",
      }),
    ).toBe("audio");
    expect(
      detectTool({
        creatorName: "com.superlogical.tunnel",
        flavor: "com.superlogical.tunnel.dial",
      }),
    ).toBe("tunnel");
    expect(
      detectTool({
        creatorName: "com.example.notes",
        flavor: "com.example.notes.page",
      }),
    ).toBe("plugin-block");
  });
});

describe("pickApp and Store process tracking", () => {
  test("pickApp prefers active records and keeps idle effective_app", () => {
    expect(
      pickApp([
        { state: "idle", app: "antigravity", effective_app: "antigravity" },
      ]),
    ).toBe("antigravity");
    expect(
      pickApp([
        { state: "idle", app: "antigravity" },
        { state: "working", app: "claude", effective_app: "claude-code" },
      ]),
    ).toBe("claude-code");
    expect(pickApp([])).toBeNull();
  });

  test("Store fetches process metadata, updates on process_changed, and prunes on block_closed", async () => {
    const listeners = new Set<(event: RexEvent) => void>();
    const fakeRex = {
      onEvent(listener: (event: RexEvent) => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async call(method: string, args: Record<string, unknown>) {
        if (method === "session.view") {
          return {
            revision: 1,
            session_id: "s1",
            label: "work",
            windows: [
              {
                window_id: "w1",
                label: "Window 00000001",
                layers: [
                  {
                    layer_id: "l1",
                    kind: "tiled",
                    blocks: [{ block_id: "b1" }],
                  },
                ],
              },
            ],
          };
        }
        if (method === "block.method" && args.method === "program_status") {
          return {
            records: [
              {
                state: "idle",
                app: "antigravity",
                effective_app: "antigravity",
              },
            ],
          };
        }
        if (method === "block.method" && args.method === "process") {
          return {
            foreground: { pid: 100, name: "agy", argv0: "agy" },
            ancestors: [],
          };
        }
        if (method === "block.method" && args.method === "title") {
          return { title: "" };
        }
        return {};
      },
    };
    const store = new Store(fakeRex as never);
    store.sessions = [{ session_id: "s1", label: "work", view: null }];
    await store.refreshSession("s1");
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(store.apps.get("b1")).toBe("antigravity");
    expect(store.processes.get("b1")?.foreground?.name).toBe("agy");

    for (const listener of listeners) {
      listener({
        type: "session_event",
        payload: {
          session_id: "s1",
          event: {
            type: "block_event",
            payload: {
              name: "process_changed",
              block_id: "b1",
              payload: {
                foreground: { pid: 200, name: "vercel", argv0: "vercel" },
                ancestors: [],
              },
            },
          },
        },
      });
    }
    expect(store.processes.get("b1")?.foreground?.name).toBe("vercel");

    for (const listener of listeners) {
      listener({
        type: "session_event",
        payload: {
          session_id: "s1",
          event: { type: "block_closed", payload: { block_id: "b1" } },
        },
      });
    }
    expect(store.apps.has("b1")).toBe(false);
    expect(store.processes.has("b1")).toBe(false);
  });

  test("filterSessions matches against extra tool fields", () => {
    const sessions: SessionEntry[] = [
      {
        session_id: "s1",
        label: "main",
        view: {
          revision: 1,
          session_id: "s1",
          label: "main",
          windows: [
            {
              window_id: "w1",
              label: "Window 12345678",
              layers: [
                { layer_id: "l1", kind: "tiled", blocks: [{ block_id: "b1" }] },
              ],
            },
          ],
        },
      },
    ];
    const matched = filterSessions(
      sessions,
      "antigravity",
      () => undefined,
      () => undefined,
      () => ["Antigravity", "agy"],
    );
    expect(matched).toHaveLength(1);
    expect(matched[0]?.windows.map((w) => w.window_id)).toEqual(["w1"]);
  });
});
