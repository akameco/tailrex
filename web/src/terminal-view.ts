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
    const f = this.vt.render();
    if (!f) return;
    this.lastFrame = f;
    this.renderer.draw(f, this.o.container.clientWidth);
  }

  get atBottom() {
    return this.lastFrame?.atBottom ?? true;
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

  private scheduleFit() {
    if (!this.fit) return;
    if (this.fitTimer) clearTimeout(this.fitTimer);
    this.fitTimer = setTimeout(() => this.applyFit(), 150);
  }

  // Take the block and size its terminal to this screen.
  private async applyFit() {
    this.fitTimer = null;
    if (!this.fit || this.disposed || document.hidden) return;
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
    this.vt?.scroll(n);
    this.schedule();
  }

  scrollToBottom() {
    this.vt?.scrollToBottom();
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
    this.release();
    // Stay attached: the next view may use the same session, and attachments
    // end with the connection anyway.
  }
}
