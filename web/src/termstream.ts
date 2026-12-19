import { normalizeTheme } from "./core/theme";
import {
  ApcFilter,
  DataStream,
  type RexMessage,
  type SocketFactory,
  type StreamEnd,
} from "./rex";
import type { VtTerminal } from "./vt";

export type TermStreamEvents = {
  onReady(): void;
  onChange(): void;
  onMessage(message: RexMessage): void;
  onEnd(reason: StreamEnd, detail: string): void;
  onClipboard?(text: string): void;
};

const SNAPSHOT_BURST_PAUSE_MS = 25;
const RETRY_AFTER_GROWTH_BYTES = 65_536;

export class TermStream {
  ready = false;
  #stream: DataStream;
  #snapshotChunks: Uint8Array[] = [];
  #snapshotBytes = 0;
  #bytesAtLastAttempt = 0;
  #attemptTimer: ReturnType<typeof setTimeout> | undefined;
  #filter: ApcFilter | null = null;
  #nonce = "";

  constructor(
    url: string,
    private readonly vt: VtTerminal,
    private readonly events: TermStreamEvents,
    makeSocket?: SocketFactory,
  ) {
    this.#stream = new DataStream(
      url,
      {
        onBytes: (bytes, nonce) => this.#onBytes(bytes, nonce),
        onEnd: events.onEnd,
      },
      makeSocket,
    );
  }

  open(ticket: string) {
    this.#stream.open(ticket);
  }

  poke() {
    this.#stream.poke();
  }

  restart() {
    this.#stream.restart();
  }

  close() {
    this.#stream.close();
    clearTimeout(this.#attemptTimer);
  }

  #onBytes(bytes: Uint8Array, nonce: string) {
    this.#nonce = nonce;
    if (this.ready) return this.#feed(bytes);
    this.#snapshotChunks.push(bytes);
    this.#snapshotBytes += bytes.length;
    clearTimeout(this.#attemptTimer);
    const shouldAttemptNow =
      this.#bytesAtLastAttempt === 0 ||
      this.#snapshotBytes >=
        this.#bytesAtLastAttempt * 2 + RETRY_AFTER_GROWTH_BYTES;
    if (shouldAttemptNow) this.#attemptRestore();
    else
      this.#attemptTimer = setTimeout(
        () => this.#attemptRestore(),
        SNAPSHOT_BURST_PAUSE_MS,
      );
  }

  #attemptRestore() {
    if (this.ready) return;
    const buffered = concat(this.#snapshotChunks, this.#snapshotBytes);
    this.#snapshotChunks = [buffered];
    this.#bytesAtLastAttempt = this.#snapshotBytes;
    const snapshotLength = this.vt.restore(buffered);
    if (snapshotLength === null) return;
    this.ready = true;
    this.#snapshotChunks = [];
    this.#filter = new ApcFilter(
      this.#nonce,
      (output) => this.vt.write(output),
      (message) => this.#onRexMessage(message),
    );
    this.#feed(buffered.subarray(snapshotLength), false);
    this.events.onReady();
  }

  #onRexMessage(message: RexMessage) {
    if (message.type === "resize") {
      const {
        cols,
        rows,
        cell_width_px = 0,
        cell_height_px = 0,
      } = message as Extract<RexMessage, { type: "resize" }>;
      this.vt.resize(cols, rows, cell_width_px, cell_height_px);
    } else if (message.type === "theme") {
      this.vt.setTheme?.(normalizeTheme(message) ?? {});
    }
    this.events.onMessage(message);
  }

  #feed(bytes: Uint8Array, notifyChange = true) {
    if (!bytes.length || !this.#filter) return;
    this.#filter.push(bytes);
    const copied = this.vt.takeClipboard?.();
    if (copied) this.events.onClipboard?.(copied);
    if (notifyChange) this.events.onChange();
  }
}

function concat(chunks: Uint8Array[], totalBytes: number) {
  const joined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return joined;
}
