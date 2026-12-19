import type { ServerWebSocket, WebSocketHandler } from "bun";
import {
  MAX_RELAY_FRAME_BYTES,
  WS_CLOSE_NORMAL,
  WsRelay,
  clientCloseCode,
  createUpstreamWebSocket,
  firstProtocol,
} from "./ws-relay";

export { clientCloseCode, firstProtocol };

export const RELAY_PATHS = ["/api/control", "/api/data"] as const;
export type RelayPath = (typeof RELAY_PATHS)[number];
export type RelayData = { path: RelayPath; protocol: string; who: string };

export function relayTo(
  upstreamUrl: (path: RelayPath) => string,
): WebSocketHandler<RelayData> {
  const relays = new WeakMap<ServerWebSocket<RelayData>, WsRelay<RelayData>>();
  return {
    maxPayloadLength: MAX_RELAY_FRAME_BYTES,
    closeOnBackpressureLimit: true,
    perMessageDeflate: { compress: "shared", decompress: "shared" },
    open(client) {
      const { path, protocol } = client.data;
      const upstream = createUpstreamWebSocket(
        upstreamUrl(path),
        protocol ? { protocols: [protocol] } : {},
      );
      relays.set(client, new WsRelay(client, upstream));
    },
    message(client, message) {
      relays.get(client)?.toUpstream(message);
    },
    close(client, code) {
      const relay = relays.get(client);
      relays.delete(client);
      if (code === WS_CLOSE_NORMAL) relay?.closeUpstream(WS_CLOSE_NORMAL);
      else relay?.drop();
    },
  };
}
