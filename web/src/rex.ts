// Rex API client: the control connection (JSON over WebSocket) and data
// connections (one terminal's byte stream). See the server's /llms.txt.

export const API_REVISION = 31;

export type RexError = { code: string; message: string; status?: number };

export class RexRequestError extends Error {
  code: string;
  constructor(e: RexError) {
    super(e.message);
    this.code = e.code;
  }
}

export type RexEvent = { type: string; payload: any };
export type SessionEvent = { session_id: string; event: RexEvent };

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };

export type ControlState = "connecting" | "open" | "closed";

export class RexControl {
  state: ControlState = "closed";
  clientId: string | null = null;
  private ws: WebSocket | null = null;
  private token: string | null = null;
  private nextId = 1;
  private pending = new Map<string, Pending>();
  private listeners = new Set<(e: RexEvent) => void>();
  private stateListeners = new Set<(s: ControlState, resumed: boolean) => void>();
  private retry = 0;
  private stopped = false;

  constructor(
    private url: string,
    private client: { name: string; version: string; platform: string },
    private makeSocket: (url: string, protocol: string) => WebSocket = (u, p) => new WebSocket(u, p),
  ) {}

  onEvent(fn: (e: RexEvent) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // Called with "open" after every welcome, including reconnects.
  onState(fn: (s: ControlState, resumed: boolean) => void) {
    this.stateListeners.add(fn);
    return () => this.stateListeners.delete(fn);
  }

  private setState(s: ControlState, resumed = false) {
    this.state = s;
    for (const fn of this.stateListeners) fn(s, resumed);
  }

  connect(): Promise<void> {
    this.stopped = false;
    return new Promise((resolve, reject) => {
      this.setState("connecting");
      const ws = this.makeSocket(this.url, "rex.control.v1");
      this.ws = ws;
      let welcomed = false;
      ws.onopen = () => {
        const hello: any = {
          type: "hello",
          api_revision: API_REVISION,
          client: { kind: "app", ...this.client },
        };
        if (this.token) hello.reconnect_token = this.token;
        ws.send(JSON.stringify(hello));
      };
      ws.onmessage = (ev) => {
        let m: any;
        try {
          m = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (m.type === "welcome") {
          welcomed = true;
          this.retry = 0;
          this.token = m.client?.reconnect_token ?? null;
          this.clientId = m.client?.id ?? null;
          this.setState("open", !!m.client?.resumed);
          resolve();
        } else if (m.type === "response") {
          const p = this.pending.get(m.id);
          if (!p) return;
          this.pending.delete(m.id);
          if (m.error) p.reject(new RexRequestError(m.error));
          else p.resolve(m.payload ?? {});
        } else if (m.type === "event") {
          const e = m.payload as RexEvent;
          for (const fn of this.listeners) fn(e);
        }
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        for (const p of this.pending.values()) p.reject(new Error("connection closed"));
        this.pending.clear();
        this.setState("closed");
        if (!welcomed) reject(new Error("could not connect to Rex"));
        if (!this.stopped) this.scheduleReconnect();
      };
      ws.onerror = () => {};
    });
  }

  private scheduleReconnect() {
    const delay = Math.min(10_000, 500 * 2 ** this.retry++);
    setTimeout(() => {
      if (this.stopped || this.ws) return;
      this.connect().catch(() => {});
    }, delay);
  }

  // Reconnect now, such as when the page becomes visible again.
  poke() {
    if (!this.ws && !this.stopped) {
      this.retry = 0;
      this.connect().catch(() => {});
    }
  }

  close() {
    this.stopped = true;
    this.ws?.close(1000);
    this.ws = null;
  }

  call<T = any>(method: string, payload?: unknown): Promise<T> {
    const ws = this.ws;
    if (!ws || this.state !== "open") return Promise.reject(new Error("not connected"));
    const id = String(this.nextId++);
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const msg: any = { type: "request", id, method };
      if (payload !== undefined) msg.payload = payload;
      ws.send(JSON.stringify(msg));
    });
  }
}

// ---------------------------------------------------------------------------
// Data connections

const HELLO = 0x01;
const RESUME = 0x02;
const WELCOME = 0x81;
const REJECT = 0x82;

export type RexMessage =
  | { type: "resize"; cols: number; rows: number; cell_width_px?: number; cell_height_px?: number; owner?: string | null }
  | { type: "theme"; foreground?: string; background?: string; cursor?: string; palette?: string[]; scheme?: string }
  | { type: "child_exited"; exit_code: number }
  | { type: string; [k: string]: unknown };

