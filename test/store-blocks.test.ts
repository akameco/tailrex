import { describe, expect, test } from "bun:test";
import type { RexControl, RexEvent } from "../web/src/rex";
import { Store } from "../web/src/store";

type EventListener = (event: RexEvent) => void;

function createFakeRex(
  handler: (method: string, payload?: unknown) => Promise<unknown>,
) {
  const listeners = new Set<EventListener>();
  const calls: { method: string; payload?: unknown }[] = [];
  const rex = {
    onEvent(listener: EventListener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    call<T = unknown>(method: string, payload?: unknown) {
      calls.push({ method, payload });
      return handler(method, payload) as Promise<T>;
    },
  } as unknown as RexControl;
  return {
    rex,
    calls,
    emit(event: RexEvent) {
      for (const listener of listeners) listener(event);
    },
  };
}

describe("Store with Rex 1.1 blocks", () => {
  test("skips terminal methods for non-terminal blocks and survives partial errors", async () => {
    let catalogCalls = 0;
    let statusCalls = 0;
    let hostsCalls = 0;
    let deadAvailability: { state: string; reason: string } | null = {
      state: "unavailable",
      reason: "plugin_crashed",
    };
    const { rex, calls, emit } = createFakeRex(async (method, payload) => {
      if (method === "session.attach_all") {
        return { sessions: [{ session_id: "s1", label: "work" }] };
      }
      if (method === "block_creator.list") {
        catalogCalls++;
        return {
          generation: catalogCalls,
          creators: [
            {
              name: "com.superlogical.terminal",
              title: "Terminal",
              flavors: [
                {
                  name: "shell",
                  flavor: "com.superlogical.terminal.shell",
                  title: "Shell",
                  ui: ["terminal"],
                },
              ],
              api: {
                methods: {
                  program_status: {},
                  process: {},
                  ports: {},
                  title: {},
                },
              },
            },
            {
              name: "com.superlogical.fs",
              title: "Files",
              flavors: [
                {
                  name: "browser",
                  flavor: "com.superlogical.fs.browser",
                  title: "File browser",
                  ui: ["terminal"],
                },
              ],
              api: {
                methods: {
                  selected: {},
                  download_begin: {},
                  upload_begin: {},
                },
              },
            },
          ],
        };
      }
      if (method === "server.status") {
        statusCalls++;
        return {
          host_id: "local-host",
          plugins: [{ name: "demo", version: "1.0.0" }],
        };
      }
      if (method === "server.version") {
        return { rex_version: "1.1.0-preview.2", api_revision: 64 };
      }
      if (method === "hosts.list") {
        hostsCalls++;
        return { hosts: [{ id: "host:1", label: "mini" }] };
      }
      if (method === "session.view") {
        return {
          revision: 1,
          session_id: "s1",
          label: "work",
          windows: [
            {
              window_id: "w1",
              layers: [
                {
                  layer_id: "l1",
                  kind: "tiled",
                  blocks: [
                    {
                      block_id: "b-term",
                      creator_name: "com.superlogical.terminal",
                      flavor: "com.superlogical.terminal.shell",
                    },
                    {
                      block_id: "b-fs",
                      creator_name: "com.superlogical.fs",
                      flavor: "com.superlogical.fs.browser",
                    },
                    {
                      block_id: "b-dead",
                      creator_name: "com.example.dead",
                      flavor: "com.example.dead.view",
                      availability: deadAvailability,
                    },
                  ],
                },
              ],
            },
          ],
        };
      }
      if (method === "block.method") {
        const { block_id, method: bm } = payload as {
          block_id: string;
          method: string;
        };
        if (block_id === "b-fs" || block_id === "b-dead") {
          throw new Error(`unexpected method ${bm} on ${block_id}`);
        }
        if (bm === "program_status") {
          return { records: [{ state: "working", app: "claude-code" }] };
        }
        if (bm === "title") return { title: "Main Shell" };
        throw new Error("simulated transient error");
      }
      return {};
    });

    const store = new Store(rex);
    try {
      await store.load();
      await Bun.sleep(150);

      expect(store.serverHostId).toBe("local-host");
      expect(store.serverVersion?.rex_version).toBe("1.1.0-preview.2");
      expect(store.plugins).toHaveLength(1);
      expect(store.hosts).toHaveLength(1);
      expect(store.catalog.flavors.has("com.superlogical.fs.browser")).toBe(
        true,
      );
      expect(store.status.get("b-term")?.status).toBe("working");
      expect(store.titles.get("b-term")).toBe("Main Shell");

      const badCalls = calls.filter(
        (c) =>
          c.method === "block.method" &&
          ["b-fs", "b-dead"].includes(
            (c.payload as { block_id: string }).block_id,
          ),
      );
      expect(badCalls).toEqual([]);

      await store.refreshPortsForSession("s1");
      const portCalls = calls.filter(
        (c) =>
          c.method === "block.method" &&
          (c.payload as { method: string }).method === "ports",
      );
      expect(
        portCalls.every(
          (c) => (c.payload as { block_id: string }).block_id === "b-term",
        ),
      ).toBe(true);

      emit({ type: "block_creators_changed", payload: { generation: 2 } });
      emit({ type: "plugins_changed", payload: {} });
      emit({ type: "hosts_changed", payload: {} });
      deadAvailability = null;
      emit({
        type: "session_event",
        payload: {
          session_id: "s1",
          event: {
            type: "block_availability_changed",
            payload: { block_id: "b-dead", availability: null },
          },
        },
      });
      await Bun.sleep(150);

      expect(catalogCalls).toBe(2);
      expect(statusCalls).toBe(2);
      expect(hostsCalls).toBe(2);
      expect(store.findBlock("b-dead")?.block.availability).toBeNull();
    } finally {
      store.dispose();
    }
  });

  test("works cleanly with Rex 1.0.x responses lacking plugins, ui, and host_id", async () => {
    const { rex } = createFakeRex(async (method) => {
      if (method === "session.attach_all") {
        return { sessions: [{ session_id: "s1", label: "legacy" }] };
      }
      if (method === "block_creator.list") {
        return {
          creators: [
            {
              name: "com.superlogical.terminal",
              title: "Terminal",
              flavors: [
                {
                  name: "shell",
                  flavor: "com.superlogical.terminal.shell",
                  title: "Shell",
                },
              ],
              api: {
                methods: {
                  program_status: {},
                  process: {},
                  ports: {},
                  title: {},
                },
              },
            },
          ],
        };
      }
      if (method === "server.status") return { session_count: 1 };
      if (method === "server.version") return { rex_version: "1.0.1" };
      if (method === "hosts.list") return { hosts: [] };
      if (method === "session.view") {
        return {
          revision: 1,
          session_id: "s1",
          label: "legacy",
          windows: [
            {
              window_id: "w1",
              layers: [
                {
                  layer_id: "l1",
                  kind: "tiled",
                  blocks: [
                    {
                      block_id: "b1",
                      creator_name: "com.superlogical.terminal",
                      flavor: "com.superlogical.terminal.shell",
                    },
                  ],
                },
              ],
            },
          ],
        };
      }
      if (method === "block.method") return { records: [], title: "zsh" };
      return {};
    });

    const store = new Store(rex);
    try {
      await store.load();
      await Bun.sleep(150);
      expect(store.serverHostId).toBeNull();
      expect(store.plugins).toEqual([]);
      expect(store.hosts).toEqual([]);
      expect(store.serverVersion?.rex_version).toBe("1.0.1");
      expect(store.titles.get("b1")).toBe("zsh");
    } finally {
      store.dispose();
    }
  });
});
