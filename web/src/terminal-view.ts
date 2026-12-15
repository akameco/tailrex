// Shows one Rex terminal block: its data stream mirrored in libghostty-vt,
// drawn on a canvas, and optionally sized to fit this device.

import type { RexControl, RexMessage } from "./rex";
import { Renderer } from "./renderer";
import { TermStream } from "./termstream";
import { VtTerminal, selectionText, type Frame, type Selection } from "./vt";

export type TerminalViewOptions = {
  rex: RexControl;
  sessionId: string;
  blockId: string;
  container: HTMLElement;
  module: WebAssembly.Module;
  dataUrl: string;
  fontSize: number;
  fit: boolean;
  onStatus(s: string): void;
  onExit(code: number): void;
};

export class TerminalView {
  readonly sessionId: string;
  readonly blockId: string;
  private rex: RexControl;
  private canvas: HTMLCanvasElement;
  private renderer: Renderer;
  private vt: VtTerminal | null = null;
  private stream: TermStream | null = null;
  private raf = 0;
  private ro: ResizeObserver;
  private fitTimer: ReturnType<typeof setTimeout> | null = null;
  private owned = false;
  private disposed = false;
  private lastFrame: Frame | null = null;
  private opening = false;
  fit: boolean;
  size: { cols: number; rows: number } | null = null;
  // Reflow mode: show a copy of the terminal re-wrapped to this screen's
  // width, without resizing the real terminal.
  private reflow = false;
  private rvt: VtTerminal | null = null;
  private rvtPromise: Promise<VtTerminal> | null = null;
  private reflowAt = 0;
  private reflowTimer: ReturnType<typeof setTimeout> | null = null;
  private reflowOffset = 0; // lines scrolled up from the bottom

  constructor(private o: TerminalViewOptions) {
    this.rex = o.rex;
    this.sessionId = o.sessionId;
    this.blockId = o.blockId;
    this.fit = o.fit;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "term-canvas";
    o.container.replaceChildren(this.canvas);
    this.renderer = new Renderer(this.canvas, o.fontSize);
    this.ro = new ResizeObserver(() => {
      this.renderer.invalidate();
      this.schedule();
      this.scheduleFit();
      // Keep a zoomed view inside the box after rotating the phone.
      if (this.zoom > 1) setTimeout(() => this.panBy(0, 0), 50);
    });
    this.ro.observe(o.container);
    this.open();
  }

  get cellHeight() {
    return this.renderer.effectiveCellH;
  }

  cellAt(clientX: number, clientY: number) {
    const r = this.canvas.getBoundingClientRect();
    const c = this.renderer.cellAt(clientX - r.left, clientY - r.top);
    const f = this.lastFrame;
    if (f) {
      c.col = Math.min(c.col, f.cols - 1);
      c.row = Math.min(c.row, f.rows - 1);
    }
    return c;
  }

  // ---- Pinch zoom ----------------------------------------------------------
  // The canvas is drawn at the zoomed size and moved with a translate, so
  // text stays sharp; while fingers move, a CSS scale previews the change.
  private zoom = 1;
  private pan = { x: 0, y: 0 };
  private pinch: { z0: number; pan0: { x: number; y: number }; origin: { x: number; y: number }; u: { x: number; y: number }; z: number; pan: { x: number; y: number } } | null = null;

  get zoomLevel() {
    return this.zoom;
  }

  // The canvas's place before the pan moves it, in client pixels.
  private canvasOrigin() {
    const r = this.canvas.getBoundingClientRect();
    return { x: r.left - this.pan.x, y: r.top - this.pan.y };
  }

  pinchStart(midX: number, midY: number) {
    const o = this.canvasOrigin();
    this.pinch = {
      z0: this.zoom,
      pan0: { ...this.pan },
      origin: o,
      // The point under the fingers, in the canvas's current pixels.
      u: { x: midX - o.x - this.pan.x, y: midY - o.y - this.pan.y },
      z: this.zoom,
      pan: { ...this.pan },
    };
  }

