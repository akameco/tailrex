import type { ServerWebSocket, WebSocketHandler } from "bun";
import { isValidTcpPort, type ActivePortTarget } from "../web/src/core/ports";
import { createGuards } from "./access";
import { NO_STORE, badRequest, jsonResponse } from "./http";
import { clientCloseCode } from "./relay";

export const DEFAULT_PREVIEW_PORT = 7299;
export const DEFAULT_PREVIEW_HTTPS_PORT = 7444;
export const PREVIEW_ENTER_PATH = "/__rex-web-preview/enter";

export type PreviewTarget = {
  port: number;
  connectHost: string;
  blockId: string;
  generation: number;
};

export type PreviewRelayData = {
  targetUrl: string;
  hostHeader: string;
  originHeader: string;
  protocols: string[];
  who: string;
};

export type SelectPortResult =
  | { ok: true; port: number; url: string; generation: number }
  | { ok: false; status: 400 | 404; message: string };

export type PreviewService = {
  readonly port: number;
  readonly current: PreviewTarget | null;
  selectPort(input: { port: unknown; blockId?: unknown; sessionId?: unknown }, req: Request): Promise<SelectPortResult>;
  stop(): void;
};

export type PreviewServiceDeps = {
  hostname: string;
  previewPort: number;
  previewHttpsPort: number;
  excludedPorts: ReadonlySet<number>;
  allowedLogins: ReadonlySet<string>;
  findListeningPort: (port: number, preferredBlockId?: string) => ActivePortTarget | null;
  refreshPorts: (sessionId?: string) => Promise<void>;
};

type Frame = string | Uint8Array<ArrayBuffer>;
type BunClientWebSocket = WebSocket & { terminate(): void };
type BunWebSocketConstructor = new (
  url: string,
  options?: { protocols?: string[]; headers?: Record<string, string> },
) => BunClientWebSocket;

const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_QUEUED_FRAMES = 256;
const MAX_QUEUED_BYTES = MAX_FRAME_BYTES;
const NORMAL_CLOSURE = 1000;
const POLICY_VIOLATION = 1008;
const GOING_AWAY = 1001;

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function isHttpsRequest(req: Request): boolean {
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwardedProto === "https") return true;
  if (req.headers.has("tailscale-user-login")) return true;
  return URL.parse(req.url)?.protocol === "https:";
}

function hostNameFromHeader(hostHeader: string | null): string {
  if (!hostHeader) return "127.0.0.1";
  const parsed = URL.parse(`http://${hostHeader}`);
  if (!parsed || !parsed.hostname) return "127.0.0.1";
  if (parsed.hostname.includes(":") && !parsed.hostname.startsWith("[")) {
    return `[${parsed.hostname}]`;
  }
  return parsed.hostname;
}

export function resolvePreviewUrl(
  req: Request,
  options: { previewPort: number; previewHttpsPort: number; path?: string },
): string {
  const host = hostNameFromHeader(req.headers.get("host") ?? URL.parse(req.url)?.host ?? null);
  const path = options.path ?? "/";
  if (isHttpsRequest(req)) {
    return `https://${host}:${options.previewHttpsPort}${path}`;
  }
  return `http://${host}:${options.previewPort}${path}`;
}

function previewOriginOf(req: Request): string {
  const proto = isHttpsRequest(req) ? "https:" : "http:";
  const host = req.headers.get("host") ?? URL.parse(req.url)?.host ?? "127.0.0.1";
  return `${proto}//${host}`;
}

function connectionTokenHeaders(headers: Headers): Set<string> {
  const tokens = new Set<string>();
  const raw = headers.get("connection");
  if (!raw) return tokens;
  for (const part of raw.split(",")) {
    const token = part.trim().toLowerCase();
    if (token) tokens.add(token);
  }
  return tokens;
}

export function rewriteUpstreamRequestHeaders(incoming: Headers, port: number, previewOrigin: string): Headers {
  const out = new Headers();
  const connectionTokens = connectionTokenHeaders(incoming);
  const upstreamOrigin = `http://localhost:${port}`;

  incoming.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || connectionTokens.has(lower)) return;
    if (lower.startsWith("tailscale-")) return;
    if (lower === "accept-encoding" || lower === "host") return;
    if (lower === "origin") {
      out.set("origin", value === previewOrigin ? upstreamOrigin : value);
      return;
    }
    if (lower === "referer") {
      if (
        value === previewOrigin ||
        value.startsWith(`${previewOrigin}/`) ||
        value.startsWith(`${previewOrigin}?`) ||
        value.startsWith(`${previewOrigin}#`)
      ) {
        out.set("referer", `${upstreamOrigin}${value.slice(previewOrigin.length)}`);
      } else {
        out.set("referer", value);
      }
      return;
    }
    out.append(key, value);
  });

  out.set("host", `localhost:${port}`);
  return out;
}

