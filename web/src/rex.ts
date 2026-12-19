export const API_REVISION = 31;

export type RexError = { code: string; message: string; status?: number };

export class RexRequestError extends Error {
  readonly code: string;
  constructor({ code, message }: RexError) {
    super(message);
    this.code = code;
  }
}

export type RexEvent = { type: string; payload: any };
export type SessionEvent = { session_id: string; event: RexEvent };
export type ControlState = "connecting" | "open" | "closed";
export type SocketFactory = (url: string, protocol: string) => WebSocket;

const browserSocket: SocketFactory = (url, protocol) => new WebSocket(url, protocol);
const backoff = (attempt: number, base: number, max: number) => Math.min(max, base * 2 ** attempt);

type ClientInfo = { name: string; version: string; platform: string };
type Pending = { resolve: (value: any) => void; reject: (error: Error) => void };

const PROBE_METHOD = "session.list";
const PROBE_TIMEOUT_MS = 4000;
const CONNECTING_PATIENCE = 3;

export class RexControl {
  state: ControlState = "closed";
  clientId: string | null = null;
  #ws: WebSocket | null = null;
  #reconnectToken: string | null = null;
  #nextRequestId = 1;
  #pending = new Map<string, Pending>();
  #eventListeners = new Set<(event: RexEvent) => void>();
  #stateListeners = new Set<(state: ControlState, resumed: boolean) => void>();
  #reconnectAttempt = 0;
  #reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  #stopped = false;
  #stallListeners = new Set<() => void>();
  #heardAt = 0;
  #probeTimer: ReturnType<typeof setTimeout> | undefined;
  #abandon: (() => void) | null = null;

  constructor(
    private readonly url: string,
    private readonly client: ClientInfo,
    private readonly makeSocket: SocketFactory = browserSocket,
  ) {}

  onEvent(listener: (event: RexEvent) => void) {
    this.#eventListeners.add(listener);
    return () => this.#eventListeners.delete(listener);
  }

  onState(listener: (state: ControlState, resumed: boolean) => void) {
    this.#stateListeners.add(listener);
    return () => this.#stateListeners.delete(listener);
  }

  onStall(listener: () => void) {
    this.#stallListeners.add(listener);
    return () => this.#stallListeners.delete(listener);
  }

  #setState(state: ControlState, resumed = false) {
    this.state = state;
    for (const listener of this.#stateListeners) listener(state, resumed);
  }

