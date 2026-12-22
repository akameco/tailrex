import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_THEME,
  contrastRatio,
  deriveSyntaxPalette,
  formatHexColor,
  isSameTheme,
  normalizeTheme,
  parseHexColor,
  parsePaletteEntry,
  type TerminalTheme,
} from "../web/src/core/theme";
import {
  parseRexPreferencesXml,
  resolveMacRexTheme,
  rgbFloatToHex,
  themeFromBuiltinEntry,
  themeFromCustomEntry,
} from "../server/theme";
import { ReflowView } from "../web/src/reflow-view";
import type { RexControl } from "../web/src/rex";
import { TerminalView } from "../web/src/terminal-view";
import { TermStream } from "../web/src/termstream";
import {
  CellWord,
  VtTerminal,
  cellBase,
  colorOf,
  loadVtModule,
} from "../web/src/vt";

const wasmPath = join(import.meta.dir, "../vt/zig-out/bin/rexvt.wasm");
const hasWasm = existsSync(wasmPath);

async function loadTestModule() {
  return loadVtModule(
    async () => (await Bun.file(wasmPath).arrayBuffer()) as ArrayBuffer,
  );
}

describe("core/theme", () => {
  test("parses and formats hex colors", () => {
    expect(parseHexColor("#1A1b26")).toBe(0x1a1b26);
    expect(parseHexColor("  c0caf5 ")).toBe(0xc0caf5);
    expect(parseHexColor("#fff")).toBeNull();
    expect(parseHexColor("gggggg")).toBeNull();
    expect(formatHexColor(0x010a10)).toBe("#010a10");
  });

  test("parses palette entries within 0..255", () => {
    expect(parsePaletteEntry("0=#15161E")).toEqual({ index: 0, rgb: 0x15161e });
    expect(parsePaletteEntry("255 = ff00aa")).toEqual({
      index: 255,
      rgb: 0xff00aa,
    });
    expect(parsePaletteEntry("256=#ffffff")).toBeNull();
    expect(parsePaletteEntry("-1=#ffffff")).toBeNull();
    expect(parsePaletteEntry("bad")).toBeNull();
  });

  test("normalizeTheme strips extra fields, normalizes hex, and drops empty themes", () => {
    const normalized = normalizeTheme({
      type: "theme",
      foreground: " C0CAF5 ",
      background: "#1A1B26",
      cursor: "invalid",
      palette: ["15=#FFFFFF", "1=F7768E", "bad"],
      scheme: "dark",
      extra: 123,
    });
    expect(normalized).toEqual({
      foreground: "#c0caf5",
      background: "#1a1b26",
      palette: ["1=#f7768e", "15=#ffffff"],
      scheme: "dark",
    });
    expect(normalizeTheme({ type: "theme", scheme: "dark" })).toBeNull();
    expect(normalizeTheme(null)).toBeNull();
  });

  test("isSameTheme compares colors, palette, and scheme", () => {
    expect(
      isSameTheme(DEFAULT_THEME, {
        ...DEFAULT_THEME,
        palette: [...DEFAULT_THEME.palette!],
      }),
    ).toBe(true);
    expect(
      isSameTheme(DEFAULT_THEME, { ...DEFAULT_THEME, background: "#000000" }),
    ).toBe(false);
    expect(isSameTheme(DEFAULT_THEME, null)).toBe(false);
    expect(isSameTheme(null, null)).toBe(true);
  });

  test("deriveSyntaxPalette ensures contrast on dark and light themes", () => {
    const darkPalette = deriveSyntaxPalette({
      foreground: "#c0caf5",
      background: "#1a1b26",
      palette: [
        "0=#15161e",
        "1=#f7768e",
        "2=#9ece6a",
        "3=#e0af68",
        "4=#7aa2f7",
        "5=#bb9af7",
        "6=#7dcfff",
        "7=#a9b1d6",
        "8=#414868",
        "14=#7dcfff",
      ],
      scheme: "dark",
    });
    const darkBg = parseHexColor(darkPalette.background)!;
    expect(darkPalette.background).toBe("#1a1b26");
    expect(darkPalette.foreground).toBe("#c0caf5");
    expect(
      contrastRatio(parseHexColor(darkPalette.comment)!, darkBg),
    ).toBeGreaterThanOrEqual(3.5);
    expect(
      contrastRatio(parseHexColor(darkPalette.accent)!, darkBg),
    ).toBeGreaterThanOrEqual(3.5);
    for (const key of [
      "keyword",
      "string",
      "number",
      "type",
      "function",
      "property",
      "tag",
      "operator",
      "meta",
      "added",
      "removed",
    ] as const) {
      expect(
        contrastRatio(parseHexColor(darkPalette[key])!, darkBg),
      ).toBeGreaterThanOrEqual(4.0);
    }

    const lightPalette = deriveSyntaxPalette({
      foreground: "#333940",
      background: "#fafafa",
      palette: [
        "0=#333940",
        "1=#c94f46",
        "2=#4a9256",
        "3=#b28422",
        "4=#3d7cc9",
        "5=#8a5fb0",
        "6=#2e8fa0",
        "7=#d7dade",
        "8=#757d86",
        "14=#2e8fa0",
      ],
      scheme: "light",
    });
    const lightBg = parseHexColor(lightPalette.background)!;
    expect(lightPalette.background).toBe("#fafafa");
    expect(lightPalette.foreground).toBe("#333940");
    expect(
      contrastRatio(parseHexColor(lightPalette.comment)!, lightBg),
    ).toBeGreaterThanOrEqual(3.5);
    expect(
      contrastRatio(parseHexColor(lightPalette.accent)!, lightBg),
    ).toBeGreaterThanOrEqual(3.5);
    for (const key of [
      "keyword",
      "string",
      "number",
      "type",
      "function",
      "property",
      "tag",
      "operator",
      "meta",
      "added",
      "removed",
    ] as const) {
      expect(
        contrastRatio(parseHexColor(lightPalette[key])!, lightBg),
      ).toBeGreaterThanOrEqual(4.0);
    }
  });

  test("deriveSyntaxPalette falls back for missing palette and differentiates property from type", () => {
    const partial = deriveSyntaxPalette({
      background: "#101010",
      foreground: "#eeeeee",
    });
    for (const value of Object.values(partial)) {
      expect(parseHexColor(value)).not.toBeNull();
    }

    const distinctBrightCyan = deriveSyntaxPalette({
      background: "#1a1b26",
      foreground: "#c0caf5",
      palette: ["6=#2ac3de", "14=#7dcfff"],
    });
    expect(distinctBrightCyan.property).toBe("#7dcfff");
    expect(distinctBrightCyan.property).not.toBe(distinctBrightCyan.type);

    const sameBrightCyan = deriveSyntaxPalette({
      background: "#1a1b26",
      foreground: "#c0caf5",
      palette: ["6=#7dcfff", "14=#7dcfff"],
    });
    expect(sameBrightCyan.property).not.toBe(sameBrightCyan.type);
  });
});

