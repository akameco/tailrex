import type { ServerWebSocket, WebSocketHandler } from "bun";

export const RELAY_PATHS = ["/api/control", "/api/data"] as const;
export type RelayPath = (typeof RELAY_PATHS)[number];
export type RelayData = { path: RelayPath; protocol: string; who: string };

type Frame = string | Uint8Array<ArrayBuffer>;
type BunClientWebSocket = WebSocket & { terminate(): void };

const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_QUEUED_FRAMES = 256;
const MAX_QUEUED_BYTES = MAX_FRAME_BYTES;
const NORMAL_CLOSURE = 1000;
const NO_STATUS_RECEIVED = 1005;
const ABNORMAL_CLOSURE = 1006;
const POLICY_VIOLATION = 1008;
const RESUMABLE_DROP = 4006;
const CODES_FORBIDDEN_IN_CLOSE_FRAMES = new Set([NO_STATUS_RECEIVED, ABNORMAL_CLOSURE]);

export const clientCloseCode = (upstreamCode: number) =>
  CODES_FORBIDDEN_IN_CLOSE_FRAMES.has(upstreamCode) ? RESUMABLE_DROP : upstreamCode;

export const firstProtocol = (header: string | null) => (header ?? "").split(",")[0]!.trim();

class Relay {
  #waitingForOpen: Frame[] = [];
  #queuedBytes = 0;

  constructor(
    readonly client: ServerWebSocket<RelayData>,
    readonly upstream: BunClientWebSocket,
  ) {
    upstream.binaryType = "arraybuffer";
    upstream.addEventListener("open", () => this.#flush(), { once: true });
    upstream.addEventListener("message", (event) => this.#toClient(event.data));
    upstream.addEventListener("close", (event) => this.#closeClient(clientCloseCode(event.code), event.reason));
    upstream.addEventListener("error", () => {});
  }

  toUpstream(frame: Frame) {
    if (this.upstream.readyState === WebSocket.OPEN) {
      this.upstream.send(frame);
      return;
    }
    if (this.upstream.readyState !== WebSocket.CONNECTING) return;
    const frameBytes = typeof frame === "string" ? Buffer.byteLength(frame) : frame.byteLength;
    if (this.#waitingForOpen.length >= MAX_QUEUED_FRAMES || this.#queuedBytes + frameBytes > MAX_QUEUED_BYTES) {
      this.#waitingForOpen = [];
      this.#queuedBytes = 0;
      this.dropKeepingResumable();
      this.#closeClient(POLICY_VIOLATION, "queue overflow");
      return;
    }
    this.#waitingForOpen.push(frame);
    this.#queuedBytes += frameBytes;
  }

  endSession() {
    if (this.upstream.readyState === WebSocket.OPEN) this.upstream.close(NORMAL_CLOSURE);
    else this.upstream.terminate();
  }

  dropKeepingResumable() {
    this.upstream.terminate();
  }

  #flush() {
    for (const frame of this.#waitingForOpen) this.upstream.send(frame);
    this.#waitingForOpen = [];
    this.#queuedBytes = 0;
  }

  #toClient(data: string | ArrayBuffer) {
    if (this.client.readyState !== WebSocket.OPEN) return;
    if (typeof data === "string") this.client.sendText(data);
    else this.client.sendBinary(new Uint8Array(data));
  }

  #closeClient(code: number, reason: string) {
    try {
      this.client.close(code, reason);
    } catch {
      this.client.terminate();
    }
  }
}

export function relayTo(upstreamUrl: (path: RelayPath) => string): WebSocketHandler<RelayData> {
  const relays = new WeakMap<ServerWebSocket<RelayData>, Relay>();
  return {
    maxPayloadLength: MAX_FRAME_BYTES,
    open(client) {
      const { path, protocol } = client.data;
      const upstream = new WebSocket(upstreamUrl(path), protocol ? [protocol] : []) as BunClientWebSocket;
      relays.set(client, new Relay(client, upstream));
    },
    message(client, message) {
      relays.get(client)?.toUpstream(typeof message === "string" ? message : new Uint8Array(message));
    },
    close(client, code) {
      const relay = relays.get(client);
      relays.delete(client);
      if (code === NORMAL_CLOSURE) relay?.endSession();
      else relay?.dropKeepingResumable();
    },
  };
}