  pinchMove(scale: number, midX: number, midY: number) {
    const p = this.pinch;
    if (!p) return;
    p.z = Math.max(1, Math.min(5, p.z0 * scale));
    const k = p.z / p.z0;
    p.pan = { x: midX - p.origin.x - p.u.x * k, y: midY - p.origin.y - p.u.y * k };
    this.canvas.style.transformOrigin = "0 0";
    this.canvas.style.transform = `translate(${p.pan.x}px, ${p.pan.y}px) scale(${k})`;
  }

  pinchEnd() {
    const p = this.pinch;
    if (!p) return;
    this.pinch = null;
    const z = p.z < 1.05 ? 1 : p.z;
    // Where the canvas's left/top edge should end up on screen.
    const want = { x: p.origin.x + (z === 1 ? 0 : p.pan.x), y: p.origin.y + (z === 1 ? 0 : p.pan.y) };
    this.zoom = z;
    this.renderer.zoom = z;
    this.renderer.invalidate();
    this.canvas.style.transform = "";
    this.pan = { x: 0, y: 0 };
    if (this.reflow) this.reflowAt = 0;
    this.draw();
    if (z === 1) return;
    const o = this.canvasOrigin();
    this.panBy(want.x - o.x, want.y - o.y);
  }

  // Move the zoomed canvas, keeping the box covered. Returns the part of dy
  // that couldn't be used, so a drag can scroll the terminal past the edge.
  panBy(dx: number, dy: number): number {
    if (this.zoom === 1) return dy;
    const box = this.o.container.getBoundingClientRect();
    const r = this.canvas.getBoundingClientRect();
    const o = { x: r.left - this.pan.x, y: r.top - this.pan.y };
    const clamp = (v: number, lo: number, hi: number) => (lo > hi ? (lo + hi) / 2 : Math.max(lo, Math.min(hi, v)));
    const x = clamp(this.pan.x + dx, box.right - r.width - o.x, box.left - o.x);
    const wantY = this.pan.y + dy;
    const y = clamp(wantY, Math.min(box.bottom - r.height - o.y, 0), 0);
    this.pan = { x, y };
    this.canvas.style.transform = `translate(${x}px, ${y}px)`;
    return wantY - y;
  }

  resetZoom() {
    if (this.zoom === 1 && !this.pinch) return;
    this.pinch = null;
    this.zoom = 1;
    this.renderer.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this.canvas.style.transform = "";
    this.renderer.invalidate();
    if (this.reflow) this.reflowAt = 0;
    this.schedule();
  }

  // A cell's box in client (viewport) pixels.
  cellClientRect(col: number, row: number) {
    const r = this.canvas.getBoundingClientRect();
    const c = this.renderer.cellRect(col, row);
    return { left: r.left + c.x, top: r.top + c.y, width: c.w, height: c.h };
  }

  get frame(): Frame | null {
    return this.lastFrame;
  }

  get selection(): Selection | null {
    return this.renderer.selection;
  }

  setSelection(sel: Selection | null) {
    this.renderer.selection = sel;
    this.renderer.invalidate();
    this.schedule();
  }

  selectedText(): string {
    const f = this.lastFrame;
    const sel = this.renderer.selection;
    return f && sel ? selectionText(f, sel) : "";
  }

  set focused(v: boolean) {
    this.renderer.focused = v;
    this.renderer.invalidate();
    this.schedule();
  }