describe("server/theme", () => {
  test("converts sRGB float colors to hex", () => {
    expect(
      rgbFloatToHex({
        red: 0.10196078431372549,
        green: 0.10588235294117647,
        blue: 0.14901960784313725,
      }),
    ).toBe("#1a1b26");
    expect(rgbFloatToHex({ red: 1, green: 0, blue: 0.5 })).toBe("#ff0080");
    expect(rgbFloatToHex({ red: 1, green: 0 })).toBeNull();
  });

  test("parses Rex plist XML and resolves dark/light/system themes", () => {
    const customThemes = [
      {
        id: "custom-dark",
        appearance: "dark",
        palette: {
          foreground: {
            red: 0.7529411764705882,
            green: 0.792156862745098,
            blue: 0.9607843137254902,
          },
          background: {
            red: 0.10196078431372549,
            green: 0.10588235294117647,
            blue: 0.14901960784313725,
          },
          cursor: {
            red: 0.7529411764705882,
            green: 0.792156862745098,
            blue: 0.9607843137254902,
          },
          ansi: [
            {
              red: 0.08235294117647059,
              green: 0.08627450980392157,
              blue: 0.11764705882352941,
            },
            {
              red: 0.9686274509803922,
              green: 0.4627450980392157,
              blue: 0.5568627450980392,
            },
          ],
          paletteOverrides: {
            "16": { red: 1, green: 0.5, blue: 0 },
          },
        },
      },
    ];
    const builtinThemes = [
      {
        id: "silver-point-light",
        appearance: "light",
        source: {
          foreground: "#1a1a1a",
          background: "#f4f4f4",
          cursor: "#1a1a1a",
          ansi: ["#1a1a1a", "#5c5c5c"],
        },
      },
    ];

    const customTheme = themeFromCustomEntry(customThemes[0]);
    expect(customTheme).toEqual({
      foreground: "#c0caf5",
      background: "#1a1b26",
      cursor: "#c0caf5",
      palette: ["0=#15161e", "1=#f7768e", "16=#ff8000"],
      scheme: "dark",
    });

    const builtinTheme = themeFromBuiltinEntry(builtinThemes[0]);
    expect(builtinTheme).toEqual({
      foreground: "#1a1a1a",
      background: "#f4f4f4",
      cursor: "#1a1a1a",
      palette: ["0=#1a1a1a", "1=#5c5c5c"],
      scheme: "light",
    });

    const b64 = Buffer.from(JSON.stringify(customThemes), "utf8").toString(
      "base64",
    );
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Workspace.appearance</key>
  <string>system</string>
  <key>Workspace.customThemes</key>
  <data>
  ${b64}
  </data>
  <key>Workspace.darkThemeID</key>
  <string>custom-dark</string>
  <key>Workspace.lightThemeID</key>
  <string>silver-point-light</string>
</dict>
</plist>`;

    const prefs = parseRexPreferencesXml(xml);
    expect(prefs.appearance).toBe("system");
    expect(prefs.darkThemeID).toBe("custom-dark");
    expect(prefs.lightThemeID).toBe("silver-point-light");
    expect(prefs.customThemes?.length).toBe(1);

    expect(resolveMacRexTheme(prefs, true, builtinThemes)).toEqual(customTheme);
    expect(resolveMacRexTheme(prefs, false, builtinThemes)).toEqual(
      builtinTheme,
    );
    expect(
      resolveMacRexTheme(
        { ...prefs, appearance: "light" },
        true,
        builtinThemes,
      ),
    ).toEqual(builtinTheme);
    expect(
      resolveMacRexTheme(
        { ...prefs, appearance: "dark" },
        false,
        builtinThemes,
      ),
    ).toEqual(customTheme);
    expect(
      resolveMacRexTheme(
        { appearance: "dark", darkThemeID: "missing" },
        true,
        builtinThemes,
      ),
    ).toBeNull();
  });
});

describe("VtTerminal & ReflowView theme", () => {
  test.skipIf(!hasWasm)(
    "applies theme colors and preserves them in ReflowView",
    async () => {
      const mod = await loadTestModule();
      const vt = await VtTerminal.create(mod);
      vt.initBlank(40, 4);
      expect(vt.hasDefaultColors()).toBe(false);

      vt.setTheme({
        foreground: "#c0caf5",
        background: "#1a1b26",
        cursor: "#7aa2f7",
        palette: ["1=#f7768e"],
      });
      expect(vt.hasDefaultColors()).toBe(true);

      vt.write(new TextEncoder().encode("\x1b[31mRED\x1b[0m"));
      const frame = vt.render()!;
      expect(frame.bg).toBe(0x1a1b26);
      expect(frame.fg).toBe(0xc0caf5);
      expect(frame.cursor.color).toBe(0x7aa2f7);
      expect(
        colorOf(frame.words[cellBase(frame, 0, 0) + CellWord.foreground]!),
      ).toBe(0xf7768e);

      const reflow = new ReflowView(mod);
      const reflowFrame = (await reflow.build(vt, { cols: 20, rows: 4 }))!;
      expect(reflowFrame.bg).toBe(0x1a1b26);
      expect(reflowFrame.fg).toBe(0xc0caf5);
      expect(
        colorOf(
          reflowFrame.words[cellBase(reflowFrame, 0, 0) + CellWord.foreground]!,
        ),
      ).toBe(0xf7768e);

      vt.setTheme({});
      expect(vt.hasDefaultColors()).toBe(false);
      reflow.dispose();
      vt.dispose();
    },
  );
});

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

function welcomeWithNonce(nonceValue: bigint): Uint8Array {
  const frame = new Uint8Array(32);
  frame[0] = 0x81;
  new DataView(frame.buffer).setBigUint64(24, nonceValue, true);
  return frame;
}

function apcMessage(nonce: bigint, payload: unknown): Uint8Array {
  return new TextEncoder().encode(
    `\x1b_rex1;${nonce};${JSON.stringify(payload)}\x1b\\`,
  );
}

describe("TermStream theme APC", () => {
  test("processes initial theme APC before onReady and applies live theme APCs", () => {
    const socket = new FakeSocket();
    const applied: TerminalTheme[] = [];
    const order: string[] = [];
    const vt = {
      restore: () => 4,
      write: () => {},
      resize: () => {},
      takeClipboard: () => null,
      setTheme: (theme: TerminalTheme) => {
        applied.push(theme);
        order.push("setTheme");
      },
    } as unknown as VtTerminal;

    const stream = new TermStream(
      "ws://local/api/data",
      vt,
      {
        onReady: () => order.push("onReady"),
        onChange: () => order.push("onChange"),
        onMessage: () => {},
        onEnd: () => {},
      },
      () => socket as unknown as WebSocket,
    );

    stream.open("AAAAAAAAAAAAAAAAAAAAAA");
    socket.emitOpen();
    socket.emitBinary(welcomeWithNonce(7n));
    const snapshot = new Uint8Array([1, 2, 3, 4]);
    const initApc = apcMessage(7n, {
      type: "theme",
      background: "#1A1B26",
      foreground: "#C0CAF5",
      scheme: "dark",
    });
    const combined = new Uint8Array(snapshot.length + initApc.length);
    combined.set(snapshot, 0);
    combined.set(initApc, snapshot.length);
    socket.emitBinary(combined);

    expect(order).toEqual(["setTheme", "onReady"]);
    expect(applied).toEqual([
      { background: "#1a1b26", foreground: "#c0caf5", scheme: "dark" },
    ]);

    socket.emitBinary(
      apcMessage(7n, {
        type: "theme",
        background: "#f4f4f4",
        foreground: "#1a1a1a",
        scheme: "light",
      }),
    );
    expect(order).toEqual(["setTheme", "onReady", "setTheme", "onChange"]);
    expect(applied.at(-1)).toEqual({
      background: "#f4f4f4",
      foreground: "#1a1a1a",
      scheme: "light",
    });
    stream.close();
  });
});

describe("TerminalView theme sync", () => {
  const restoreFns: Array<() => void> = [];

  afterEach(() => {
    while (restoreFns.length) restoreFns.pop()!();
  });

  function installTerminalViewEnvironment(hasDefaultColors: boolean) {
    const prevDoc = globalThis.document;
    const prevWin = (globalThis as { window?: unknown }).window;
    const prevRO = globalThis.ResizeObserver;
    const prevRAF = globalThis.requestAnimationFrame;
    const prevCAF = globalThis.cancelAnimationFrame;
    const prevDPR = (globalThis as { devicePixelRatio?: number })
      .devicePixelRatio;
    const prevWS = globalThis.WebSocket;

    const fakeCtx = {
      font: "",
      textBaseline: "alphabetic",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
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
      translate: () => {},
      scale: () => {},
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
      getContext: () => fakeCtx,
    });

    const sockets: FakeSocket[] = [];
    class MockWebSocket extends FakeSocket {
      constructor(_url: string, _protocol?: string | string[]) {
        super();
        sockets.push(this);
        queueMicrotask(() => {
          this.emitOpen();
          this.emitBinary(welcomeWithNonce(9n));
          this.emitBinary(new Uint8Array([1, 2, 3, 4]));
        });
      }
    }

    Object.assign(globalThis, {
      document: { hidden: false, createElement: (tag: string) => makeEl(tag) },
      window: { devicePixelRatio: 1 },
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      requestAnimationFrame: (cb: FrameRequestCallback) =>
        setTimeout(() => cb(0), 0) as unknown as number,
      cancelAnimationFrame: (id: number) => clearTimeout(id),
      devicePixelRatio: 1,
      WebSocket: MockWebSocket,
    });

    const setThemes: TerminalTheme[] = [];
    const vtSpy = spyOn(VtTerminal, "create").mockImplementation(async () => {
      let restored = false;
      return {
        get restored() {
          return restored;
        },
        restore: () => {
          restored = true;
          return 4;
        },
        write: () => {},
        resize: () => {},
        takeClipboard: () => null,
        hasDefaultColors: () => hasDefaultColors,
        setTheme: (theme: TerminalTheme) => setThemes.push(theme),
        render: () => ({
          cols: 10,
          rows: 4,
          words: new Uint32Array(16 + 10 * 4 * 4),
          cursor: {
            visible: false,
            blinking: false,
            x: 0,
            y: 0,
            style: 0,
            color: null,
          },
          bg: 0x1a1b26,
          fg: 0xc0caf5,
          atBottom: true,
        }),
        dispose: () => {},
      } as unknown as VtTerminal;
    });

    restoreFns.push(() => {
      vtSpy.mockRestore();
      Object.assign(globalThis, {
        document: prevDoc,
        window: prevWin,
        ResizeObserver: prevRO,
        requestAnimationFrame: prevRAF,
        cancelAnimationFrame: prevCAF,
        devicePixelRatio: prevDPR,
        WebSocket: prevWS,
      });
    });

    return {
      container: makeEl("div") as unknown as HTMLElement,
      sockets,
      setThemes,
    };
  }

  test("applies fallback theme and calls set_theme when block has no default colors", async () => {
    const { container, sockets, setThemes } =
      installTerminalViewEnvironment(false);
    const calls: Array<{ method: string; params: unknown }> = [];
    const rex = {
      clientId: "client:web",
      call: async (method: string, params: unknown) => {
        calls.push({ method, params });
        if (method === "data.connect")
          return { ticket: "AAAAAAAAAAAAAAAAAAAAAA" };
        return {};
      },
    } as unknown as RexControl;

    let currentTheme: TerminalTheme = DEFAULT_THEME;
    const loadedTheme: TerminalTheme = {
      foreground: "#c0caf5",
      background: "#1a1b26",
      scheme: "dark",
    };
    const learned: TerminalTheme[] = [];

    const view = new TerminalView({
      rex,
      sessionId: "s1",
      blockId: "b1",
      container,
      module: {} as WebAssembly.Module,
      dataUrl: "ws://local/api/data",
      fontSize: 12,
      fit: false,
      getTheme: () => currentTheme,
      whenThemeReady: async () => {
        currentTheme = loadedTheme;
      },
      onServerTheme: (t) => learned.push(t),
      onStatus: () => {},
      onExit: () => {},
    });

    await Bun.sleep(30);
    expect(setThemes).toEqual([DEFAULT_THEME, loadedTheme]);
    const themeCalls = calls.filter(
      (c) =>
        c.method === "block.method" &&
        (c.params as { method?: string }).method === "set_theme",
    );
    expect(themeCalls.length).toBe(1);
    expect((themeCalls[0]!.params as { args: unknown }).args).toEqual(
      loadedTheme,
    );

    // Echoed theme APC should not trigger onServerTheme
    sockets[0]!.emitBinary(apcMessage(9n, { type: "theme", ...loadedTheme }));
    expect(learned).toEqual([]);

    // External theme APC should notify onServerTheme
    const externalTheme: TerminalTheme = {
      foreground: "#111111",
      background: "#eeeeee",
      scheme: "light",
    };
    sockets[0]!.emitBinary(apcMessage(9n, { type: "theme", ...externalTheme }));
    expect(learned).toEqual([externalTheme]);

    view.dispose();
  });

  test("does not call set_theme when block already has default colors", async () => {
    const { container, setThemes } = installTerminalViewEnvironment(true);
    const calls: Array<{ method: string; params: unknown }> = [];
    const rex = {
      clientId: "client:web",
      call: async (method: string, params: unknown) => {
        calls.push({ method, params });
        if (method === "data.connect")
          return { ticket: "AAAAAAAAAAAAAAAAAAAAAA" };
        return {};
      },
    } as unknown as RexControl;

    const view = new TerminalView({
      rex,
      sessionId: "s1",
      blockId: "b1",
      container,
      module: {} as WebAssembly.Module,
      dataUrl: "ws://local/api/data",
      fontSize: 12,
      fit: false,
      getTheme: () => DEFAULT_THEME,
      whenThemeReady: async () => {},
      onStatus: () => {},
      onExit: () => {},
    });

    await Bun.sleep(30);
    expect(setThemes).toEqual([]);
    const themeCalls = calls.filter(
      (c) =>
        c.method === "block.method" &&
        (c.params as { method?: string }).method === "set_theme",
    );
    expect(themeCalls.length).toBe(0);

    view.dispose();
  });
});
