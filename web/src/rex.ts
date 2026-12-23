export const API_REVISION = 64;
export const API_MIN_REVISION = 31;

export type RexError = { code: string; message: string; status?: number };

export class RexRequestError extends Error {
  readonly code: string;
  constructor({ code, message }: RexError) {
    super(message);
    this.code = code;
  }
}

export type RexEvent = { type: string; payload: unknown };
export type SessionEvent = { session_id: string; event: RexEvent };
export type BlockMethodResult = Record<string, unknown>;
export type SessionCreated = { session_id: string };
export type WindowCreated = { window_id: string };
export type BlocksCreated = { block_ids?: string[]; block_id: string };
export type DataTicket = { ticket: string };
type FocusedWindow = { focused_block_id?: string };
export type AttachedSession = {
  view?: { windows?: FocusedWindow[] };
  windows?: FocusedWindow[];
};

type ControlMessage =
  | {
      type: "welcome";
      api_revision?: number;
      api_server_revision?: number;
      api_min_revision?: number;
      features?: string[] | null;
      client?: { id?: string; reconnect_token?: string; resumed?: boolean };
    }
  | { type: "response"; id: string; error?: RexError; payload?: unknown }
  | { type: "event"; payload: RexEvent };
export type ControlState = "connecting" | "open" | "closed";
export type SocketFactory = (url: string, protocol: string) => WebSocket;

const browserSocket: SocketFactory = (url, protocol) =>
  new WebSocket(url, protocol);
const backoff = (attempt: number, base: number, max: number) =>
  Math.min(max, base * 2 ** attempt);

type ClientInfo = { name: string; version: string; platform: string };
type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

const PROBE_METHOD = "session.list";
const PROBE_TIMEOUT_MS = 4000;
const CONNECTING_PATIENCE = 3;

