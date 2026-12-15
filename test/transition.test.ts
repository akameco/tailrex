import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { RexControl } from "../web/src/rex";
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
    } as unknown as WebAssembly.Instance & WebAssembly.WebAssemblyInstantiatedSource);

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
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 320, bottom: 240, width: 320, height: 240 }),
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
    let holdConnect = resolveDataConnect !== undefined;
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
});
