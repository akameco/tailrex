import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  adjacentBlockId,
  computeListSwipeFrame,
  computeTransitionDirection,
  decideListSwipe,
  decidePaneReturnSwipe,
  decideSwipe,
  listProgressDuringPaneReturn,
  lockPaneReturnSwipe,
  PANE_TRANSITION_MS,
  pickWarmTargets,
  rubberBandOffset,
  selectEvictions,
  settleDurationMs,
  SIDEBAR_PARALLAX_PCT,
} from "../web/src/core/pane-transition";
import { PaneManager, type PaneView } from "../web/src/pane-manager";
import type { RexControl } from "../web/src/rex";
import type { SessionEntry } from "../web/src/store";
import { TerminalView } from "../web/src/terminal-view";
import { TermStream } from "../web/src/termstream";
import type { VtTerminal } from "../web/src/vt";

class FakeSocket {
  binaryType = "arraybuffer";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer | string }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  sent: unknown[] = [];

  send(data: unknown) {
    this.sent.push(data);
  }

  close(code = 1000, reason = "") {
    this.onclose?.({ code, reason });
  }

  emitOpen() {
    this.onopen?.();
  }

  emitBinary(bytes: Uint8Array) {
    this.onmessage?.({ data: bytes.slice().buffer });
  }
}

function welcomeFrame(): Uint8Array {
  const frame = new Uint8Array(32);
  frame[0] = 0x81;
  return frame;
}

describe("TermStream snapshot restore", () => {
  test("restores immediately on the first chunk without waiting for the burst timer", () => {
    const socket = new FakeSocket();
    let restoredBytes = 0;
    const vt = {
      restore(data: Uint8Array) {
        restoredBytes = data.length;
        return data.length;
      },
      write() {},
      resize() {},
    } as unknown as VtTerminal;

    let readyCount = 0;
    const stream = new TermStream(
      "ws://local/api/data",
      vt,
      {
        onReady: () => readyCount++,
        onChange: () => {},
        onMessage: () => {},
        onEnd: () => {},
      },
      () => socket as unknown as WebSocket,
    );

    stream.open("AAAAAAAAAAAAAAAAAAAAAA");
    socket.emitOpen();
    socket.emitBinary(welcomeFrame());
    socket.emitBinary(new Uint8Array([1, 2, 3, 4]));

    expect(restoredBytes).toBe(4);
    expect(readyCount).toBe(1);
    stream.close();
  });

  test("waits for remaining chunks when the first chunk is incomplete", async () => {
    const socket = new FakeSocket();
    let attempts = 0;
    const vt = {
      restore(data: Uint8Array) {
        attempts++;
        return data.length >= 6 ? 6 : null;
      },
      write() {},
      resize() {},
    } as unknown as VtTerminal;

    let readyCount = 0;
    const stream = new TermStream(
      "ws://local/api/data",
      vt,
      {
        onReady: () => readyCount++,
        onChange: () => {},
        onMessage: () => {},
        onEnd: () => {},
      },
      () => socket as unknown as WebSocket,
    );

    stream.open("AAAAAAAAAAAAAAAAAAAAAA");
    socket.emitOpen();
    socket.emitBinary(welcomeFrame());
    socket.emitBinary(new Uint8Array([1, 2, 3]));
    expect(attempts).toBe(1);
    expect(readyCount).toBe(0);

    socket.emitBinary(new Uint8Array([4, 5, 6]));
    await Bun.sleep(40);
    expect(readyCount).toBe(1);
    stream.close();
  });
});