function rewriteLocationHeader(location: string, port: number, previewOrigin: string): string {
  const prefixes = [`http://localhost:${port}`, `http://127.0.0.1:${port}`, `http://[::1]:${port}`];
  for (const prefix of prefixes) {
    if (location === prefix) return `${previewOrigin}/`;
    if (
      location.startsWith(`${prefix}/`) ||
      location.startsWith(`${prefix}?`) ||
      location.startsWith(`${prefix}#`)
    ) {
      return `${previewOrigin}${location.slice(prefix.length)}`;
    }
  }
  return location;
}

function stripLocalhostCookieDomain(cookie: string): string {
  return cookie.replace(/;\s*domain=\.?((?:localhost)|(?:127\.0\.0\.1))(?=\s*;|\s*$)/gi, "");
}

export function rewriteDownstreamResponseHeaders(upstream: Headers, port: number, previewOrigin: string): Headers {
  const out = new Headers();
  const connectionTokens = connectionTokenHeaders(upstream);

  upstream.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || connectionTokens.has(lower)) return;
    if (lower === "content-encoding" || lower === "content-length" || lower === "set-cookie") return;
    if (lower === "location") {
      out.set("location", rewriteLocationHeader(value, port, previewOrigin));
      return;
    }
    out.append(key, value);
  });

  for (const cookie of upstream.getSetCookie()) {
    out.append("set-cookie", stripLocalhostCookieDomain(cookie));
  }
  out.set("x-robots-tag", "noindex");
  return out;
}

function htmlPage(status: number, title: string, ja: string, en: string): Response {
  const html = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style>
  body { margin: 0; min-height: 100svh; display: grid; place-items: center; background: #16171d; color: #e6e8ef; font: 15px/1.6 system-ui, -apple-system, sans-serif; padding: 24px; }
  main { max-width: 420px; background: #1e2029; border-radius: 14px; padding: 22px 24px; box-shadow: 0 12px 32px rgb(0 0 0 / 0.35); }
  h1 { margin: 0 0 8px; font-size: 17px; }
  p { margin: 6px 0; color: #b6bccb; }
</style>
</head>
<body>
<main>
  <h1>${title}</h1>
  <p>${ja}</p>
  <p>${en}</p>
</main>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "x-robots-tag": "noindex",
      ...NO_STORE,
    },
  });
}

class PreviewWebSocketRelay {
  #waitingForOpen: Frame[] = [];
  #queuedBytes = 0;