  async open() {
    if (this.opening || this.disposed) return;
    this.opening = true;
    this.o.onStatus("connecting");
    try {
      this.stream?.close();
      this.vt?.dispose();
      this.vt = null;
      this.stream = null;
      await this.rex.call("session.attach", { session_id: this.sessionId }).catch((e) => {
        if (e?.code !== "conflict") throw e;
      });
      const vt = await VtTerminal.create(this.o.module);
      const { ticket } = await this.rex.call("data.connect", {
        session_id: this.sessionId,
        block_id: this.blockId,
        data_ref_id: "terminal",
        subprotocol: "rex.data.terminal.v1",
      });
      if (this.disposed) return vt.dispose();
      this.vt = vt;
      const stream = new TermStream(this.o.dataUrl, vt, {
        onReady: () => {
          this.o.onStatus("ready");
          this.schedule();
          this.scheduleFit();
        },
        onChange: () => this.schedule(),
        onMessage: (m) => this.onMessage(m),
        onEnd: (reason, detail) => {
          if (this.stream !== stream || this.disposed) return;
          if (reason === "block_closed") this.o.onStatus("closed");
          else {
            this.o.onStatus(`reconnecting (${detail})`);
            setTimeout(() => this.open(), 800);
          }
        },
      });
      this.stream = stream;
      stream.open(ticket);
    } catch (e: any) {
      this.o.onStatus(`error: ${e?.message ?? e}`);
      setTimeout(() => this.open(), 2000);
    } finally {
      this.opening = false;
    }
  }

  // After the page wakes up or the control connection comes back.
  poke(controlResumed: boolean) {
    if (!controlResumed) {
      // A new Rex client: the old stream belonged to the old one.
      this.owned = false;
      this.open();
    } else this.stream?.poke();
  }

  private onMessage(m: RexMessage) {
    if (m.type === "resize") {
      const r = m as { cols: number; rows: number };
      this.size = { cols: r.cols, rows: r.rows };
      this.renderer.invalidate();
    }
    if (m.type === "child_exited") this.o.onExit((m as { exit_code: number }).exit_code);
    this.schedule();
  }