describe("TerminalView transition mounting", () => {
  const originalGlobals = {
    document: globalThis.document,
    window: globalThis.window,
    ResizeObserver: globalThis.ResizeObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    WebSocket: globalThis.WebSocket,
    devicePixelRatio: globalThis.devicePixelRatio,
  };
  let instantiateSpy: ReturnType<typeof spyOn> | null = null;

  afterEach(() => {
    instantiateSpy?.mockRestore();
    instantiateSpy = null;
    Object.assign(globalThis, originalGlobals);
  });

  function installDomAndWasmStubs() {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const renderHeaderOffset = 1024;
    const words = new Uint32Array(memory.buffer, renderHeaderOffset, 24);
    words[0] = 2;
    words[1] = 1;
    words[10] = 1;

    instantiateSpy = spyOn(WebAssembly, "instantiate").mockResolvedValue({
      exports: {
        memory,
        ghostty_wasm_alloc: () => 256,
        ghostty_wasm_free: () => {},
        rv_new: () => 1,
        rv_free: () => {},
        rv_restore: () => 0,
        rv_init_blank: () => 0,
        rv_write: () => {},
        rv_resize: () => 0,
        rv_scroll: () => {},
        rv_mode: () => 0,
        rv_render: () => renderHeaderOffset,
        rv_format_vt: () => 0,
        rv_scrollback_rows: () => 0,
      },
    } as unknown as WebAssembly.Instance &
      WebAssembly.WebAssemblyInstantiatedSource);

    const ctxStub = {
      font: "",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      textBaseline: "alphabetic",
      globalAlpha: 1,
      measureText: (text: string) => ({
        width: text.length * 8,
        fontBoundingBoxAscent: 10,
        fontBoundingBoxDescent: 3,
      }),
      setTransform: () => {},
      fillRect: () => {},
      fillText: () => {},
      strokeRect: () => {},
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {},
      setLineDash: () => {},
    };

    const makeElement = (tag: string) => {
      const el = {
        tagName: tag.toUpperCase(),
        className: "",
        width: 0,
        height: 0,
        style: {} as Record<string, string>,
        clientWidth: 320,
        clientHeight: 240,
        children: [] as unknown[],
        replaceChildren(...nodes: unknown[]) {
          this.children = nodes;
        },
        getContext: () => ctxStub,
        getBoundingClientRect: () => ({
          left: 0,
          top: 0,
          right: 320,
          bottom: 240,
          width: 320,
          height: 240,
        }),
      };
      return el;
    };

    const sockets: FakeSocket[] = [];
    Object.assign(globalThis, {
      devicePixelRatio: 1,
      window: { devicePixelRatio: 1 },
      document: {
        hidden: false,
        createElement: (tag: string) => makeElement(tag),
      },
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        queueMicrotask(() => cb(0));
        return 1;
      },
      cancelAnimationFrame: () => {},
      WebSocket: class {
        constructor() {
          const s = new FakeSocket();
          sockets.push(s);
          return s as unknown as FakeSocket;
        }
      },
    });

    const container = makeElement("div");
    return { container, sockets, makeElement };
  }

  function makeRex(resolveDataConnect?: () => void) {
    const holdConnect = resolveDataConnect !== undefined;
    let releaseConnect = () => {};
    const rex = {
      clientId: "c1",
      async call(method: string) {
        if (method === "data.connect" && holdConnect) {
          await new Promise<void>((resolve) => {
            releaseConnect = resolve;
          });
          resolveDataConnect?.();
        }
        return { ticket: "AAAAAAAAAAAAAAAAAAAAAA" };
      },
    } as unknown as RexControl;
    return { rex, releaseConnect: () => releaseConnect() };
  }

  test("keeps previous canvas until first frame draws and suppresses connecting status under 200ms", async () => {
    const { container, sockets, makeElement } = installDomAndWasmStubs();
    const oldCanvas = makeElement("canvas");
    container.replaceChildren(oldCanvas);

    const statuses: string[] = [];
    const { rex } = makeRex();
    const view = new TerminalView({
      rex,
      sessionId: "s1",
      blockId: "b1",
      container: container as unknown as HTMLElement,
      module: {} as WebAssembly.Module,
      dataUrl: "ws://local/api/data",
      fontSize: 14,
      fit: false,
      onStatus: (status) => statuses.push(status),
      onExit: () => {},
    });

    expect(container.children).toEqual([oldCanvas]);
    expect(view.mounted).toBe(false);

    await Bun.sleep(10);
    const socket = sockets[0]!;
    socket.emitOpen();
    socket.emitBinary(welcomeFrame());
    socket.emitBinary(new Uint8Array([1, 2, 3]));
    await Bun.sleep(20);

    expect(view.mounted).toBe(true);
    expect(container.children).toHaveLength(1);
    expect(container.children[0]).not.toBe(oldCanvas);
    expect(statuses).toEqual(["ready"]);
    view.dispose();
  });

  test("emits connecting status when connection takes over 200ms and does not mount after dispose", async () => {
    const { container, makeElement } = installDomAndWasmStubs();
    const oldCanvas = makeElement("canvas");
    container.replaceChildren(oldCanvas);

    const statuses: string[] = [];
    const { rex, releaseConnect } = makeRex(() => {});
    const view = new TerminalView({
      rex,
      sessionId: "s1",
      blockId: "b1",
      container: container as unknown as HTMLElement,
      module: {} as WebAssembly.Module,
      dataUrl: "ws://local/api/data",
      fontSize: 14,
      fit: false,
      onStatus: (status) => statuses.push(status),
      onExit: () => {},
    });

    await Bun.sleep(240);
    expect(statuses).toEqual(["connecting"]);
    expect(container.children).toEqual([oldCanvas]);

    view.dispose();
    releaseConnect();
    await Bun.sleep(20);
    expect(view.mounted).toBe(false);
    expect(container.children).toEqual([oldCanvas]);
  });

  test("suppresses background redraws and side effects until active, and fits immediately on ready", async () => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const renderHeaderOffset = 1024;
    const words = new Uint32Array(memory.buffer, renderHeaderOffset, 24);
    words[0] = 2;
    words[1] = 1;
    words[10] = 1;

    let renderCalls = 0;
    instantiateSpy = spyOn(WebAssembly, "instantiate").mockResolvedValue({
      exports: {
        memory,
        ghostty_wasm_alloc: () => 256,
        ghostty_wasm_free: () => {},
        rv_new: () => 1,
        rv_free: () => {},
        rv_restore: () => 0,
        rv_init_blank: () => 0,
        rv_write: () => {},
        rv_resize: () => 0,
        rv_scroll: () => {},
        rv_mode: () => 0,
        rv_render: () => {
          renderCalls++;
          return renderHeaderOffset;
        },
        rv_format_vt: () => 0,
        rv_scrollback_rows: () => 0,
      },
    } as unknown as WebAssembly.Instance &
      WebAssembly.WebAssemblyInstantiatedSource);

    const ctxStub = {
      font: "",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      textBaseline: "alphabetic",
      globalAlpha: 1,
      measureText: (text: string) => ({
        width: text.length * 8,
        fontBoundingBoxAscent: 10,
        fontBoundingBoxDescent: 3,
      }),
      setTransform: () => {},
      fillRect: () => {},
      fillText: () => {},
      strokeRect: () => {},
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {},
      setLineDash: () => {},
    };

    const makeEl = (tag: string) => ({
      tagName: tag.toUpperCase(),
      className: "",
      width: 0,
      height: 0,
      style: {} as Record<string, string>,
      clientWidth: 320,
      clientHeight: 240,
      children: [] as unknown[],
      replaceChildren(...nodes: unknown[]) {
        this.children = nodes;
      },
      getContext: () => ctxStub,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        right: 320,
        bottom: 240,
        width: 320,
        height: 240,
      }),
    });

    const sockets: FakeSocket[] = [];
    Object.assign(globalThis, {
      devicePixelRatio: 1,
      window: { devicePixelRatio: 1 },
      document: { hidden: false, createElement: (tag: string) => makeEl(tag) },
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        queueMicrotask(() => cb(0));
        return 1;
      },
      cancelAnimationFrame: () => {},
      WebSocket: class {
        constructor() {
          const s = new FakeSocket();
          sockets.push(s);
          return s as unknown as FakeSocket;
        }
      },
    });

    const calls: string[] = [];
    const rex = {
      clientId: "c1",
      async call(method: string) {
        calls.push(method);
        return { ticket: "AAAAAAAAAAAAAAAAAAAAAA" };
      },
    } as unknown as RexControl;

    const statuses: string[] = [];
    const atBottomEvents: boolean[] = [];
    const bgColors: string[] = [];
    const container = makeEl("div");
    const view = new TerminalView({
      rex,
      sessionId: "s1",
      blockId: "b1",
      container: container as unknown as HTMLElement,
      module: {} as WebAssembly.Module,
      dataUrl: "ws://local/api/data",
      fontSize: 14,
      fit: true,
      active: false,
      onStatus: (s) => statuses.push(s),
      onAtBottom: (b) => atBottomEvents.push(b),
      onBackgroundColor: (c) => bgColors.push(c),
      onExit: () => {},
    });

    await Bun.sleep(10);
    const socket = sockets[0]!;
    socket.emitOpen();
    socket.emitBinary(welcomeFrame());
    socket.emitBinary(new Uint8Array([1, 2, 3]));
    await Bun.sleep(20);

    // Mounted with first frame, immediate fit triggered, status/atBottom suppressed while inactive
    expect(view.mounted).toBe(true);
    expect(bgColors).toHaveLength(1);
    expect(statuses).toEqual([]);
    expect(atBottomEvents).toEqual([]);
    expect(calls).toContain("session.own_block");
    expect(calls).toContain("block.method");

    // Subsequent background stream updates skip render/draw until prepareForShow / setActive(true)
    const countAfterFirstFrame = renderCalls;
    socket.emitBinary(new Uint8Array([4, 5, 6]));
    await Bun.sleep(20);
    expect(renderCalls).toBe(countAfterFirstFrame);

    view.setActive(true);
    expect(statuses).toEqual(["ready"]);
    expect(atBottomEvents).toEqual([true]);
    expect(renderCalls).toBe(countAfterFirstFrame + 1);
    view.dispose();
  });
});

