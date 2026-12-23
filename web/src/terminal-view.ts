import { BlockFit, boxIsUsable, type Grid } from "./block-fit";
import { CanvasZoom } from "./canvas-zoom";
import { resolveCompositionAnchor } from "./core/composition";
import { computeDockTailRows } from "./core/dock";
import type { BlockInfo } from "./core/model";
import type { TerminalModes } from "./core/mouse-report";
import {
  EMPTY_BLOCK_CATALOG,
  blockDisplayTitle,
  blockFlavorOf,
  blockHasMethod,
  blockPluginName,
  blockSupportsTerminalUi,
  shouldReflowBlock,
  type BlockCatalog,
} from "./core/rex-capabilities";
import { isSameTheme, normalizeTheme, type TerminalTheme } from "./core/theme";
import { detectTool } from "./core/tool-icon";
import type { Point } from "./core/zoom";
import { h } from "./dom";
import { t } from "./i18n";
import { ReflowView } from "./reflow-view";
import {
  RexRequestError,
  type DataTicket,
  type RexControl,
  type RexMessage,
} from "./rex";
import { Renderer } from "./renderer";
import { TermStream } from "./termstream";
import { toolIcon } from "./ui/tool-icons";
import {
  DecMode,
  VtTerminal,
  selectionText,
  type Frame,
  type Selection,
} from "./vt";

export type TerminalViewOptions = {
  rex: RexControl;
  sessionId: string;
  blockId: string;
  container: HTMLElement;
  module: WebAssembly.Module;
  dataUrl: string;
  fontSize: number;
  fontFamily?: string;
  fit: boolean;
  active?: boolean;
  onStatus(status: string): void;
  onExit(code: number): void;
  onAtBottom?(atBottom: boolean): void;
  onClipboard?(text: string): void;
  onFirstFrame?(): void;
  onBackgroundColor?(cssColor: string): void;
  getTheme?(): TerminalTheme;
  whenThemeReady?(): Promise<void>;
  onServerTheme?(theme: TerminalTheme): void;
  getBottomClearance?(): number;
  getBlockInfo?(): BlockInfo | undefined;
  getCatalog?(): BlockCatalog;
  getHostLabel?(block: BlockInfo): string | null;
  canRestartPlugin?(pluginName: string): boolean;
  onRestartPlugin?(pluginName: string): void;
};

const RETRY_AFTER_STREAM_END_MS = 800;
const RETRY_AFTER_ERROR_MS = 2000;
const REPAN_AFTER_RESIZE_MS = 50;
const CONNECTING_STATUS_DELAY_MS = 200;
const NO_MODES: TerminalModes = {
  mouse: false,
  drags: false,
  sgr: false,
  alternateScreen: false,
};

const rgbCss = (rgb: number) =>
  `rgb(${(rgb >> 16) & 0xff} ${(rgb >> 8) & 0xff} ${rgb & 0xff})`;

function sameSelection(a: Selection | null, b: Selection | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.startCol === b.startCol &&
    a.startRow === b.startRow &&
    a.endCol === b.endCol &&
    a.endRow === b.endRow
  );
}