function b64urlDecode(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Splits Rex's APC messages (ESC _ rex1;<nonce>;<json> ESC \) out of the
// terminal's byte stream. Handles messages split across chunks.
export class ApcFilter {
  private held: number[] = [];
  private inApc = false;
  private apc: number[] = [];
  private static PREFIX = [0x1b, 0x5f, 0x72, 0x65, 0x78, 0x31, 0x3b]; // ESC _ r e x 1 ;

  constructor(
    private nonce: string,
    private onOutput: (bytes: Uint8Array) => void,
    private onMessage: (m: RexMessage) => void,
  ) {}

  // Passes output and messages on in stream order.
  push(chunk: Uint8Array): void {
    const out: number[] = [];
    const P = ApcFilter.PREFIX;
    const bytes = this.held.length ? Uint8Array.from([...this.held, ...chunk]) : chunk;
    this.held = [];
    let i = 0;
    while (i < bytes.length) {
      if (this.inApc) {
        const b = bytes[i]!;
        if (b === 0x1b) {
          if (i + 1 >= bytes.length) {
            this.held = [0x1b];
            i++;
            break;
          }
          if (bytes[i + 1] === 0x5c) {
            if (out.length) this.onOutput(Uint8Array.from(out.splice(0)));
            this.finish(out);
            i += 2;
            continue;
          }
        }
        this.apc.push(b);
        i++;
        continue;
      }
      // Fast path: copy until the next ESC.
      let j = bytes.indexOf(0x1b, i);
      if (j < 0) j = bytes.length;
      for (let k = i; k < j; k++) out.push(bytes[k]!);
      i = j;
      if (i >= bytes.length) break;
      // At an ESC: does the prefix match?
      let m = 0;
      while (m < P.length && i + m < bytes.length && bytes[i + m] === P[m]) m++;
      if (m === P.length) {
        this.inApc = true;
        this.apc = [];
        i += m;
      } else if (i + m >= bytes.length) {
        // Partial prefix at the end of the chunk: wait for more.
        for (let k = i; k < bytes.length; k++) this.held.push(bytes[k]!);
        break;
      } else {
        out.push(bytes[i]!);
        i++;
      }
    }
    if (out.length) this.onOutput(Uint8Array.from(out));
  }

  private finish(out: number[]) {
    this.inApc = false;
    const body = new TextDecoder().decode(Uint8Array.from(this.apc));
    const semi = body.indexOf(";");
    const nonce = semi >= 0 ? body.slice(0, semi) : "";
    if (nonce === this.nonce) {
      try {
        this.onMessage(JSON.parse(body.slice(semi + 1)));
        return;
      } catch {
        /* fall through and pass it on */
      }
    }
    // A program printed a look-alike: give it to the terminal unchanged.
    for (const b of ApcFilter.PREFIX) out.push(b);
    for (const b of this.apc) out.push(b);
    out.push(0x1b, 0x5c);
  }
}

export type DataStreamHandlers = {
  // Raw stream bytes, in order, across reconnects.
  onBytes(bytes: Uint8Array, nonce: string): void;
  onEnd(reason: "closed" | "block_closed" | "failed", detail: string): void;
};

// One terminal's data stream, resumed across dropped connections.
export class DataStream {
  private ws: WebSocket | null = null;
  private received = 0n;
  private token: Uint8Array | null = null;
  private nonce: string | null = null;
  private ended = false;
  private resumeTries = 0;

  constructor(
    private url: string,
    private handlers: DataStreamHandlers,
    private makeSocket: (url: string, protocol: string) => WebSocket = (u, p) => new WebSocket(u, p),
  ) {}

  open(ticket: string) {
    const t = b64urlDecode(ticket);
    const hello = new Uint8Array(17);
    hello[0] = HELLO;
    hello.set(t.subarray(0, 16), 1);
    this.connect(hello);
  }

  private connect(handshake: Uint8Array<ArrayBuffer>) {
    const ws = this.makeSocket(this.url, "rex.data.terminal.v1");
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    let welcomed = false;
    ws.onopen = () => ws.send(handshake);
    ws.onmessage = (ev) => {
      const data = new Uint8Array(ev.data as ArrayBuffer);
      if (!welcomed) {
        if (data[0] === WELCOME && data.length >= 32) {
          welcomed = true;
          this.resumeTries = 0;
          this.token = data.slice(1, 17);
          const nonce = new DataView(data.buffer, data.byteOffset).getBigUint64(24, true);
          this.nonce = nonce.toString();
        } else if (data[0] === REJECT) {
          this.end("failed", `rejected (${data[1]})`);
        }
        return;
      }
      this.received += BigInt(data.length);
      this.handlers.onBytes(data, this.nonce!);
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.ended) return;
      if (ev.code === 4000) return this.end("block_closed", "block closed");
      if (ev.code === 1000) return this.end("closed", "stream ended");
      if (ev.code === 1008 || ev.code === 1013 || ev.code === 1011) return this.end("failed", ev.reason || String(ev.code));
      this.tryResume();
    };
    ws.onerror = () => {};
  }

  private tryResume() {
    if (!this.token || this.resumeTries > 5) return this.end("failed", "connection lost");
    const delay = Math.min(5000, 300 * 2 ** this.resumeTries++);
    setTimeout(() => {
      if (this.ended || this.ws) return;
      const msg = new Uint8Array(25);
      msg[0] = RESUME;
      msg.set(this.token!, 1);
      new DataView(msg.buffer).setBigUint64(17, this.received, true);
      this.connect(msg);
    }, delay);
  }

  // Resume now if the connection dropped, such as after the page wakes up.
  poke() {
    if (!this.ws && !this.ended && this.token) {
      this.resumeTries = 0;
      this.tryResume();
    }
  }

  private end(reason: "closed" | "block_closed" | "failed", detail: string) {
    if (this.ended) return;
    this.ended = true;
    try {
      this.ws?.close(1000);
    } catch {}
    this.ws = null;
    this.handlers.onEnd(reason, detail);
  }

  close() {
    this.ended = true;
    try {
      this.ws?.close(1000);
    } catch {}
    this.ws = null;
  }
}
