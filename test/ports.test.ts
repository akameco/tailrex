import { describe, expect, test } from "bun:test";
import {
  collectSessionPorts,
  connectHostOf,
  findActivePortTarget,
  formatPortPrimaryLabel,
  formatPortProcessLabel,
  isNoisePort,
  parseBlockPortsSnapshot,
  type BlockPortsSnapshot,
} from "../web/src/core/ports";
import type { SessionEntry } from "../web/src/store";

describe("ports core", () => {
  test("parseBlockPortsSnapshot parses valid snapshots and drops invalid entries", () => {
    expect(parseBlockPortsSnapshot(null)).toBeNull();
    expect(parseBlockPortsSnapshot({ status: "ok" })).toBeNull();

    const parsed = parseBlockPortsSnapshot({
      status: "ok",
      ports: [
        { port: 5173, address: "127.0.0.1", protocol: "tcp", pid: 100 },
        { port: 0, address: "127.0.0.1", protocol: "tcp" },
        { port: 70000, address: "127.0.0.1", protocol: "tcp" },
      ],
      processes: [
        {
          pid: 100,
          name: "node",
          script: "/app/node_modules/.bin/vite",
          cwd: "/app",
        },
        { pid: "bad", name: "x" },
      ],
    });

    expect(parsed).toEqual({
      status: "ok",
      ports: [{ port: 5173, address: "127.0.0.1", protocol: "tcp", pid: 100 }],
      processes: [
        {
          pid: 100,
          name: "node",
          script: "/app/node_modules/.bin/vite",
          cwd: "/app",
        },
      ],
    });
  });

  test("connectHostOf normalizes IPv4/IPv6 loopback and rejects zone-scoped addresses", () => {
    expect(connectHostOf("127.0.0.1")).toBe("127.0.0.1");
    expect(connectHostOf("0.0.0.0")).toBe("127.0.0.1");
    expect(connectHostOf("::1")).toBe("[::1]");
    expect(connectHostOf("::")).toBe("[::1]");
    expect(connectHostOf("fe80::1%1")).toBeNull();
    expect(connectHostOf("")).toBeNull();
  });

  test("formatPortProcessLabel extracts meaningful names from script, invoked_path, argv0, and name", () => {
    expect(
      formatPortProcessLabel({
        pid: 1,
        name: "node",
        script: "/repo/node_modules/.bin/vite",
      }),
    ).toBe("vite");
    expect(
      formatPortProcessLabel({
        pid: 1,
        name: "node",
        script: "/repo/node_modules/next/dist/bin/next",
      }),
    ).toBe("next");
    expect(
      formatPortProcessLabel({
        pid: 1,
        name: "node",
        script: "/repo/node_modules/astro/dist/cli/index.js",
      }),
    ).toBe("astro");
    expect(
      formatPortProcessLabel({
        pid: 1,
        name: "bun",
        script: "/repo/server.ts",
      }),
    ).toBe("server.ts");
    expect(
      formatPortProcessLabel({
        pid: 1,
        name: "claude.exe",
        invoked_path: "/Users/me/.local/bin/claude",
        argv0: "claude",
      }),
    ).toBe("claude");
  });

  test("isNoisePort filters agents, IDEs, databases, excluded ports, and non-web ports", () => {
    expect(isNoisePort(5432, { pid: 1, name: "postgres" })).toBe(true);
    expect(isNoisePort(9229, { pid: 1, name: "node" })).toBe(true);
    expect(
      isNoisePort(7298, { pid: 1, name: "bun" }, new Set([7298, 7299])),
    ).toBe(true);
    expect(
      isNoisePort(64328, {
        pid: 1,
        name: "claude.exe",
        path: "/Users/me/.local/share/node_modules/@anthropic-ai/claude-code/bin/claude.exe",
        invoked_path: "/Users/me/.local/bin/claude",
      }),
    ).toBe(true);
    expect(isNoisePort(57714, { pid: 2, name: "agy" })).toBe(true);
    expect(
      isNoisePort(5173, {
        pid: 3,
        name: "node",
        script: "/repo/node_modules/.bin/vite",
      }),
    ).toBe(false);
  });

  test("collectSessionPorts deduplicates, prioritizes current pane/window, excludes tailrex, and separates noise", () => {
    const session: SessionEntry = {
      session_id: "s1",
      label: "work",
      view: {
        revision: 1,
        session_id: "s1",
        label: "work",
        windows: [
          {
            window_id: "w1",
            label: "web",
            layers: [
              {
                layer_id: "l1",
                kind: "tile",
                blocks: [
                  { block_id: "b1", label: "agent" },
                  { block_id: "b2", label: "dev" },
                ],
              },
            ],
          },
          {
            window_id: "w2",
            label: "api",
            layers: [
              {
                layer_id: "l2",
                kind: "tile",
                blocks: [{ block_id: "b3", label: "server" }],
              },
            ],
          },
        ],
      },
    };

    const portsByBlock = new Map<string, BlockPortsSnapshot>([
      [
        "b1",
        {
          status: "ok",
          ports: [
            { port: 64328, address: "127.0.0.1", protocol: "tcp", pid: 10 },
            { port: 7298, address: "127.0.0.1", protocol: "tcp", pid: 11 },
            { port: 5353, address: "fe80::1%1", protocol: "udp", pid: 12 },
          ],
          processes: [
            { pid: 10, name: "claude.exe" },
            { pid: 11, name: "bun" },
            { pid: 12, name: "mdns" },
          ],
        },
      ],
      [
        "b2",
        {
          status: "ok",
          ports: [
            { port: 5173, address: "::1", protocol: "tcp", pid: 20 },
            { port: 5173, address: "127.0.0.1", protocol: "tcp", pid: 20 },
          ],
          processes: [
            {
              pid: 20,
              name: "node",
              script: "/repo/node_modules/.bin/vite",
              cwd: "/repo",
            },
          ],
        },
      ],
      [
        "b3",
        {
          status: "ok",
          ports: [
            { port: 3000, address: "::1", protocol: "tcp", pid: 30 },
            { port: 5432, address: "127.0.0.1", protocol: "tcp", pid: 31 },
          ],
          processes: [
            { pid: 30, name: "bun", script: "/repo/api/server.ts" },
            { pid: 31, name: "postgres" },
          ],
        },
      ],
    ]);

    const result = collectSessionPorts({
      session,
      portsByBlock,
      currentWindowId: "w1",
      currentBlockId: "b1",
      excludedPorts: new Set([7298, 7299]),
    });

    expect(
      result.visible.map((p) => [
        p.port,
        p.connectHost,
        p.processName,
        p.inCurrentWindow,
      ]),
    ).toEqual([
      [5173, "127.0.0.1", "vite", true],
      [3000, "[::1]", "server.ts", false],
    ]);
    expect(result.other.map((p) => [p.port, p.processName])).toEqual([
      [64328, "claude"],
      [5432, "postgres"],
    ]);
  });

  test("findActivePortTarget prefers preferredBlockId and IPv4 over IPv6", () => {
    const portsByBlock = new Map<string, BlockPortsSnapshot>([
      [
        "b1",
        {
          status: "ok",
          ports: [{ port: 3000, address: "::1", protocol: "tcp" }],
          processes: [],
        },
      ],
      [
        "b2",
        {
          status: "ok",
          ports: [
            { port: 3000, address: "::1", protocol: "tcp" },
            { port: 3000, address: "127.0.0.1", protocol: "tcp" },
          ],
          processes: [],
        },
      ],
    ]);

    expect(
      findActivePortTarget(portsByBlock, 3000, { preferredBlockId: "b2" }),
    ).toEqual({
      port: 3000,
      connectHost: "127.0.0.1",
      blockId: "b2",
    });
    expect(
      findActivePortTarget(portsByBlock, 3000, { preferredBlockId: "b1" }),
    ).toEqual({
      port: 3000,
      connectHost: "[::1]",
      blockId: "b1",
    });
    expect(
      findActivePortTarget(portsByBlock, 3000, {
        excludedPorts: new Set([3000]),
      }),
    ).toBeNull();
    expect(findActivePortTarget(portsByBlock, 9999)).toBeNull();
  });

  test("findActivePortTarget ignores a remote block's port, even when preferred", () => {
    const listening: BlockPortsSnapshot = {
      status: "ok",
      ports: [{ port: 3000, address: "127.0.0.1", protocol: "tcp" }],
      processes: [],
    };
    const options = {
      preferredBlockId: "remote",
      isRemote: (blockId: string) => blockId === "remote",
    };
    const remoteOnly = new Map([["remote", listening]]);
    const both = new Map([...remoteOnly, ["local", listening] as const]);

    expect(findActivePortTarget(remoteOnly, 3000, options)).toBeNull();
    expect(findActivePortTarget(both, 3000, options)?.blockId).toBe("local");
  });

  test("collectSessionPorts enriches portless routes, filters proxy port, and formats primary label", () => {
    const session: SessionEntry = {
      session_id: "s1",
      label: "work",
      view: {
        revision: 1,
        session_id: "s1",
        label: "work",
        windows: [
          {
            window_id: "w1",
            label: "web",
            layers: [
              {
                layer_id: "l1",
                kind: "tile",
                blocks: [{ block_id: "b1", label: "dev" }],
              },
            ],
          },
        ],
      },
    };

    const portsByBlock = new Map<string, BlockPortsSnapshot>([
      [
        "b1",
        {
          status: "ok",
          ports: [
            { port: 1355, address: "127.0.0.1", protocol: "tcp", pid: 1 },
            { port: 4127, address: "127.0.0.1", protocol: "tcp", pid: 2 },
            { port: 3000, address: "127.0.0.1", protocol: "tcp", pid: 3 },
          ],
          processes: [
            { pid: 1, name: "node" },
            { pid: 2, name: "node", script: "/repo/node_modules/.bin/next" },
            { pid: 3, name: "bun", script: "/repo/server.ts" },
          ],
        },
      ],
    ]);

    const result = collectSessionPorts({
      session,
      portsByBlock,
      currentWindowId: "w1",
      currentBlockId: "b1",
      excludedPorts: new Set([1355]),
      portlessByPort: new Map([
        [
          4127,
          { port: 4127, hostname: "myapp.localhost", displayName: "myapp" },
        ],
      ]),
    });

    expect(result.visible.map((p) => formatPortPrimaryLabel(p))).toEqual([
      ":3000",
      "myapp",
    ]);
    expect(result.visible.find((p) => p.port === 4127)?.portlessHost).toBe(
      "myapp.localhost",
    );
  });
});