export class TerminalView {
  readonly sessionId: string;
  readonly blockId: string;
  readonly #rex: RexControl;
  readonly #box: HTMLElement;
  readonly #canvas = Object.assign(document.createElement("canvas"), {
    className: "term-canvas",
  });
  readonly #renderer: Renderer;
  readonly #zoom: CanvasZoom;
  readonly #fit: BlockFit;
  readonly #resizeObserver: ResizeObserver;
  #vt: VtTerminal | null = null;
  #stream: TermStream | null = null;
  #reflow: ReflowView | null = null;
  #lastFrame: Frame | null = null;
  #frameRequest = 0;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #repanTimer: ReturnType<typeof setTimeout> | undefined;
  #connectingStatusTimer: ReturnType<typeof setTimeout> | undefined;
  #lastAtBottom: boolean | null = null;
  #active: boolean;
  #dirty = false;
  #status = "ready";
  #firstFrame = Promise.withResolvers<boolean>();
  #firstFrameSettled = false;
  #boxWidth = 0;
  #lastBg: number | null = null;
  #mounted = false;
  #opening = false;
  #disposed = false;
  #hasServerTheme = false;
  #receivedExternalTheme = false;
  #appliedFallback = false;
  #lastSentTheme: TerminalTheme | null = null;
  #reflowSetting = false;
  #fallbackMode: "none" | "non-tui" | "availability" = "none";
  #fallbackSignature = "";

  constructor(private readonly options: TerminalViewOptions) {
    this.#rex = options.rex;
    this.sessionId = options.sessionId;
    this.blockId = options.blockId;
    this.#box = options.container;
    this.#boxWidth = this.#box.clientWidth;
    this.#active = options.active ?? true;
    this.#renderer = new Renderer(
      this.#canvas,
      options.fontSize,
      options.fontFamily,
    );
    this.#zoom = new CanvasZoom(this.#canvas, this.#box, (level) =>
      this.#onZoomLevel(level),
    );
    this.#fit = new BlockFit(
      this,
      options.fit,
      () => this.#measureFit(),
      () => this.#hasBlockMethod("resize"),
    );
    this.#fit.background = !this.#active;
    this.#resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) this.#boxWidth = entry.contentRect.width;
      else this.#boxWidth = this.#box.clientWidth;
      this.#onBoxResize();
    });
    this.#resizeObserver.observe(this.#box);
    void this.open();
  }

  get active() {
    return this.#active;
  }

  get status() {
    return this.#status;
  }

  get mounted() {
    return this.#mounted;
  }

  get rex() {
    return this.#rex;
  }

  #emitStatus(status: string) {
    this.#status = status;
    if (this.#active) this.options.onStatus(status);
  }

  #resolveFirstFrame(ready: boolean) {
    if (this.#firstFrameSettled) return;
    this.#firstFrameSettled = true;
    this.#firstFrame.resolve(ready);
  }

  #onBoxResize() {
    this.#renderer.invalidate();
    this.#fit.schedule();
    if (!this.#active && this.#mounted) {
      this.#dirty = true;
      return;
    }
    this.#schedule();
    clearTimeout(this.#repanTimer);
    this.#repanTimer = setTimeout(() => {
      this.#repanTimer = undefined;
      this.#zoom.keepInside();
    }, REPAN_AFTER_RESIZE_MS);
  }

  #onZoomLevel(level: number) {
    this.#renderer.zoom = level;
    this.#renderer.invalidate();
    this.#reflow?.rebuildNow();
    this.#draw();
  }

  #bottomClearance() {
    return Math.max(0, this.options.getBottomClearance?.() ?? 0);
  }

  #tailRows() {
    return computeDockTailRows({
      boxHeight: this.#box.clientHeight,
      clearancePx: this.#bottomClearance(),
      cellHeight: this.#renderer.effectiveCellH,
    });
  }

  #measureFit() {
    if (!boxIsUsable(this.#box)) return null;
    const usableHeight = Math.max(
      0,
      this.#box.clientHeight - this.#bottomClearance(),
    );
    return {
      grid: this.#renderer.gridFor(this.#box.clientWidth, usableHeight),
      cellPx: {
        width: Math.round(this.#renderer.cellW * devicePixelRatio),
        height: Math.round(this.#renderer.cellH * devicePixelRatio),
      },
    };
  }

  get fit() {
    return this.#fit.enabled;
  }

  get size(): Grid | null {
    return this.#fit.reportedSize;
  }

  get cellHeight() {
    return this.#renderer.effectiveCellH;
  }

  get zoomLevel() {
    return this.#zoom.level;
  }

  get frame(): Frame | null {
    return this.#lastFrame;
  }

  get selection(): Selection | null {
    return this.#renderer.selection;
  }

  get atBottom() {
    return this.#reflow
      ? this.#reflow.linesFromBottom === 0
      : (this.#lastFrame?.atBottom ?? true);
  }

  get reflowing() {
    return this.#reflow !== null;
  }

  get fitIsPaused() {
    return this.#fit.paused;
  }

  set focused(focused: boolean) {
    if (this.#renderer.focused === focused) return;
    this.#renderer.focused = focused;
    if (this.#lastFrame?.cursor.visible) {
      this.#renderer.invalidateRow(this.#lastFrame.cursor.y);
      this.#schedule();
    } else {
      this.#redrawAll();
    }
  }

  cellAt(clientX: number, clientY: number) {
    const rect = this.#canvas.getBoundingClientRect();
    const cell = this.#renderer.cellAt(clientX - rect.left, clientY - rect.top);
    if (!this.#lastFrame) return cell;
    return {
      col: Math.min(cell.col, this.#lastFrame.cols - 1),
      row: Math.min(cell.row, this.#lastFrame.rows - 1),
    };
  }

  cellClientRect(col: number, row: number) {
    const rect = this.#canvas.getBoundingClientRect();
    const cell = this.#renderer.cellRect(col, row);
    return {
      left: rect.left + cell.x,
      top: rect.top + cell.y,
      width: cell.w,
      height: cell.h,
    };
  }

  setComposition(text: string | null): boolean {
    const normalized = text || null;
    this.#renderer.composition = normalized;
    if (normalized && !this.atBottom && !this.#reflow) {
      this.scrollToBottom();
      this.drawNow();
    } else {
      this.#schedule();
    }
    if (!normalized) return false;
    return (
      this.#lastFrame !== null &&
      resolveCompositionAnchor(this.#lastFrame, {
        allowHardwareCursor: !this.#renderer.hideCursor,
      }) !== null
    );
  }

  compositionClientRect() {
    const frame = this.#lastFrame;
    if (!frame) return null;
    const anchor = resolveCompositionAnchor(frame, {
      allowHardwareCursor: !this.#renderer.hideCursor,
    });
    if (!anchor) return null;
    return this.cellClientRect(anchor.col, anchor.row);
  }

  pinchStart(fingers: Point) {
    this.#zoom.pinchStart(fingers);
  }

  pinchMove(spreadRatio: number, fingers: Point) {
    this.#zoom.pinchMove(spreadRatio, fingers);
  }

  pinchEnd() {
    this.#zoom.pinchEnd();
  }

  panBy(delta: Point): number {
    return this.#zoom.panBy(delta);
  }

  resetZoom() {
    this.#zoom.reset();
  }

  setSelection(selection: Selection | null) {
    this.#renderer.selection = selection;
    this.#redrawAll();
  }

  setHoverLink(selection: Selection | null) {
    if (sameSelection(this.#renderer.hoverLink, selection)) return;
    this.#renderer.hoverLink = selection;
    this.#redrawAll();
  }

  selectedText(): string {
    const selection = this.#renderer.selection;
    return this.#lastFrame && selection
      ? selectionText(this.#lastFrame, selection)
      : "";
  }

  #redrawAll() {
    this.#renderer.invalidate();
    this.#schedule();
  }

  #currentBlock(): BlockInfo | undefined {
    return this.options.getBlockInfo?.();
  }

  #currentCatalog(): BlockCatalog {
    return this.options.getCatalog?.() ?? EMPTY_BLOCK_CATALOG;
  }

  #hasBlockMethod(method: string): boolean {
    const block = this.#currentBlock();
    if (!block) return true;
    return blockHasMethod(block, method, this.#currentCatalog());
  }

  #renderFallback(
    kind: "non-tui" | "availability",
    block: BlockInfo | undefined,
  ) {
    const catalog = this.#currentCatalog();
    const availability = block?.availability ?? null;
    const title =
      blockDisplayTitle(block, catalog) ??
      block?.label ??
      block?.flavor ??
      block?.creator_name ??
      t("ブロック", "Block");
    const flavorInfo = blockFlavorOf(block, catalog);
    const pluginName = blockPluginName(block, catalog);
    const hostLabel = block
      ? (this.options.getHostLabel?.(block) ?? null)
      : null;
    const canRestart = Boolean(
      pluginName && this.options.canRestartPlugin?.(pluginName),
    );
    const signature = JSON.stringify([
      kind,
      title,
      flavorInfo?.description ?? "",
      availability?.state ?? "",
      availability?.reason ?? "",
      availability?.message ?? "",
      availability?.retry_at ?? "",
      hostLabel ?? "",
      canRestart,
    ]);
    this.#fallbackMode = kind;
    this.#emitStatus("ready");
    if (this.#fallbackSignature !== signature) {
      this.#fallbackSignature = signature;
      const toolId = detectTool({
        creatorName: block?.creator_name,
        flavor: block?.flavor,
      });
      const detail =
        kind === "availability"
          ? (availability?.message ??
            availability?.reason ??
            t("現在利用できません", "Currently unavailable"))
          : (flavorInfo?.description ??
            t(
              "このブロックはターミナル画面を持たないため、ここには表示できません。",
              "This block does not expose a terminal view.",
            ));
      const metaParts: string[] = [];
      if (block?.flavor) metaParts.push(block.flavor);
      if (hostLabel) metaParts.push(`@${hostLabel}`);
      if (kind === "availability" && availability?.retry_at) {
        metaParts.push(
          t(
            `再試行予定: ${availability.retry_at}`,
            `Retry at: ${availability.retry_at}`,
          ),
        );
      }
      const badgeText =
        kind === "availability"
          ? availability?.state === "starting"
            ? t("起動中", "Starting")
            : t("利用不可", "Unavailable")
          : t("非ターミナルブロック", "Non-terminal block");
      const card = h(
        "div",
        { className: "block-fallback" },
        h(
          "div",
          { className: "block-fallback-card" },
          h("div", { className: "block-fallback-icon" }, toolIcon(toolId)),
          h("span", { className: "block-fallback-badge" }, badgeText),
          h("h2", { className: "block-fallback-title" }, title),
          h("p", { className: "block-fallback-detail" }, detail),
          metaParts.length > 0 &&
            h("p", { className: "block-fallback-meta" }, metaParts.join(" · ")),
          kind === "availability" &&
            canRestart &&
            pluginName &&
            h(
              "div",
              { className: "block-fallback-actions" },
              h(
                "button",
                {
                  type: "button",
                  className: "btn btn-primary",
                  onclick: () => this.options.onRestartPlugin?.(pluginName),
                },
                t("プラグインを再起動", "Restart plugin"),
              ),
            ),
        ),
      );
      this.#box.replaceChildren(card);
    }
    if (!this.#mounted) {
      this.#mounted = true;
      this.#resolveFirstFrame(true);
      this.options.onFirstFrame?.();
    }
  }

  #tryFallbackForBlock(): boolean {
    const block = this.#currentBlock();
    if (!block) return false;
    if (block.availability) {
      this.#closeStream();
      this.#renderFallback("availability", block);
      return true;
    }
    if (!blockSupportsTerminalUi(block, this.#currentCatalog())) {
      this.#closeStream();
      this.#renderFallback("non-tui", block);
      return true;
    }
    return false;
  }

  syncBlockState() {
    if (this.#disposed) return;
    this.#applyEffectiveReflow();
    const block = this.#currentBlock();
    if (!block) return;
    if (block.availability) {
      if (this.#fallbackMode !== "availability") this.#closeStream();
      this.#renderFallback("availability", block);
      return;
    }
    if (!blockSupportsTerminalUi(block, this.#currentCatalog())) {
      if (this.#fallbackMode !== "non-tui") this.#closeStream();
      this.#renderFallback("non-tui", block);
      return;
    }
    if (this.#fallbackMode !== "none") {
      this.#fallbackMode = "none";
      this.#fallbackSignature = "";
      this.#mounted = false;
      void this.open();
    }
  }

  async open() {
    if (this.#opening || this.#disposed) return;
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    if (this.#tryFallbackForBlock()) return;
    this.#fallbackMode = "none";
    this.#fallbackSignature = "";
    this.#opening = true;
    try {
      this.#closeStream();
      this.#connectingStatusTimer = setTimeout(() => {
        this.#connectingStatusTimer = undefined;
        if (!this.#disposed && !this.#vt?.restored)
          this.#emitStatus("connecting");
      }, CONNECTING_STATUS_DELAY_MS);
      const [, vt] = await Promise.all([
        this.#rex
          .call("session.attach", { session_id: this.sessionId })
          .catch((error) => {
            if (error?.code !== "conflict") throw error;
          }),
        VtTerminal.create(this.options.module),
      ]);
      if (this.#disposed) return vt.dispose();
      const { ticket } = await this.#rex.call<DataTicket>("data.connect", {
        session_id: this.sessionId,
        block_id: this.blockId,
        data_ref_id: "terminal",
        subprotocol: "rex.data.terminal.v1",
      });
      if (this.#disposed) return vt.dispose();
      this.#vt = vt;
      this.#stream = this.#connectStream(vt);
      this.#stream.open(ticket);
    } catch (error) {
      clearTimeout(this.#connectingStatusTimer);
      this.#connectingStatusTimer = undefined;
      if (!this.#disposed) {
        if (this.#tryFallbackForBlock()) return;
        const code = error instanceof RexRequestError ? error.code : undefined;
        if (code === "block_unavailable" || code === "not_found") {
          const block = this.#currentBlock();
          this.#renderFallback(
            code === "block_unavailable" ? "availability" : "non-tui",
            block,
          );
          return;
        }
        this.#emitStatus(`error: ${(error as Error | null)?.message ?? error}`);
        this.#retryTimer = setTimeout(
          () => void this.open(),
          RETRY_AFTER_ERROR_MS,
        );
      }
    } finally {
      this.#opening = false;
    }
  }

  #closeStream() {
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    clearTimeout(this.#connectingStatusTimer);
    this.#connectingStatusTimer = undefined;
    this.#stream?.close();
    this.#vt?.dispose();
    this.#vt = null;
    this.#stream = null;
    this.#lastBg = null;
    this.#hasServerTheme = false;
    this.#receivedExternalTheme = false;
    this.#appliedFallback = false;
    this.#lastSentTheme = null;
  }

  #connectStream(vt: VtTerminal): TermStream {
    const stream: TermStream = new TermStream(this.options.dataUrl, vt, {
      onReady: () => {
        clearTimeout(this.#connectingStatusTimer);
        this.#connectingStatusTimer = undefined;
        if (vt.hasDefaultColors?.()) this.#hasServerTheme = true;
        if (!this.#hasServerTheme) {
          const theme = this.options.getTheme?.();
          if (theme) {
            vt.setTheme?.(theme);
            this.#appliedFallback = true;
            void this.#syncThemeToServer(vt, theme);
          }
        }
        this.#emitStatus("ready");
        this.#fit.schedule(true);
        this.#schedule();
      },
      onChange: () => {
        if (!this.#active && this.#mounted) {
          this.#dirty = true;
          return;
        }
        this.#schedule();
      },
      onClipboard: (text) => {
        if (this.#active) this.options.onClipboard?.(text);
      },
      onMessage: (message) => this.#onRexMessage(message),
      onEnd: (reason, detail) => {
        if (this.#stream !== stream || this.#disposed) return;
        clearTimeout(this.#connectingStatusTimer);
        this.#connectingStatusTimer = undefined;
        if (reason === "block_closed") return this.#emitStatus("closed");
        this.#emitStatus(`reconnecting (${detail})`);
        this.#retryTimer = setTimeout(
          () => void this.open(),
          RETRY_AFTER_STREAM_END_MS,
        );
      },
    });
    return stream;
  }

  poke(controlResumed: boolean) {
    if (controlResumed) return this.#stream?.poke();
    this.#fit.forgetOwnership();
    void this.open();
  }

  restartStream() {
    this.#stream?.restart();
  }

  async #syncThemeToServer(vt: VtTerminal, appliedLocal: TerminalTheme) {
    await this.options.whenThemeReady?.();
    if (this.#disposed || this.#vt !== vt || this.#receivedExternalTheme)
      return;
    const theme = this.options.getTheme?.();
    if (!theme) return;
    if (!isSameTheme(appliedLocal, theme)) {
      vt.setTheme?.(theme);
      this.#renderer.invalidate();
      this.#reflow?.rebuildNow();
      this.#schedule();
    }
    if (!isSameTheme(this.#lastSentTheme, theme)) {
      this.#sendThemeToServer(theme);
    }
  }

  #sendThemeToServer(theme: TerminalTheme) {
    if (!this.#hasBlockMethod("set_theme")) return;
    const payload = normalizeTheme(theme);
    if (!payload) return;
    this.#lastSentTheme = payload;
    void this.#rex
      .call("block.method", {
        session_id: this.sessionId,
        block_id: this.blockId,
        method: "set_theme",
        args: payload,
      })
      .catch(() => {});
  }

  refreshTheme(theme: TerminalTheme) {
    if (
      this.#disposed ||
      !this.#appliedFallback ||
      this.#receivedExternalTheme ||
      !this.#vt?.restored
    )
      return;
    const normalized = normalizeTheme(theme);
    if (!normalized || isSameTheme(this.#lastSentTheme, normalized)) return;
    this.#vt.setTheme?.(normalized);
    this.#renderer.invalidate();
    this.#reflow?.rebuildNow();
    this.#schedule();
    this.#sendThemeToServer(normalized);
  }

  #onRexMessage(message: RexMessage) {
    if (message.type === "resize") {
      const { cols, rows } = message as { cols: number; rows: number };
      this.#fit.reportedSize = { cols, rows };
      if ("owner" in message)
        this.#fit.noteOwner(
          (message.owner as string | null) ?? null,
          this.#rex.clientId,
        );
      this.#renderer.invalidate();
    } else if (message.type === "theme") {
      this.#hasServerTheme = true;
      const normalized = normalizeTheme(message);
      const isEcho =
        normalized !== null && isSameTheme(this.#lastSentTheme, normalized);
      if (!isEcho) {
        this.#receivedExternalTheme = true;
        this.#appliedFallback = false;
        if (normalized) this.options.onServerTheme?.(normalized);
      }
      this.#renderer.invalidate();
      this.#reflow?.rebuildNow();
    }
    if (message.type === "child_exited")
      this.options.onExit((message as { exit_code: number }).exit_code);
    if (!this.#active && this.#mounted) {
      this.#dirty = true;
      return;
    }
    this.#schedule();
  }

  #schedule() {
    if (this.#frameRequest || this.#disposed) return;
    this.#frameRequest = requestAnimationFrame(() => {
      this.#frameRequest = 0;
      this.#draw();
    });
  }

  #draw() {
    if (!this.#vt?.restored) return;
    if (this.#reflow) {
      if (this.#reflow.whenDue(() => this.#schedule()))
        void this.#drawReflowed(this.#reflow, this.#vt);
      return;
    }
    const frame = this.#vt.render(this.#tailRows());
    if (frame) this.#show(frame);
  }

  async #drawReflowed(reflow: ReflowView, vt: VtTerminal) {
    const zoom = this.#zoom.level;
    const usableHeight = Math.max(
      0,
      this.#box.clientHeight - this.#bottomClearance(),
    );
    const frame = await reflow.build(
      vt,
      this.#renderer.gridFor(this.#box.clientWidth / zoom, usableHeight / zoom),
      this.#tailRows(),
    );
    if (frame && this.#reflow === reflow && !this.#disposed) this.#show(frame);
  }

  #show(frame: Frame) {
    this.#lastFrame = frame;
    this.#dirty = false;
    this.#renderer.draw(frame, this.#boxWidth || this.#box.clientWidth);
    if (this.#lastBg !== frame.bg) {
      this.#lastBg = frame.bg;
      this.options.onBackgroundColor?.(rgbCss(frame.bg));
    }
    if (!this.#mounted) {
      this.#mounted = true;
      this.#box.replaceChildren(this.#canvas);
      this.#resolveFirstFrame(true);
      this.options.onFirstFrame?.();
    }
    const bottom = this.atBottom;
    if (this.#lastAtBottom !== bottom) {
      this.#lastAtBottom = bottom;
      if (this.#active) this.options.onAtBottom?.(bottom);
    }
  }

  prepareForShow() {
    if (this.#disposed) return;
    if (this.#dirty && this.#vt?.restored) this.drawNow();
  }

  drawNow() {
    if (this.#frameRequest) {
      cancelAnimationFrame(this.#frameRequest);
      this.#frameRequest = 0;
    }
    this.#draw();
  }

  setActive(active: boolean) {
    if (this.#active === active) return;
    this.#active = active;
    this.#fit.background = !active;
    if (!active) {
      this.focused = false;
      this.#renderer.composition = null;
      return;
    }
    this.options.onStatus(this.#status);
    this.options.onAtBottom?.(this.atBottom);
    this.#fit.schedule();
    if (this.#dirty && this.#vt?.restored) this.drawNow();
  }

  async waitForFirstFrame(timeoutMs: number): Promise<boolean> {
    if (this.#mounted) return true;
    if (this.#disposed) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.#firstFrame.promise,
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  #applyEffectiveReflow() {
    const on = shouldReflowBlock(this.#reflowSetting, this.#currentBlock());
    if (this.reflowing === on) return;
    this.#reflow?.dispose();
    this.#reflow = on ? new ReflowView(this.options.module) : null;
    this.#fit.suspended = on;
    this.#renderer.hideCursor = on;
    this.#renderer.invalidate();
    if (on) void this.#fit.release();
    else this.#fit.schedule();
    this.#schedule();
  }

  setReflow(on: boolean) {
    this.#reflowSetting = on;
    this.#applyEffectiveReflow();
  }

  setFontSize(px: number) {
    this.#renderer.setFontSize(px);
    this.#schedule();
    this.#fit.schedule();
  }

  setFontFamily(family: string) {
    this.#renderer.setFontFamily(family);
    this.#reflow?.rebuildNow();
    this.#schedule();
    this.#fit.schedule();
  }

  setFit(fit: boolean) {
    this.#fit.enabled = fit;
    if (fit) this.#fit.schedule();
    else void this.#fit.release();
  }

  pauseFit(): boolean {
    return this.#fit.pause();
  }

  resumeFit(): boolean {
    return this.#fit.resume();
  }

  release() {
    return this.#fit.release();
  }

  onVisibility(hidden: boolean) {
    if (hidden) void this.#fit.release();
    else this.#fit.schedule();
  }

  scrollLines(lines: number) {
    if (this.#reflow) this.#reflow.scroll(lines);
    else this.#vt?.scroll(lines);
    this.#schedule();
  }

  scrollToBottom() {
    if (this.#reflow) this.#reflow.toBottom();
    else this.#vt?.scrollToBottom();
    this.#schedule();
  }

  modes(): TerminalModes {
    const vt = this.#vt;
    if (!vt) return NO_MODES;
    const anyOn = (...modes: number[]) =>
      modes.some((mode) => vt.isModeOn(mode));
    return {
      mouse: anyOn(
        DecMode.mouseClicks,
        DecMode.mouseDrags,
        DecMode.mouseMotion,
      ),
      drags: anyOn(DecMode.mouseDrags, DecMode.mouseMotion),
      sgr: anyOn(DecMode.sgrMouse),
      alternateScreen: anyOn(
        DecMode.alternateScreen,
        DecMode.alternateScreenLegacy,
        DecMode.alternateScreenOriginal,
      ),
    };
  }

  [Symbol.dispose]() {
    this.dispose();
  }

  dispose() {
    this.#disposed = true;
    this.#resolveFirstFrame(false);
    this.#resizeObserver.disconnect();
    cancelAnimationFrame(this.#frameRequest);
    clearTimeout(this.#repanTimer);
    this.#fit.cancel();
    this.#closeStream();
    this.#reflow?.dispose();
    void this.#fit.release();
  }
}
