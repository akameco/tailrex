import type { ServerWebSocket, WebSocketHandler } from "bun";

export const RELAY_PATHS = ["/api/control", "/api/data"] as const;
export type RelayPath = (typeof RELAY_PATHS)[number];
export type RelayData = { path: RelayPath; protocol: string; who: string };

type Frame = string | Uint8Array<ArrayBuffer>;
type BunClientWebSocket = WebSocket & { terminate(): void };

const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const NORMAL_CLOSURE = 1000;
const NO_STATUS_RECEIVED = 1005;
const ABNORMAL_CLOSURE = 1006;
const RESUMABLE_DROP = 4006;
const CODES_FORBIDDEN_IN_CLOSE_FRAMES = new Set([NO_STATUS_RECEIVED, ABNORMAL_CLOSURE]);

export const clientCloseCode = (upstreamCode: number) =>
  CODES_FORBIDDEN_IN_CLOSE_FRAMES.has(upstreamCode) ? RESUMABLE_DROP : upstreamCode;

export const firstProtocol = (header: string | null) => (header ?? "").split(",")[0]!.trim();

class Relay {
  #waitingForOpen: Frame[] = [];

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
    if (this.upstream.readyState === WebSocket.OPEN) this.upstream.send(frame);
    else this.#waitingForOpen.push(frame);
  }

  endSession() {
    this.upstream.close(NORMAL_CLOSURE);
  }

  dropKeepingResumable() {
    this.upstream.terminate();
  }

  #flush() {
    for (const frame of this.#waitingForOpen) this.upstream.send(frame);
    this.#waitingForOpen = [];
  }

  #toClient(data: string | ArrayBuffer) {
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