  connect(): Promise<void> {
    this.#stopped = false;
    clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = undefined;
    const welcome = Promise.withResolvers<void>();
    this.#setState("connecting");
    const ws = this.makeSocket(this.url, "rex.control.v1");
    this.#ws = ws;
    this.#heardAt = Date.now();
    let welcomed = false;

    const lose = () => {
      this.#ws = null;
      this.#abandon = null;
      this.#stopProbe();
      for (const { reject } of this.#pending.values()) reject(new Error("connection closed"));
      this.#pending.clear();
      this.#setState("closed");
      if (!welcomed) welcome.reject(new Error("could not connect to Rex"));
    };
    this.#abandon = () => {
      lose();
      ws.close();
    };

    ws.onopen = () =>
      ws.send(
        JSON.stringify({
          type: "hello",
          api_revision: API_REVISION,
          client: { kind: "app", ...this.client },
          ...(this.#reconnectToken && { reconnect_token: this.#reconnectToken }),
        }),
      );

    ws.onmessage = ({ data }) => {
      this.#heardAt = Date.now();
      this.#stopProbe();
      const message = parseJson(String(data));
      if (message?.type === "welcome") {
        welcomed = true;
        this.#reconnectAttempt = 0;
        this.#reconnectToken = message.client?.reconnect_token ?? null;
        this.clientId = message.client?.id ?? null;
        this.#setState("open", Boolean(message.client?.resumed));
        welcome.resolve();
      } else if (message?.type === "response") {
        this.#settle(message);
      } else if (message?.type === "event") {
        for (const listener of this.#eventListeners) listener(message.payload);
      }
    };

    ws.onclose = () => {
      if (this.#ws !== ws) return;
      lose();
      if (!this.#stopped) this.#scheduleReconnect();
    };

    return welcome.promise;
  }

  #settle(response: { id: string; error?: RexError; payload?: unknown }) {
    const pending = this.#pending.get(response.id);
    if (!pending) return;
    this.#pending.delete(response.id);
    if (response.error) pending.reject(new RexRequestError(response.error));
    else pending.resolve(response.payload ?? {});
  }

  #scheduleReconnect() {
    clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = setTimeout(
      () => {
        this.#reconnectTimer = undefined;
        if (!this.#stopped && !this.#ws) this.connect().catch(() => {});
      },
      backoff(this.#reconnectAttempt++, 500, 10_000),
    );
  }

  poke() {
    if (this.#ws || this.#stopped) return;
    clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = undefined;
    this.#reconnectAttempt = 0;
    this.connect().catch(() => {});
  }

  #stopProbe() {
    clearTimeout(this.#probeTimer);
    this.#probeTimer = undefined;
  }

  probe({ quietForMs = 0, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
    const ws = this.#ws;
    if (!ws || this.#stopped || this.#probeTimer || Date.now() - this.#heardAt < quietForMs) return;
    const wasOpen = this.state === "open";
    if (wasOpen) this.call(PROBE_METHOD).catch(() => {});
    this.#probeTimer = setTimeout(
      () => {
        this.#probeTimer = undefined;
        if (this.#ws !== ws) return;
        this.#abandon?.();
        if (!wasOpen) return this.#scheduleReconnect();
        for (const listener of this.#stallListeners) listener();
        this.#reconnectAttempt = 0;
        this.connect().catch(() => {});
      },
      wasOpen ? timeoutMs : timeoutMs * CONNECTING_PATIENCE,
    );
  }

  close() {
    this.#stopped = true;
    this.#stopProbe();
    clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = undefined;
    this.#ws?.close(1000);
    this.#ws = null;
  }

  call<T = any>(method: string, payload?: unknown): Promise<T> {
    const ws = this.#ws;
    if (!ws || this.state !== "open") return Promise.reject(new Error("not connected"));
    const id = String(this.#nextRequestId++);
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    this.#pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ type: "request", id, method, ...(payload !== undefined && { payload }) }));
    return promise;
  }
}

function parseJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const DataFrame = { hello: 0x01, resume: 0x02, welcome: 0x81, reject: 0x82 } as const;
const TICKET_BYTES = 16;
const RESUME_TOKEN_BYTES = 16;
const WELCOME_NONCE_OFFSET = 24;
const WELCOME_MIN_BYTES = 32;
const MAX_RESUME_ATTEMPTS = 5;

const CloseCode = { normal: 1000, policy: 1008, internalError: 1011, tryAgainLater: 1013, blockClosed: 4000 } as const;
const FATAL_CLOSE_CODES = new Set<number>([CloseCode.policy, CloseCode.internalError, CloseCode.tryAgainLater]);

export type RexMessage =
  | { type: "resize"; cols: number; rows: number; cell_width_px?: number; cell_height_px?: number; owner?: string | null }
  | { type: "theme"; foreground?: string; background?: string; cursor?: string; palette?: string[]; scheme?: string }
  | { type: "child_exited"; exit_code: number }
  | { type: string; [key: string]: unknown };

const ESC = 0x1b;
const STRING_TERMINATOR_FINAL = 0x5c;
const REX_APC_PREFIX = [ESC, 0x5f, ...new TextEncoder().encode("rex1;")];
const MAX_APC_BYTES = 256 * 1024;

export class ApcFilter {
  #held: number[] = [];
  #insideApc = false;
  #apcBody: number[] = [];

  constructor(
    private readonly nonce: string,
    private readonly onOutput: (bytes: Uint8Array) => void,
    private readonly onMessage: (message: RexMessage) => void,
  ) {}

  push(chunk: Uint8Array): void {
    const output: number[] = [];
    const bytes = this.#held.length ? Uint8Array.from([...this.#held, ...chunk]) : chunk;
    this.#held = [];
    let i = 0;
    while (i < bytes.length) {
      if (this.#insideApc) {
        const byte = bytes[i]!;
        if (byte === ESC && i + 1 >= bytes.length) {
          this.#held = [ESC];
          break;
        }
        if (byte === ESC && bytes[i + 1] === STRING_TERMINATOR_FINAL) {
          if (output.length) this.onOutput(Uint8Array.from(output.splice(0)));
          this.#finishApc(output);
          i += 2;
          continue;
        }
        this.#apcBody.push(byte);
        if (this.#apcBody.length >= MAX_APC_BYTES) {
          this.#insideApc = false;
          output.push(...REX_APC_PREFIX, ...this.#apcBody.splice(0));
        }
        i++;
        continue;
      }
      const nextEsc = bytes.indexOf(ESC, i);
      const plainEnd = nextEsc < 0 ? bytes.length : nextEsc;
      for (let k = i; k < plainEnd; k++) output.push(bytes[k]!);
      i = plainEnd;
      if (i >= bytes.length) break;

      const matched = matchingPrefixLength(bytes, i);
      if (matched === REX_APC_PREFIX.length) {
        this.#insideApc = true;
        this.#apcBody = [];
        i += matched;
      } else if (i + matched >= bytes.length) {
        this.#held = [...bytes.subarray(i)];
        break;
      } else {
        output.push(bytes[i++]!);
      }
    }
    if (output.length) this.onOutput(Uint8Array.from(output));
  }

  #finishApc(output: number[]) {
    this.#insideApc = false;
    const body = new TextDecoder().decode(Uint8Array.from(this.#apcBody));
    const separator = body.indexOf(";");
    const nonce = separator >= 0 ? body.slice(0, separator) : "";
    const message = nonce === this.nonce ? parseJson(body.slice(separator + 1)) : null;
    if (message) return this.onMessage(message);
    output.push(...REX_APC_PREFIX, ...this.#apcBody, ESC, STRING_TERMINATOR_FINAL);
  }
}

function matchingPrefixLength(bytes: Uint8Array, at: number) {
  let length = 0;
  while (length < REX_APC_PREFIX.length && at + length < bytes.length && bytes[at + length] === REX_APC_PREFIX[length]) length++;
  return length;
}

export type StreamEnd = "closed" | "block_closed" | "failed";

export type DataStreamHandlers = {
  onBytes(bytes: Uint8Array, nonce: string): void;
  onEnd(reason: StreamEnd, detail: string): void;
};

export class DataStream {
  #ws: WebSocket | null = null;
  #bytesReceived = 0n;
  #resumeToken: Uint8Array | null = null;
  #nonce: string | null = null;
  #ended = false;
  #resumeAttempt = 0;
  #resumeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly url: string,
    private readonly handlers: DataStreamHandlers,
    private readonly makeSocket: SocketFactory = browserSocket,
  ) {}

  open(ticket: string) {
    const hello = new Uint8Array(1 + TICKET_BYTES);
    hello[0] = DataFrame.hello;
    hello.set(Uint8Array.fromBase64(ticket, { alphabet: "base64url" }).subarray(0, TICKET_BYTES), 1);
    this.#connect(hello);
  }

  #connect(handshake: Uint8Array<ArrayBuffer>) {
    clearTimeout(this.#resumeTimer);
    this.#resumeTimer = undefined;
    const ws = this.makeSocket(this.url, "rex.data.terminal.v1");
    ws.binaryType = "arraybuffer";
    this.#ws = ws;
    let welcomed = false;
    ws.onopen = () => ws.send(handshake);
    ws.onmessage = ({ data }) => {
      const bytes = new Uint8Array(data as ArrayBuffer);
      if (welcomed) {
        this.#bytesReceived += BigInt(bytes.length);
        this.handlers.onBytes(bytes, this.#nonce!);
      } else if (bytes[0] === DataFrame.welcome && bytes.length >= WELCOME_MIN_BYTES) {
        welcomed = true;
        this.#acceptWelcome(bytes);
      } else if (bytes[0] === DataFrame.reject) {
        this.#end("failed", `rejected (${bytes[1]})`);
      }
    };
    ws.onclose = ({ code, reason }) => {
      if (this.#ws !== ws) return;
      this.#ws = null;
      if (this.#ended) return;
      if (code === CloseCode.blockClosed) this.#end("block_closed", "block closed");
      else if (code === CloseCode.normal) this.#end("closed", "stream ended");
      else if (FATAL_CLOSE_CODES.has(code)) this.#end("failed", reason || String(code));
      else this.#resume();
    };
  }

  #acceptWelcome(welcome: Uint8Array) {
    this.#resumeAttempt = 0;
    this.#resumeToken = welcome.slice(1, 1 + RESUME_TOKEN_BYTES);
    this.#nonce = new DataView(welcome.buffer, welcome.byteOffset).getBigUint64(WELCOME_NONCE_OFFSET, true).toString();
  }

  #resume() {
    if (!this.#resumeToken || this.#resumeAttempt > MAX_RESUME_ATTEMPTS) return this.#end("failed", "connection lost");
    const token = this.#resumeToken;
    clearTimeout(this.#resumeTimer);
    this.#resumeTimer = setTimeout(
      () => {
        this.#resumeTimer = undefined;
        if (this.#ended || this.#ws) return;
        const resume = new Uint8Array(1 + RESUME_TOKEN_BYTES + 8);
        resume[0] = DataFrame.resume;
        resume.set(token, 1);
        new DataView(resume.buffer).setBigUint64(1 + RESUME_TOKEN_BYTES, this.#bytesReceived, true);
        this.#connect(resume);
      },
      backoff(this.#resumeAttempt++, 300, 5000),
    );
  }

  poke() {
    if (this.#ws || this.#ended || !this.#resumeToken) return;
    clearTimeout(this.#resumeTimer);
    this.#resumeTimer = undefined;
    this.#resumeAttempt = 0;
    this.#resume();
  }

  restart() {
    if (this.#ended || !this.#resumeToken) return;
    const ws = this.#ws;
    this.#ws = null;
    ws?.close();
    this.#resumeAttempt = 0;
    this.#resume();
  }

  #end(reason: StreamEnd, detail: string) {
    if (this.#ended) return;
    this.close();
    this.handlers.onEnd(reason, detail);
  }

  close() {
    this.#ended = true;
    clearTimeout(this.#resumeTimer);
    this.#resumeTimer = undefined;
    this.#ws?.close(CloseCode.normal);
    this.#ws = null;
  }
}