function makeSessions(): SessionEntry[] {
  return [
    {
      session_id: "s1",
      label: "one",
      view: {
        revision: 1,
        session_id: "s1",
        label: "one",
        windows: [
          {
            window_id: "w1",
            layers: [
              {
                layer_id: "l1",
                kind: "tiled",
                blocks: [
                  { block_id: "b0" },
                  { block_id: "b1" },
                  { block_id: "b2" },
                  { block_id: "b3" },
                ],
              },
            ],
          },
          {
            window_id: "w2",
            layers: [
              { layer_id: "l2", kind: "tiled", blocks: [{ block_id: "b4" }] },
            ],
          },
        ],
      },
    },
    {
      session_id: "s2",
      label: "two",
      view: {
        revision: 1,
        session_id: "s2",
        label: "two",
        windows: [
          {
            window_id: "w3",
            layers: [
              { layer_id: "l3", kind: "tiled", blocks: [{ block_id: "b5" }] },
            ],
          },
        ],
      },
    },
  ];
}

describe("pane-transition pure helpers", () => {
  test("computes direction across blocks, windows, and sessions", () => {
    const sessions = makeSessions();
    expect(
      computeTransitionDirection(
        null,
        { sessionId: "s1", windowId: "w1", blockId: "b0" },
        sessions,
      ),
    ).toBe("none");
    expect(
      computeTransitionDirection(
        { sessionId: "s1", windowId: "w1", blockId: "b1" },
        { sessionId: "s1", windowId: "w1", blockId: "b1" },
        sessions,
      ),
    ).toBe("none");
    expect(
      computeTransitionDirection(
        { sessionId: "s1", windowId: "w1", blockId: "b0" },
        { sessionId: "s1", windowId: "w1", blockId: "b2" },
        sessions,
      ),
    ).toBe("forward");
    expect(
      computeTransitionDirection(
        { sessionId: "s1", windowId: "w1", blockId: "b2" },
        { sessionId: "s1", windowId: "w1", blockId: "b0" },
        sessions,
      ),
    ).toBe("backward");
    expect(
      computeTransitionDirection(
        { sessionId: "s1", windowId: "w1", blockId: "b0" },
        { sessionId: "s1", windowId: "w2", blockId: "b4" },
        sessions,
      ),
    ).toBe("forward");
    expect(
      computeTransitionDirection(
        { sessionId: "s2", windowId: "w3", blockId: "b5" },
        { sessionId: "s1", windowId: "w1", blockId: "b0" },
        sessions,
      ),
    ).toBe("backward");
  });

  test("finds adjacent blocks and warm targets in distance order", () => {
    const sessions = makeSessions();
    const cur = { sessionId: "s1", windowId: "w1", blockId: "b1" };
    expect(adjacentBlockId(cur, sessions, -1)).toBe("b0");
    expect(adjacentBlockId(cur, sessions, 1)).toBe("b2");
    expect(
      adjacentBlockId(
        { sessionId: "s1", windowId: "w1", blockId: "b0" },
        sessions,
        -1,
      ),
    ).toBeNull();
    expect(
      adjacentBlockId(
        { sessionId: "s1", windowId: "w1", blockId: "b3" },
        sessions,
        1,
      ),
    ).toBeNull();

    expect(pickWarmTargets(cur, sessions, 6).map((t) => t.blockId)).toEqual([
      "b2",
      "b0",
      "b3",
    ]);
    expect(pickWarmTargets(cur, sessions, 3).map((t) => t.blockId)).toEqual([
      "b2",
      "b0",
    ]);
  });

  test("evicts oldest unprotected keys and never evicts primary protected key", () => {
    expect(
      selectEvictions(["a", "b", "c", "d"], new Set(["c", "d"]), 3),
    ).toEqual(["a"]);
    expect(
      selectEvictions(["a", "b", "c", "d"], new Set(["d", "a", "b", "c"]), 2),
    ).toEqual(["a", "b"]);
  });

  test("computes swipe decisions, rubber band, and settle duration", () => {
    expect(decideSwipe(100, 0, 320, true, true)).toBe("prev");
    expect(decideSwipe(-100, 0, 320, true, true)).toBe("next");
    expect(decideSwipe(-20, -0.5, 320, true, true)).toBe("next");
    expect(decideSwipe(100, 0, 320, false, true)).toBe("cancel");
    expect(decideSwipe(20, 0.1, 320, true, true)).toBe("cancel");

    const rb = rubberBandOffset(100, 320);
    expect(rb).toBeGreaterThan(0);
    expect(rb).toBeLessThan(100);

    expect(settleDurationMs(0)).toBeGreaterThanOrEqual(140);
    expect(settleDurationMs(1)).toBe(PANE_TRANSITION_MS);
  });

  test("computes list swipe decisions and parallax frames", () => {
    expect(decideListSwipe(100, 0, 320)).toBe("list");
    expect(decideListSwipe(20, 0.5, 320)).toBe("list");
    expect(decideListSwipe(20, 0.1, 320)).toBe("cancel");
    expect(decideListSwipe(-100, -0.8, 320)).toBe("cancel");

    expect(computeListSwipeFrame(-0.2)).toEqual({
      progress: 0,
      mainTranslatePct: 0,
      sidebarTranslatePct: -SIDEBAR_PARALLAX_PCT,
      scrimOpacity: 1,
    });
    expect(computeListSwipeFrame(0.5)).toEqual({
      progress: 0.5,
      mainTranslatePct: 50,
      sidebarTranslatePct: -SIDEBAR_PARALLAX_PCT * 0.5,
      scrimOpacity: 0.5,
    });
    expect(computeListSwipeFrame(1.4)).toEqual({
      progress: 1,
      mainTranslatePct: 100,
      sidebarTranslatePct: 0,
      scrimOpacity: 0,
    });
  });

  test("a leftward swipe on the list returns to the pane", () => {
    expect(lockPaneReturnSwipe(-6, 2, 10)).toBe("wait");
    expect(lockPaneReturnSwipe(-30, 5, 10)).toBe("swipe");
    expect(lockPaneReturnSwipe(-30, 25, 10)).toBe("ignore");
    expect(lockPaneReturnSwipe(30, 0, 10)).toBe("ignore");

    expect(listProgressDuringPaneReturn(0, 320)).toBe(1);
    expect(listProgressDuringPaneReturn(-160, 320)).toBe(0.5);
    expect(listProgressDuringPaneReturn(-400, 320)).toBe(0);
    expect(listProgressDuringPaneReturn(40, 320)).toBe(1);

    expect(decidePaneReturnSwipe(-100, 0, 320)).toBe("pane");
    expect(decidePaneReturnSwipe(-20, -0.5, 320)).toBe("pane");
    expect(decidePaneReturnSwipe(-20, -0.1, 320)).toBe("cancel");
    expect(decidePaneReturnSwipe(100, 0.8, 320)).toBe("cancel");
  });
});