export class RexControl {
  state: ControlState = "closed";
  clientId: string | null = null;
  negotiatedApiRevision = 0;
  serverApiRevision = 0;
  serverFeatures: ReadonlySet<string> = new Set();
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
      for (const { reject } of this.#pending.values())
        reject(new Error("connection closed"));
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
          api_min_revision: API_MIN_REVISION,
          client: { kind: "app", ...this.client },
          ...(this.#reconnectToken && {
            reconnect_token: this.#reconnectToken,
          }),
        }),
      );

    ws.onmessage = ({ data }) => {
      this.#heardAt = Date.now();
      this.#stopProbe();
      const message = parseJson(String(data)) as ControlMessage | null;
      if (message?.type === "welcome") {
        welcomed = true;
        this.#reconnectAttempt = 0;
        this.#reconnectToken = message.client?.reconnect_token ?? null;
        this.clientId = message.client?.id ?? null;
        this.negotiatedApiRevision =
          typeof message.api_revision === "number" ? message.api_revision : 0;
        this.serverApiRevision =
          typeof message.api_server_revision === "number"
            ? message.api_server_revision
            : this.negotiatedApiRevision;
        this.serverFeatures = new Set(
          Array.isArray(message.features) ? message.features : [],
        );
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
    if (
      !ws ||
      this.#stopped ||
      this.#probeTimer ||
      Date.now() - this.#heardAt < quietForMs
    )
      return;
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
    this.#abandon = null;
    for (const { reject } of this.#pending.values())
      reject(new Error("connection closed"));
    this.#pending.clear();
    const ws = this.#ws;
    this.#ws = null;
    if (this.state !== "closed") this.#setState("closed");
    ws?.close(1000);
  }

  call<T = unknown>(method: string, payload?: unknown): Promise<T> {
    const ws = this.#ws;
    if (!ws || this.state !== "open")
      return Promise.reject(new Error("not connected"));
    const id = String(this.#nextRequestId++);
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    this.#pending.set(id, { resolve, reject });
    ws.send(
      JSON.stringify({
        type: "request",
        id,
        method,
        ...(payload !== undefined && { payload }),
      }),
    );
    return promise as Promise<T>;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const DataFrame = {
  hello: 0x01,
  resume: 0x02,
  welcome: 0x81,
  reject: 0x82,
} as const;
const TICKET_BYTES = 16;
const RESUME_TOKEN_BYTES = 16;
const WELCOME_NONCE_OFFSET = 24;
const WELCOME_MIN_BYTES = 32;
const MAX_RESUME_ATTEMPTS = 5;

const CloseCode = {
  normal: 1000,
  policy: 1008,
  internalError: 1011,
  tryAgainLater: 1013,
  blockClosed: 4000,
} as const;
const FATAL_CLOSE_CODES = new Set<number>([
  CloseCode.policy,
  CloseCode.internalError,
  CloseCode.tryAgainLater,
]);

export type RexMessage =
  | {
      type: "resize";
      cols: number;
      rows: number;
      cell_width_px?: number;
      cell_height_px?: number;
      owner?: string | null;
    }
  | {
      type: "theme";
      foreground?: string;
      background?: string;
      cursor?: string;
      palette?: string[];
      scheme?: string;
    }
  | { type: "child_exited"; exit_code: number }
  | { type: string; [key: string]: unknown };

const ESC = 0x1b;
const STRING_TERMINATOR_FINAL = 0x5c;
const REX_APC_PREFIX = Uint8Array.from([
  ESC,
  0x5f,
  ...new TextEncoder().encode("rex1;"),
]);
const STRING_TERMINATOR = Uint8Array.of(ESC, STRING_TERMINATOR_FINAL);
const EMPTY_BYTES = new Uint8Array(0);
const MAX_APC_BYTES = 256 * 1024;
const utf8Decoder = new TextDecoder();

function concatBytes(
  chunks: readonly Uint8Array[],
  totalBytes: number,
): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function buildTicketHello(ticket: string): Uint8Array<ArrayBuffer> {
  const hello = new Uint8Array(1 + TICKET_BYTES);
  hello[0] = DataFrame.hello;
  hello.set(
    Uint8Array.fromBase64(ticket, { alphabet: "base64url" }).subarray(
      0,
      TICKET_BYTES,
    ),
    1,
  );
  return hello;
}

export class ApcFilter {
  #held: Uint8Array = EMPTY_BYTES;
  #insideApc = false;
  #apcChunks: Uint8Array[] = [];
  #apcBytes = 0;

  constructor(
    private readonly nonce: string,
    private readonly onOutput: (bytes: Uint8Array) => void,
    private readonly onMessage: (message: RexMessage) => void,
  ) {}

  push(chunk: Uint8Array): void {
    if (!chunk.length) return;
    if (
      this.#held.length === 0 &&
      !this.#insideApc &&
      chunk.indexOf(ESC) === -1
    ) {
      this.onOutput(chunk);
      return;
    }

    const bytes = this.#held.length
      ? concatBytes([this.#held, chunk], this.#held.length + chunk.length)
      : chunk;
    this.#held = EMPTY_BYTES;
    const outputChunks: Uint8Array[] = [];
    let outputBytes = 0;
    const emitPlain = (slice: Uint8Array) => {
      if (!slice.length) return;
      outputChunks.push(slice);
      outputBytes += slice.length;
    };
    const flushOutput = () => {
      if (!outputBytes) return;
      this.onOutput(concatBytes(outputChunks, outputBytes));
      outputChunks.length = 0;
      outputBytes = 0;
    };

    let i = 0;
    while (i < bytes.length) {
      if (this.#insideApc) {
        const nextEsc = bytes.indexOf(ESC, i);
        if (nextEsc < 0) {
          const tail = bytes.subarray(i);
          this.#apcChunks.push(tail);
          this.#apcBytes += tail.length;
          if (this.#apcBytes >= MAX_APC_BYTES) {
            this.#insideApc = false;
            emitPlain(REX_APC_PREFIX);
            for (const c of this.#apcChunks) emitPlain(c);
            this.#apcChunks = [];
            this.#apcBytes = 0;
          }
          break;
        }
        if (nextEsc > i) {
          const seg = bytes.subarray(i, nextEsc);
          this.#apcChunks.push(seg);
          this.#apcBytes += seg.length;
          i = nextEsc;
          if (this.#apcBytes >= MAX_APC_BYTES) {
            this.#insideApc = false;
            emitPlain(REX_APC_PREFIX);
            for (const c of this.#apcChunks) emitPlain(c);
            this.#apcChunks = [];
            this.#apcBytes = 0;
            continue;
          }
        }
        if (i + 1 >= bytes.length) {
          this.#held = Uint8Array.of(ESC);
          break;
        }
        if (bytes[i + 1] === STRING_TERMINATOR_FINAL) {
          flushOutput();
          const bodyBytes = concatBytes(this.#apcChunks, this.#apcBytes);
          this.#insideApc = false;
          this.#apcChunks = [];
          this.#apcBytes = 0;
          const body = utf8Decoder.decode(bodyBytes);
          const separator = body.indexOf(";");
          const nonce = separator >= 0 ? body.slice(0, separator) : "";
          const message =
            nonce === this.nonce
              ? (parseJson(body.slice(separator + 1)) as RexMessage | null)
              : null;
          if (message) {
            this.onMessage(message);
          } else {
            emitPlain(REX_APC_PREFIX);
            emitPlain(bodyBytes);
            emitPlain(STRING_TERMINATOR);
          }
          i += 2;
          continue;
        }
        const escSlice = bytes.subarray(i, i + 1);
        this.#apcChunks.push(escSlice);
        this.#apcBytes += 1;
        if (this.#apcBytes >= MAX_APC_BYTES) {
          this.#insideApc = false;
          emitPlain(REX_APC_PREFIX);
          for (const c of this.#apcChunks) emitPlain(c);
          this.#apcChunks = [];
          this.#apcBytes = 0;
        }
        i++;
        continue;
      }

      const nextEsc = bytes.indexOf(ESC, i);
      const plainEnd = nextEsc < 0 ? bytes.length : nextEsc;
      emitPlain(bytes.subarray(i, plainEnd));
      i = plainEnd;
      if (i >= bytes.length) break;

      const matched = matchingPrefixLength(bytes, i);
      if (matched === REX_APC_PREFIX.length) {
        this.#insideApc = true;
        this.#apcChunks = [];
        this.#apcBytes = 0;
        i += matched;
      } else if (i + matched >= bytes.length) {
        this.#held = bytes.slice(i);
        break;
      } else {
        emitPlain(bytes.subarray(i, i + 1));
        i++;
      }
    }
    flushOutput();
  }
}

function matchingPrefixLength(bytes: Uint8Array, at: number) {
  let length = 0;
  while (
    length < REX_APC_PREFIX.length &&
    at + length < bytes.length &&
    bytes[at + length] === REX_APC_PREFIX[length]
  )
    length++;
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
    this.#connect(buildTicketHello(ticket));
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
      } else if (
        bytes[0] === DataFrame.welcome &&
        bytes.length >= WELCOME_MIN_BYTES
      ) {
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
      if (code === CloseCode.blockClosed)
        this.#end("block_closed", "block closed");
      else if (code === CloseCode.normal) this.#end("closed", "stream ended");
      else if (FATAL_CLOSE_CODES.has(code))
        this.#end("failed", reason || String(code));
      else this.#resume();
    };
  }

  #acceptWelcome(welcome: Uint8Array) {
    this.#resumeAttempt = 0;
    this.#resumeToken = welcome.slice(1, 1 + RESUME_TOKEN_BYTES);
    this.#nonce = new DataView(welcome.buffer, welcome.byteOffset)
      .getBigUint64(WELCOME_NONCE_OFFSET, true)
      .toString();
  }

  #resume() {
    if (!this.#resumeToken || this.#resumeAttempt > MAX_RESUME_ATTEMPTS)
      return this.#end("failed", "connection lost");
    const token = this.#resumeToken;
    clearTimeout(this.#resumeTimer);
    this.#resumeTimer = setTimeout(
      () => {
        this.#resumeTimer = undefined;
        if (this.#ended || this.#ws) return;
        const resume = new Uint8Array(1 + RESUME_TOKEN_BYTES + 8);
        resume[0] = DataFrame.resume;
        resume.set(token, 1);
        new DataView(resume.buffer).setBigUint64(
          1 + RESUME_TOKEN_BYTES,
          this.#bytesReceived,
          true,
        );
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