  private schedule() {
    if (this.raf || this.disposed) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.draw();
    });
  }

  private draw() {
    if (!this.vt?.restored) return;
    if (this.reflow) return this.drawReflow();
    const f = this.vt.render();
    if (!f) return;
    this.lastFrame = f;
    this.renderer.draw(f, this.o.container.clientWidth);
  }

  get atBottom() {
    if (this.reflow) return this.reflowOffset === 0;
    return this.lastFrame?.atBottom ?? true;
  }

  get reflowing() {
    return this.reflow;
  }

  setReflow(on: boolean) {
    if (this.reflow === on) return;
    this.reflow = on;
    this.reflowOffset = 0;
    this.renderer.hideCursor = on;
    this.renderer.invalidate();
    if (on) {
      this.release();
      this.reflowAt = 0;
    } else {
      this.scheduleFit();
    }
    this.schedule();
  }

  // Rebuild the reflowed copy at most every 150ms while output streams in.
  private drawReflow() {
    const wait = this.reflowAt + 150 - performance.now();
    if (wait > 0) {
      this.reflowTimer ??= setTimeout(() => {
        this.reflowTimer = null;
        this.schedule();
      }, wait);
      return;
    }
    void this.rebuildReflow();
  }

  private async rebuildReflow() {
    const vt = this.vt;
    if (!vt?.restored) return;
    this.reflowAt = performance.now();
    this.rvtPromise ??= VtTerminal.create(this.o.module);
    const rvt = (this.rvt ??= await this.rvtPromise);
    if (!this.reflow || this.disposed) return;
    const box = this.o.container;
    // Zoomed, the text wraps to the narrower width it now has room for.
    const { cols, rows } = this.renderer.gridFor(box.clientWidth / this.zoom, box.clientHeight / this.zoom);
    // Start over each time with an empty terminal, then write the real
    // terminal's lines, which wrap to this width as they go in.
    rvt.initBlank(Math.max(10, cols), Math.max(4, rows));
    rvt.write(vt.formatVt());
    rvt.scrollToBottom();
    this.reflowOffset = Math.min(this.reflowOffset, rvt.scrollbackRows());
    if (this.reflowOffset > 0) rvt.scroll(-this.reflowOffset);
    const f = rvt.render();
    const base = vt.render();
    if (!f) return;
    if (base) {
      // Keep the real terminal's default colors (Rex's theme).
      f.bg = base.bg;
      f.fg = base.fg;
    }
    this.lastFrame = f;
    this.renderer.draw(f, box.clientWidth);
  }

  setFontSize(px: number) {
    this.renderer.setFontSize(px);
    this.schedule();
    this.scheduleFit();
  }

  setFit(fit: boolean) {
    this.fit = fit;
    if (fit) this.scheduleFit();
    else this.release();
  }

  // While the Mac is in use, hand the pane back so it has the Mac's size;
  // resume when the phone is used again. Returns whether anything changed.
  private fitPaused = false;
  pauseFit(): boolean {
    if (!this.fit || this.fitPaused || this.reflow) return false;
    this.fitPaused = true;
    if (this.fitTimer) clearTimeout(this.fitTimer);
    this.fitTimer = null;
    void this.release();
    return true;
  }
  resumeFit(): boolean {
    if (!this.fitPaused) return false;
    this.fitPaused = false;
    this.scheduleFit();
    return true;
  }
  get fitIsPaused() {
    return this.fitPaused;
  }

  private scheduleFit() {
    if (!this.fit) return;
    if (this.fitTimer) clearTimeout(this.fitTimer);
    this.fitTimer = setTimeout(() => this.applyFit(), 150);
  }

  // Take the block and size its terminal to this screen.
  private async applyFit() {
    this.fitTimer = null;
    if (!this.fit || this.fitPaused || this.reflow || this.disposed || document.hidden) return;
    const box = this.o.container;
    if (box.clientWidth < 50 || box.clientHeight < 50) return;
    const { cols, rows } = this.renderer.gridFor(box.clientWidth, box.clientHeight);
    try {
      if (!this.owned) {
        await this.rex.call("session.own_block", { session_id: this.sessionId, block_ids: [this.blockId], mode: "take" });
        this.owned = true;
      }
      if (this.size && this.size.cols === cols && this.size.rows === rows) return;
      await this.rex.call("block.method", {
        session_id: this.sessionId,
        block_id: this.blockId,
        method: "resize",
        args: {
          columns: cols,
          rows,
          cell_width_px: Math.round(this.renderer.cellW * devicePixelRatio),
          cell_height_px: Math.round(this.renderer.cellH * devicePixelRatio),
        },
      });
    } catch {}
  }

  // Give the block back, so that other clients size it again.
  async release() {
    if (!this.owned) return;
    this.owned = false;
    await this.rex.call("session.disown_block", { session_id: this.sessionId, block_ids: [this.blockId] }).catch(() => {});
  }

  onVisibility(hidden: boolean) {
    if (hidden) this.release();
    else this.scheduleFit();
  }

  // Scroll the local scrollback by whole lines. Negative is up.
  scrollLines(n: number) {
    if (this.reflow) {
      this.reflowOffset = Math.max(0, this.reflowOffset - n);
      this.reflowAt = 0;
    } else this.vt?.scroll(n);
    this.schedule();
  }

  scrollToBottom() {
    if (this.reflow) {
      this.reflowOffset = 0;
      this.reflowAt = 0;
    } else this.vt?.scrollToBottom();
    this.schedule();
  }

  // What the program asked for: mouse reporting and the alternate screen.
  modes(): { mouse: boolean; sgr: boolean; alt: boolean } {
    const vt = this.vt;
    if (!vt) return { mouse: false, sgr: false, alt: false };
    const on = (m: number) => vt.mode(m) === 1;
    return {
      mouse: on(1000) || on(1002) || on(1003),
      sgr: on(1006),
      alt: on(1049) || on(1047) || on(47),
    };
  }

  dispose() {
    this.disposed = true;
    this.ro.disconnect();
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this.fitTimer) clearTimeout(this.fitTimer);
    this.stream?.close();
    this.vt?.dispose();
    this.rvt?.dispose();
    if (this.reflowTimer) clearTimeout(this.reflowTimer);
    this.release();
    // Stay attached: the next view may use the same session, and attachments
    // end with the connection anyway.
  }
}
