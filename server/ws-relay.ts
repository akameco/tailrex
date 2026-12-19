import type { ServerWebSocket } from "bun";

export const MAX_RELAY_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_QUEUED_FRAMES = 256;
const MAX_QUEUED_BYTES = MAX_RELAY_FRAME_BYTES;

export const WS_CLOSE_NORMAL = 1000;
export const WS_CLOSE_GOING_AWAY = 1001;
const WS_CLOSE_NO_STATUS = 1005;
const WS_CLOSE_ABNORMAL = 1006;
const WS_CLOSE_POLICY_VIOLATION = 1008;
export const WS_CLOSE_RESUMABLE_DROP = 4006;

const CODES_FORBIDDEN_IN_CLOSE_FRAMES = new Set([
  WS_CLOSE_NO_STATUS,
  WS_CLOSE_ABNORMAL,
]);

export const clientCloseCode = (upstreamCode: number) =>
  CODES_FORBIDDEN_IN_CLOSE_FRAMES.has(upstreamCode)
    ? WS_CLOSE_RESUMABLE_DROP
    : upstreamCode;

export const firstProtocol = (header: string | null) =>
  (header ?? "").split(",")[0]!.trim();

export type BunClientWebSocket = WebSocket & { terminate(): void };

export type UpstreamWsOptions = {
  protocols?: string[];
  headers?: Record<string, string>;
  perMessageDeflate?: boolean;
};

export function createUpstreamWebSocket(
  url: string,
  options: UpstreamWsOptions = {},
): BunClientWebSocket {
  const WsClient = WebSocket as unknown as new (
    url: string,
    opts?: UpstreamWsOptions,
  ) => BunClientWebSocket;
  return new WsClient(url, { perMessageDeflate: false, ...options });
}

type QueuedFrame = string | Uint8Array<ArrayBuffer>;
export type IncomingMessage = string | Uint8Array | Buffer;

export class WsRelay<TData> {
  #waitingForOpen: QueuedFrame[] = [];
  #queuedBytes = 0;

  constructor(
    readonly client: ServerWebSocket<TData>,
    readonly upstream: BunClientWebSocket,
    private readonly options: {
      onBackpressureDrop?: () => void;
      onClose?: () => void;
    } = {},
  ) {
    upstream.binaryType = "arraybuffer";
    upstream.addEventListener("open", () => this.#flush(), { once: true });
    upstream.addEventListener("message", (event) => this.#toClient(event.data));
    upstream.addEventListener("close", (event) => {
      this.options.onClose?.();
      this.closeClient(clientCloseCode(event.code), event.reason);
    });
    upstream.addEventListener("error", () => {});
  }

  toUpstream(frame: IncomingMessage) {
    if (this.upstream.readyState === WebSocket.OPEN) {
      this.upstream.send(frame as string | Uint8Array<ArrayBuffer>);
      return;
    }
    if (this.upstream.readyState !== WebSocket.CONNECTING) return;
    const frameBytes =
      typeof frame === "string" ? Buffer.byteLength(frame) : frame.byteLength;
    if (
      this.#waitingForOpen.length >= MAX_QUEUED_FRAMES ||
      this.#queuedBytes + frameBytes > MAX_QUEUED_BYTES
    ) {
      this.#waitingForOpen = [];
      this.#queuedBytes = 0;
      this.drop();
      this.closeClient(WS_CLOSE_POLICY_VIOLATION, "queue overflow");
      return;
    }
    // Copy only when queued across async tick because Bun may reuse the incoming message buffer.
    this.#waitingForOpen.push(
      typeof frame === "string" ? frame : Uint8Array.from(frame),
    );
    this.#queuedBytes += frameBytes;
  }

  closeUpstream(code: number) {
    if (code === WS_CLOSE_NORMAL || code === WS_CLOSE_GOING_AWAY) {
      if (this.upstream.readyState === WebSocket.OPEN)
        this.upstream.close(code);
      else this.upstream.terminate();
    } else {
      this.upstream.terminate();
    }
  }

  drop() {
    this.upstream.terminate();
  }

  #flush() {
    for (const frame of this.#waitingForOpen) this.upstream.send(frame);
    this.#waitingForOpen = [];
    this.#queuedBytes = 0;
  }

  #toClient(data: string | ArrayBuffer) {
    if (this.client.readyState !== WebSocket.OPEN) return;
    const sent =
      typeof data === "string"
        ? this.client.sendText(data)
        : this.client.sendBinary(new Uint8Array(data));
    if (sent === 0) {
      this.options.onBackpressureDrop?.();
      this.drop();
      this.closeClient(WS_CLOSE_RESUMABLE_DROP, "backpressure drop");
    }
  }

  closeClient(code: number, reason: string) {
    try {
      this.client.close(code, reason);
    } catch {
      this.client.terminate();
    }
  }
}
