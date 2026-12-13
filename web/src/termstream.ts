// Feeds one block's data stream into a VtTerminal: the snapshot first,
// then live output with Rex's own messages split out.

import { ApcFilter, DataStream, type RexMessage } from "./rex";
import type { VtTerminal } from "./vt";

export type TermStreamEvents = {
  onReady(): void;
  onChange(): void;
  onMessage(m: RexMessage): void;
  onEnd(reason: string, detail: string): void;
};

export class TermStream {
  private stream: DataStream;
  private snap: Uint8Array[] = [];
  private snapLen = 0;
  private lastTryLen = 0;
  private tryTimer: ReturnType<typeof setTimeout> | null = null;
  private filter: ApcFilter | null = null;
  private nonce = "";
  ready = false;

  constructor(
    url: string,
    private vt: VtTerminal,
    private ev: TermStreamEvents,
    makeSocket?: (url: string, protocol: string) => WebSocket,
  ) {
    this.stream = new DataStream(
      url,
      {
        onBytes: (b, nonce) => this.onBytes(b, nonce),
        onEnd: (r, d) => ev.onEnd(r, d),
      },
      makeSocket,
    );
  }

  open(ticket: string) {
    this.stream.open(ticket);
  }

  poke() {
    this.stream.poke();
  }

  close() {
    this.stream.close();
    if (this.tryTimer) clearTimeout(this.tryTimer);
  }

  private onBytes(b: Uint8Array, nonce: string) {
    this.nonce = nonce;
    if (this.ready) {
      this.feed(b);
      return;
    }
    this.snap.push(b);
    this.snapLen += b.length;
    // Snapshots arrive in a burst. Try to decode when the burst pauses, or
    // when the buffer has grown a lot since the last failed try.
    if (this.tryTimer) clearTimeout(this.tryTimer);
    if (this.snapLen >= this.lastTryLen * 2 + 65536) this.tryRestore();
    else this.tryTimer = setTimeout(() => this.tryRestore(), 25);
  }

  private tryRestore() {
    this.tryTimer = null;
    if (this.ready) return;
    const all = new Uint8Array(this.snapLen);
    let o = 0;
    for (const c of this.snap) {
      all.set(c, o);
      o += c.length;
    }
    this.snap = [all];
    this.lastTryLen = this.snapLen;
    const used = this.vt.restore(all);
    if (used === null) return; // incomplete: wait for more
    this.ready = true;
    this.snap = [];
    this.filter = new ApcFilter(
      this.nonce,
      (out) => this.vt.write(out),
      (m) => this.onRexMessage(m),
    );
    this.ev.onReady();
    this.feed(all.subarray(used));
  }

  private onRexMessage(m: RexMessage) {
    if (m.type === "resize") {
      const r = m as { cols: number; rows: number; cell_width_px?: number; cell_height_px?: number };
      this.vt.resize(r.cols, r.rows, r.cell_width_px ?? 0, r.cell_height_px ?? 0);
    }
    this.ev.onMessage(m);
  }

  private feed(b: Uint8Array) {
    if (b.length === 0 || !this.filter) return;
    this.filter.push(b);
    this.ev.onChange();
  }
}