describe("PaneManager pool and swipe lifecycle", () => {
  const originalDocument = globalThis.document;

  afterEach(() => {
    globalThis.document = originalDocument;
  });

  function installStubDom() {
    class StubClassList {
      #set = new Set<string>();
      constructor(initial = "") {
        for (const cls of initial.split(/\s+/).filter(Boolean))
          this.#set.add(cls);
      }
      add(...names: string[]) {
        for (const n of names) this.#set.add(n);
      }
      remove(...names: string[]) {
        for (const n of names) this.#set.delete(n);
      }
      toggle(name: string, force?: boolean) {
        if (force === undefined) {
          if (this.#set.has(name)) this.#set.delete(name);
          else this.#set.add(name);
        } else if (force) this.#set.add(name);
        else this.#set.delete(name);
      }
      contains(name: string) {
        return this.#set.has(name);
      }
      toString() {
        return [...this.#set].join(" ");
      }
    }

    type StubEl = {
      tagName: string;
      style: Record<string, string>;
      clientWidth: number;
      children: StubEl[];
      parent: StubEl | null;
      textContent: string;
      classList: StubClassList;
      className: string;
      setAttribute: (k: string, v: string) => void;
      append: (...nodes: StubEl[]) => void;
      remove: () => void;
      replaceChildren: (...nodes: StubEl[]) => void;
    };

    const makeEl = (tag: string): StubEl => {
      const classList = new StubClassList();
      const el: StubEl = {
        tagName: tag.toUpperCase(),
        style: {},
        clientWidth: 320,
        children: [],
        parent: null,
        textContent: "",
        classList,
        get className() {
          return classList.toString();
        },
        set className(val: string) {
          const next = new StubClassList(val);
          el.classList = next;
        },
        setAttribute: () => {},
        append(...nodes: StubEl[]) {
          for (const node of nodes) {
            node.parent = el;
            el.children.push(node);
          }
        },
        remove() {
          if (!el.parent) return;
          el.parent.children = el.parent.children.filter((c) => c !== el);
          el.parent = null;
        },
        replaceChildren(...nodes: StubEl[]) {
          el.children = [];
          el.append(...nodes);
        },
      };
      return el;
    };

    Object.assign(globalThis, {
      document: {
        createElement: (tag: string) => makeEl(tag),
      },
    });
    return makeEl("div");
  }

  test("caches views, prewarms siblings, propagates fit, prunes closed blocks, and supports swipe", async () => {
    const container = installStubDom();
    const sessions = makeSessions();
    const created: string[] = [];
    const views = new Map<
      string,
      PaneView & {
        active: boolean;
        disposed: boolean;
        paused: boolean;
        prepared: number;
      }
    >();
    const commits: string[] = [];

    const manager = new PaneManager({
      getContainer: () => container as unknown as HTMLElement,
      getSessions: () => sessions,
      createView: (target, _slotContainer, { active }) => {
        created.push(target.blockId);
        const view = {
          sessionId: target.sessionId,
          blockId: target.blockId,
          mounted: true,
          focused: false,
          active,
          disposed: false,
          paused: false,
          prepared: 0,
          setActive(next: boolean) {
            this.active = next;
          },
          prepareForShow() {
            this.prepared++;
          },
          async waitForFirstFrame() {
            return true;
          },
          setFontSize() {},
          setReflow() {},
          setFit() {},
          pauseFit() {
            if (this.paused) return false;
            this.paused = true;
            return true;
          },
          resumeFit() {
            if (!this.paused) return false;
            this.paused = false;
            return true;
          },
          poke() {},
          onVisibility() {},
          dispose() {
            this.disposed = true;
          },
        };
        views.set(target.blockId, view);
        return view;
      },
      onActiveChange: () => {},
      onSwipeCommit: (t) => commits.push(t.blockId),
      prefersReducedMotion: () => true,
      warmDelayMs: 10,
      warmStaggerMs: 5,
    });

    await manager.show(
      { sessionId: "s1", windowId: "w1", blockId: "b0" },
      { animate: false, direction: "none" },
    );
    expect(created).toEqual(["b0"]);
    expect(views.get("b0")?.active).toBe(true);

    // Wait for prewarm of b1, b2, b3
    await Bun.sleep(45);
    expect(manager.hasCached("s1", "b1")).toBe(true);
    expect(manager.hasCached("s1", "b2")).toBe(true);
    expect(views.get("b1")?.active).toBe(false);

    // Switching to cached b1 reuses existing view without recreating
    const createdBeforeSwitch = created.length;
    await manager.show(
      { sessionId: "s1", windowId: "w1", blockId: "b1" },
      { animate: true, direction: "forward" },
    );
    expect(created.length).toBe(createdBeforeSwitch);
    expect(views.get("b0")?.active).toBe(false);
    expect(views.get("b1")?.active).toBe(true);

    // pauseFit / resumeFit apply across all cached views
    expect(manager.pauseFit()).toBe(true);
    expect(views.get("b0")?.paused).toBe(true);
    expect(views.get("b1")?.paused).toBe(true);
    expect(manager.resumeFit()).toBe(true);
    expect(views.get("b0")?.paused).toBe(false);

    // Swipe left commits to b2; swipe below threshold cancels back to b2
    expect(manager.beginSwipe()).toBe(true);
    manager.updateSwipe(-180);
    manager.endSwipe(-180, -0.5);
    expect(commits).toEqual(["b2"]);
    expect(manager.activeView?.blockId).toBe("b2");

    expect(manager.beginSwipe()).toBe(true);
    manager.updateSwipe(-10);
    manager.endSwipe(-10, 0);
    expect(manager.activeView?.blockId).toBe("b2");

    // prune disposes closed block
    manager.prune(new Set(["b0", "b1", "b2"]));
    expect(views.get("b3")?.disposed).toBe(true);
    expect(manager.hasCached("s1", "b3")).toBe(false);

    manager.disposeAll();
    expect(manager.cachedCount).toBe(0);
  });

  test("swipes from leftmost pane to list when enabled and preserves rubber-band when disabled", async () => {
    const container = installStubDom();
    const sessions = makeSessions();
    let canList = true;
    let starts = 0;
    const progressEvents: Array<number | null> = [];
    const ends: Array<{ commit: boolean; progress: number }> = [];
    const commits: string[] = [];

    const makeView = (target: {
      sessionId: string;
      blockId: string;
    }): PaneView => ({
      sessionId: target.sessionId,
      blockId: target.blockId,
      mounted: true,
      focused: false,
      setActive() {},
      prepareForShow() {},
      async waitForFirstFrame() {
        return true;
      },
      setFontSize() {},
      setReflow() {},
      setFit() {},
      pauseFit() {
        return false;
      },
      resumeFit() {
        return false;
      },
      poke() {},
      onVisibility() {},
      dispose() {},
    });

    const manager = new PaneManager({
      getContainer: () => container as unknown as HTMLElement,
      getSessions: () => sessions,
      createView: (target) => makeView(target),
      onActiveChange: () => {},
      onSwipeCommit: (t) => commits.push(t.blockId),
      canSwipeToList: () => canList,
      onListSwipeStart: () => starts++,
      onListSwipeProgress: (p) => progressEvents.push(p),
      onListSwipeEnd: (commit, progress) => ends.push({ commit, progress }),
      prefersReducedMotion: () => true,
      warmDelayMs: 1000,
    });

    // Single-pane tab (s1/w2/b4): left swipe is ignored, right swipe opens list
    await manager.show(
      { sessionId: "s1", windowId: "w2", blockId: "b4" },
      { animate: false, direction: "none" },
    );
    expect(manager.beginSwipe(-12)).toBe(false);
    expect(manager.beginSwipe(12)).toBe(true);
    manager.updateSwipe(160);
    expect(starts).toBe(1);
    expect(progressEvents).toEqual([0.5]);
    manager.endSwipe(160, 0);
    expect(ends).toEqual([{ commit: true, progress: 0.5 }]);

    // Multi-pane leftmost pane (s1/w1/b0): dragging right then back left cancels list and swipes to b1
    await manager.show(
      { sessionId: "s1", windowId: "w1", blockId: "b0" },
      { animate: false, direction: "none" },
    );
    expect(manager.beginSwipe(10)).toBe(true);
    manager.updateSwipe(64);
    expect(starts).toBe(2);
    expect(progressEvents.at(-1)).toBe(0.2);
    manager.updateSwipe(-160);
    expect(progressEvents.at(-1)).toBeNull();
    manager.endSwipe(-160, -0.5);
    expect(commits).toEqual(["b1"]);
    expect(ends).toHaveLength(1);

    // Middle pane (b1) never triggers list swipe
    expect(manager.beginSwipe(10)).toBe(true);
    manager.updateSwipe(120);
    manager.endSwipe(120, 0.5);
    expect(starts).toBe(2);
    expect(commits).toEqual(["b1", "b0"]);

    // When canSwipeToList is false (e.g. desktop), leftmost pane falls back to rubber-band
    canList = false;
    await manager.show(
      { sessionId: "s1", windowId: "w1", blockId: "b0" },
      { animate: false, direction: "none" },
    );
    expect(manager.beginSwipe(10)).toBe(true);
    manager.updateSwipe(120);
    manager.endSwipe(120, 0);
    expect(starts).toBe(2);
    expect(ends).toHaveLength(1);

    manager.disposeAll();
  });

  test("onVisibility(true) cancels pending warm sibling timers", async () => {
    const container = installStubDom();
    const sessions = makeSessions();
    const created: string[] = [];
    const visibilityCalls: boolean[] = [];

    const manager = new PaneManager({
      getContainer: () => container as unknown as HTMLElement,
      getSessions: () => sessions,
      createView: (target) => {
        created.push(target.blockId);
        return {
          sessionId: target.sessionId,
          blockId: target.blockId,
          mounted: true,
          focused: false,
          setActive() {},
          prepareForShow() {},
          async waitForFirstFrame() {
            return true;
          },
          setFontSize() {},
          setReflow() {},
          setFit() {},
          pauseFit() {
            return false;
          },
          resumeFit() {
            return false;
          },
          poke() {},
          onVisibility(hidden) {
            visibilityCalls.push(hidden);
          },
          dispose() {},
        };
      },
      onActiveChange: () => {},
      prefersReducedMotion: () => true,
      warmDelayMs: 15,
      warmStaggerMs: 5,
    });

    await manager.show(
      { sessionId: "s1", windowId: "w1", blockId: "b0" },
      { animate: false, direction: "none" },
    );
    expect(created).toEqual(["b0"]);
    manager.onVisibility(true);
    await Bun.sleep(40);
    expect(created).toEqual(["b0"]);
    expect(visibilityCalls).toEqual([true]);

    manager.onVisibility(false);
    await Bun.sleep(40);
    expect(created).toContain("b1");
    expect(visibilityCalls).toEqual([true, false]);

    manager.disposeAll();
  });
});