  constructor(
    readonly client: ServerWebSocket<PreviewRelayData>,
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
      this.upstream.terminate();
      this.#closeClient(POLICY_VIOLATION, "queue overflow");
      return;
    }
    this.#waitingForOpen.push(frame);
    this.#queuedBytes += frameBytes;
  }

  close(code: number) {
    if (code === NORMAL_CLOSURE || code === GOING_AWAY) {
      if (this.upstream.readyState === WebSocket.OPEN) this.upstream.close(code);
      else this.upstream.terminate();
    } else {
      this.upstream.terminate();
    }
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

function previewWebSocketHandler(): WebSocketHandler<PreviewRelayData> {
  const relays = new WeakMap<ServerWebSocket<PreviewRelayData>, PreviewWebSocketRelay>();
  const WsClient = WebSocket as unknown as BunWebSocketConstructor;
  return {
    maxPayloadLength: MAX_FRAME_BYTES,
    open(client) {
      const { targetUrl, hostHeader, originHeader, protocols } = client.data;
      const upstream = new WsClient(targetUrl, {
        ...(protocols.length ? { protocols } : {}),
        headers: {
          Host: hostHeader,
          Origin: originHeader,
        },
      });
      relays.set(client, new PreviewWebSocketRelay(client, upstream));
    },
    message(client, message) {
      relays.get(client)?.toUpstream(typeof message === "string" ? message : new Uint8Array(message));
    },
    close(client, code) {
      const relay = relays.get(client);
      relays.delete(client);
      relay?.close(code);
    },
  };
}

function parseRequestedProtocols(header: string | null): string[] {
  if (!header) return [];
  return header
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function createPreviewService(deps: PreviewServiceDeps): PreviewService {
  const { authorized } = createGuards(deps.allowedLogins);
  let current: PreviewTarget | null = null;
  let generation = 0;

  const handleRequest = authorized(async (req, who, server: Bun.Server<PreviewRelayData>) => {
    const url = new URL(req.url);

    if (url.pathname === PREVIEW_ENTER_PATH && req.method === "GET") {
      if (!current) {
        return htmlPage(
          404,
          "Rex Preview",
          "プレビューするポートが選択されていません。rex-web からポートを選んでください。",
          "No preview port is selected. Choose a port from rex-web.",
        );
      }
      const headers = new Headers({
        location: "/",
        ...NO_STORE,
      });
      if (url.searchParams.get("gen") === String(current.generation) && isHttpsRequest(req)) {
        headers.set("clear-site-data", '"cache", "cookies", "storage"');
      }
      return new Response(null, { status: 302, headers });
    }

    if (!current) {
      return htmlPage(
        404,
        "Rex Preview",
        "プレビューするポートが選択されていません。rex-web からポートを選んでください。",
        "No preview port is selected. Choose a port from rex-web.",
      );
    }

    const live = deps.findListeningPort(current.port, current.blockId);
    if (!live || deps.excludedPorts.has(live.port)) {
      return htmlPage(
        502,
        `Rex Preview (:${current.port})`,
        `ポート :${current.port} の開発サーバーは停止しました。rex-web に戻って再選択してください。`,
        `The server on port :${current.port} is no longer listening. Return to rex-web to pick another port.`,
      );
    }

    if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const protocols = parseRequestedProtocols(req.headers.get("sec-websocket-protocol"));
      const targetUrl = `ws://${live.connectHost}:${live.port}${url.pathname}${url.search}`;
      const upgraded = server.upgrade(req, {
        data: {
          targetUrl,
          hostHeader: `localhost:${live.port}`,
          originHeader: `http://localhost:${live.port}`,
          protocols,
          who,
        },
        headers: protocols.length ? { "Sec-WebSocket-Protocol": protocols[0]! } : {},
      });
      return upgraded ? undefined : badRequest("expected a WebSocket");
    }

    const previewOrigin = previewOriginOf(req);
    const upstreamUrl = `http://${live.connectHost}:${live.port}${url.pathname}${url.search}`;
    const headers = rewriteUpstreamRequestHeaders(req.headers, live.port, previewOrigin);
    const hasBody = req.method !== "GET" && req.method !== "HEAD";

    try {
      const upstreamResponse = await fetch(upstreamUrl, {
        method: req.method,
        headers,
        body: hasBody ? req.body : undefined,
        redirect: "manual",
      });
      const responseHeaders = rewriteDownstreamResponseHeaders(upstreamResponse.headers, live.port, previewOrigin);
      return new Response(upstreamResponse.body, {
        status: upstreamResponse.status,
        headers: responseHeaders,
      });
    } catch {
      return htmlPage(
        502,
        `Rex Preview (:${live.port})`,
        `ポート :${live.port} のサーバーに接続できませんでした。`,
        `Could not reach the server on port :${live.port}.`,
      );
    }
  });

  const server = Bun.serve<PreviewRelayData>({
    hostname: deps.hostname,
    port: deps.previewPort,
    fetch: handleRequest,
    websocket: previewWebSocketHandler(),
  });

  const effectivePort = server.port ?? deps.previewPort;

  return {
    get port() {
      return effectivePort;
    },
    get current() {
      return current;
    },
    async selectPort(input, req) {
      const port = input.port;
      if (!isValidTcpPort(port) || deps.excludedPorts.has(port)) {
        return { ok: false, status: 400, message: "invalid port" };
      }
      const preferredBlockId = typeof input.blockId === "string" && input.blockId ? input.blockId : undefined;
      const sessionId = typeof input.sessionId === "string" && input.sessionId ? input.sessionId : undefined;

      let target = deps.findListeningPort(port, preferredBlockId);
      if (!target) {
        await deps.refreshPorts(sessionId);
        target = deps.findListeningPort(port, preferredBlockId);
      }
      if (!target || deps.excludedPorts.has(target.port)) {
        return { ok: false, status: 404, message: "port is not listening in Rex" };
      }

      const switched = !current || current.port !== target.port || current.connectHost !== target.connectHost;
      if (switched) generation += 1;
      current = {
        port: target.port,
        connectHost: target.connectHost,
        blockId: target.blockId,
        generation,
      };

      const path = switched ? `${PREVIEW_ENTER_PATH}?gen=${generation}` : "/";
      const url = resolvePreviewUrl(req, {
        previewPort: effectivePort,
        previewHttpsPort: deps.previewHttpsPort,
        path,
      });
      return { ok: true, port: target.port, url, generation };
    },
    stop() {
      void server.stop(true);
    },
  };
}

export function startPreviewServer(deps: PreviewServiceDeps): PreviewService | null {
  try {
    return createPreviewService(deps);
  } catch (error) {
    console.error(`preview server disabled (port ${deps.previewPort}): ${error}`);
    return null;
  }
}
