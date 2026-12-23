import type { ServerWebSocket, WebSocketHandler } from "bun";
import { isValidTcpPort, type ActivePortTarget } from "../web/src/core/ports";
import { createGuards } from "./access";
import { NO_STORE, badRequest, forbidden } from "./http";
import { createPortlessReader, type PortlessSnapshot } from "./portless";
import {
  DEFAULT_PREVIEW_IDLE_PRUNE_MS,
  DEFAULT_PREVIEW_MAX_PORTS,
  chooseHttpsPort,
  loadPortlessPortMap,
  pickEvictionCandidate,
  savePortlessPortMap,
} from "./preview-ports";
import type { TailscaleServeInspection } from "./tailscale";
import {
  MAX_RELAY_FRAME_BYTES,
  WS_CLOSE_GOING_AWAY,
  WsRelay,
  createUpstreamWebSocket,
} from "./ws-relay";

export const DEFAULT_PREVIEW_PORT = 7299;
export const DEFAULT_PREVIEW_HTTPS_PORT = 7444;
export const PREVIEW_ENTER_PATH = "/__tailrex-preview/enter";

export type PreviewTarget = {
  port: number;
  connectHost: string;
  blockId: string;
  generation: number;
};

export type ActivePreviewInfo = {
  port: number;
  httpsPort: number;
  url: string;
  blockId: string;
  portlessHost?: string;
  portlessName?: string;
  generation: number;
};

export type PreviewTailscaleAdapter = {
  inspect(ownedProxyUrl: string): Promise<TailscaleServeInspection | null>;
  publish(httpsPort: number, targetUrl: string): Promise<boolean>;
  unpublish(httpsPort: number): Promise<boolean>;
};

export type PreviewRelayData = {
  slotKey: string;
  targetUrl: string;
  hostHeader: string;
  originHeader: string;
  cookieHeader: string | null;
  protocols: string[];
  who: string;
};

export type SelectPortResult =
  | {
      ok: true;
      port: number;
      httpsPort?: number;
      portlessName?: string;
      url: string;
      generation: number;
    }
  | { ok: false; status: 400 | 404 | 503; message: string };

export type PreviewService = {
  readonly port: number;
  readonly multiPort: boolean;
  readonly current: PreviewTarget | null;
  selectPort(
    input: {
      port: unknown;
      blockId?: unknown;
      sessionId?: unknown;
      path?: unknown;
    },
    req: Request,
  ): Promise<SelectPortResult>;
  listActive(req?: Request): ActivePreviewInfo[];
  closePort(input: {
    httpsPort?: unknown;
    port?: unknown;
  }): Promise<{ ok: boolean; closedHttpsPort?: number }>;
  pruneStoppedRoutes(): Promise<number[]>;
  reconcileTailscaleServe(): Promise<number[]>;
  portlessSnapshot(): PortlessSnapshot;
  stop(): void;
};

export type PreviewServiceDeps = {
  hostname: string;
  previewPort: number;
  previewHttpsPort: number;
  excludedPorts: ReadonlySet<number>;
  allowedLogins: ReadonlySet<string>;
  findListeningPort: (
    port: number,
    preferredBlockId?: string,
  ) => ActivePortTarget | null;
  refreshPorts: (sessionId?: string) => Promise<void>;
  stateDir?: string;
  tailrexHttpsPort?: number;
  maxPorts?: number;
  idlePruneMs?: number;
  pruneIntervalMs?: number;
  now?: () => number;
  tailscale?: PreviewTailscaleAdapter | null;
  readPortless?: () => PortlessSnapshot;
};

type RouteRecord = {
  httpsPort: number;
  port: number;
  connectHost: string;
  blockId: string;
  portlessHost?: string;
  portlessName?: string;
  generation: number;
  lastAccessedAt: number;
  stoppedSince: number | null;
};

export type PeerRewriteRoute = {
  port: number;
  portlessHost?: string;
  previewOrigin: string;
};

const PREVIEW_IDLE_TIMEOUT_SECONDS = 120;
const DEFAULT_PRUNE_INTERVAL_MS = 5 * 60_000;
const LOCAL_SLOT_KEY = "local";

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
  const forwardedProto = req.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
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

function requestHostPort(req: Request, fallbackPort: number): number {
  const hostHeader =
    req.headers.get("host") ?? URL.parse(req.url)?.host ?? null;
  if (hostHeader) {
    const parsed = URL.parse(`http://${hostHeader}`);
    if (parsed?.port) {
      const port = Number(parsed.port);
      if (isValidTcpPort(port)) return port;
    }
  }
  return isHttpsRequest(req) ? 443 : fallbackPort;
}

export function resolvePreviewUrl(
  req: Request,
  options: { previewPort: number; previewHttpsPort: number; path?: string },
): string {
  const host = hostNameFromHeader(
    req.headers.get("host") ?? URL.parse(req.url)?.host ?? null,
  );
  const path = options.path ?? "/";
  if (isHttpsRequest(req)) {
    return `https://${host}:${options.previewHttpsPort}${path}`;
  }
  return `http://${host}:${options.previewPort}${path}`;
}

const PATH_BASE_ORIGIN = "http://preview.invalid";

export function sameOriginPath(raw: unknown): string {
  if (typeof raw !== "string" || !raw.startsWith("/")) return "/";
  const parsed = URL.parse(raw, PATH_BASE_ORIGIN);
  if (parsed?.origin !== PATH_BASE_ORIGIN || parsed.pathname.startsWith("//"))
    return "/";
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

function previewEnterPath(generation: number, destination: string): string {
  const query = new URLSearchParams({ gen: String(generation) });
  if (destination !== "/") query.set("to", destination);
  return `${PREVIEW_ENTER_PATH}?${query}`;
}

function previewOriginOf(req: Request): string {
  const proto = isHttpsRequest(req) ? "https:" : "http:";
  const host =
    req.headers.get("host") ?? URL.parse(req.url)?.host ?? "127.0.0.1";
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

function hasPrefixBoundary(value: string, prefix: string): boolean {
  if (value.length < prefix.length) return false;
  if (value.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) {
    return false;
  }
  if (value.length === prefix.length) return true;
  const next = value[prefix.length];
  return next === "/" || next === "?" || next === "#";
}

function rewriteOriginPrefix(
  value: string,
  fromPrefix: string,
  toOrigin: string,
): string | null {
  if (!hasPrefixBoundary(value, fromPrefix)) return null;
  if (value.length === fromPrefix.length) return `${toOrigin}/`;
  return `${toOrigin}${value.slice(fromPrefix.length)}`;
}

export function rewriteUpstreamRequestHeaders(
  incoming: Headers,
  port: number,
  previewOrigin: string,
  options: { portlessHost?: string; portlessTls?: boolean } = {},
): Headers {
  const out = new Headers();
  const connectionTokens = connectionTokenHeaders(incoming);
  const upstreamHost = options.portlessHost ?? `localhost:${port}`;
  const upstreamScheme =
    options.portlessHost && options.portlessTls ? "https" : "http";
  const upstreamOrigin = `${upstreamScheme}://${upstreamHost}`;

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
      if (hasPrefixBoundary(value, previewOrigin)) {
        out.set(
          "referer",
          `${upstreamOrigin}${value.slice(previewOrigin.length)}`,
        );
      } else {
        out.set("referer", value);
      }
      return;
    }
    out.append(key, value);
  });

  out.set("host", upstreamHost);
  if (options.portlessHost && options.portlessTls) {
    out.set("x-forwarded-proto", "https");
  }
  return out;
}

// The relay presents every upgrade to the dev server with the dev server's own
// Origin, which defeats a dev server that guards its WebSocket by Origin, so the
// browser's Origin has to be checked here. Browsers always send Origin on a
// WebSocket handshake; a missing one is a non-browser client.
function isAllowedWebSocketOrigin(
  origin: string | null,
  previewOrigin: string,
  peerRoutes: readonly PeerRewriteRoute[],
): boolean {
  if (origin === null) return true;
  return (
    origin === previewOrigin ||
    peerRoutes.some((peer) => peer.previewOrigin === origin)
  );
}

function originPrefixesForTarget(
  port: number,
  portlessHost: string | undefined,
  portlessProxyPorts: ReadonlySet<number> | undefined,
): string[] {
  const prefixes = [
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
    `http://[::1]:${port}`,
  ];
  if (portlessHost) {
    prefixes.push(`https://${portlessHost}`, `http://${portlessHost}`);
    for (const proxyPort of portlessProxyPorts ?? []) {
      prefixes.push(
        `https://${portlessHost}:${proxyPort}`,
        `http://${portlessHost}:${proxyPort}`,
      );
    }
  }
  return prefixes;
}

function rewriteLocationHeader(
  location: string,
  port: number,
  previewOrigin: string,
  options: {
    portlessHost?: string;
    portlessProxyPorts?: ReadonlySet<number>;
    peerRoutes?: readonly PeerRewriteRoute[];
  } = {},
): string {
  const targets: { prefixes: string[]; previewOrigin: string }[] = [
    {
      prefixes: originPrefixesForTarget(
        port,
        options.portlessHost,
        options.portlessProxyPorts,
      ),
      previewOrigin,
    },
    ...(options.peerRoutes ?? []).map((peer) => ({
      prefixes: originPrefixesForTarget(
        peer.port,
        peer.portlessHost,
        options.portlessProxyPorts,
      ),
      previewOrigin: peer.previewOrigin,
    })),
  ];

  for (const target of targets) {
    for (const prefix of target.prefixes) {
      const rewritten = rewriteOriginPrefix(
        location,
        prefix,
        target.previewOrigin,
      );
      if (rewritten !== null) return rewritten;
    }
  }
  return location;
}

function stripLocalhostCookieDomain(cookie: string): string {
  return cookie.replace(
    /;\s*domain=\.?((?:(?:[a-z0-9-]+\.)*localhost)|(?:127\.0\.0\.1))(?=\s*;|\s*$)/gi,
    "",
  );
}

export function rewriteDownstreamResponseHeaders(
  upstream: Headers,
  port: number,
  previewOrigin: string,
  options: {
    portlessHost?: string;
    portlessProxyPorts?: ReadonlySet<number>;
    peerRoutes?: readonly PeerRewriteRoute[];
  } = {},
): Headers {
  const out = new Headers();
  const connectionTokens = connectionTokenHeaders(upstream);

  upstream.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || connectionTokens.has(lower)) return;
    if (
      lower === "content-encoding" ||
      lower === "content-length" ||
      lower === "set-cookie"
    )
      return;
    if (lower === "location") {
      out.set(
        "location",
        rewriteLocationHeader(value, port, previewOrigin, options),
      );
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

function htmlPage(
  status: number,
  title: string,
  ja: string,
  en: string,
): Response {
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

function previewWebSocketHandler(
  relaysBySlot: Map<string, Set<WsRelay<PreviewRelayData>>>,
): WebSocketHandler<PreviewRelayData> {
  const relays = new WeakMap<
    ServerWebSocket<PreviewRelayData>,
    WsRelay<PreviewRelayData>
  >();
  const addToSlot = (slotKey: string, relay: WsRelay<PreviewRelayData>) => {
    let set = relaysBySlot.get(slotKey);
    if (!set) {
      set = new Set();
      relaysBySlot.set(slotKey, set);
    }
    set.add(relay);
  };
  const removeFromSlot = (
    slotKey: string,
    relay: WsRelay<PreviewRelayData>,
  ) => {
    const set = relaysBySlot.get(slotKey);
    if (!set) return;
    set.delete(relay);
    if (set.size === 0) relaysBySlot.delete(slotKey);
  };

  return {
    maxPayloadLength: MAX_RELAY_FRAME_BYTES,
    closeOnBackpressureLimit: true,
    open(client) {
      const {
        slotKey,
        targetUrl,
        hostHeader,
        originHeader,
        cookieHeader,
        protocols,
      } = client.data;
      const headers: Record<string, string> = {
        Host: hostHeader,
        Origin: originHeader,
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      };
      const upstream = createUpstreamWebSocket(targetUrl, {
        ...(protocols.length ? { protocols } : {}),
        headers,
      });
      const relay: WsRelay<PreviewRelayData> = new WsRelay(client, upstream, {
        onClose: () => removeFromSlot(slotKey, relay),
      });
      relays.set(client, relay);
      addToSlot(slotKey, relay);
    },
    message(client, message) {
      relays.get(client)?.toUpstream(message);
    },
    close(client, code) {
      const relay = relays.get(client);
      relays.delete(client);
      if (relay) {
        removeFromSlot(client.data.slotKey, relay);
        relay.closeUpstream(code);
      }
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

const slotKeyOfHttps = (httpsPort: number) => `https:${httpsPort}`;
const appKeyOf = (port: number, portlessHost?: string) =>
  portlessHost ? `portless:${portlessHost}` : `port:${port}`;

export function createPreviewService(deps: PreviewServiceDeps): PreviewService {
  const { authorized } = createGuards(deps.allowedLogins);
  const relaysBySlot = new Map<string, Set<WsRelay<PreviewRelayData>>>();
  const routesByHttpsPort = new Map<number, RouteRecord>();
  const lastOwnerByHttpsPort = new Map<number, string>();
  const persistedPortlessPorts = deps.stateDir
    ? loadPortlessPortMap(deps.stateDir)
    : new Map<string, number>();

  const now = deps.now ?? Date.now;
  const readPortless = deps.readPortless ?? createPortlessReader();
  const maxPorts = Math.max(1, deps.maxPorts ?? DEFAULT_PREVIEW_MAX_PORTS);
  const idlePruneMs = deps.idlePruneMs ?? DEFAULT_PREVIEW_IDLE_PRUNE_MS;
  const pruneIntervalMs = deps.pruneIntervalMs ?? DEFAULT_PRUNE_INTERVAL_MS;
  const tailscale = deps.tailscale ?? null;

  let localCurrent: PreviewTarget | null = null;
  let lastSelectedTarget: PreviewTarget | null = null;
  let generation = 0;
  let tailscaleMutex = Promise.resolve();

  function withTailscaleLock<T>(task: () => Promise<T>): Promise<T> {
    const run = tailscaleMutex.then(task, task);
    tailscaleMutex = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function closeSlotRelays(slotKey: string, reason: string) {
    const set = relaysBySlot.get(slotKey);
    if (!set) return;
    for (const relay of [...set]) {
      set.delete(relay);
      relay.closeUpstream(WS_CLOSE_GOING_AWAY);
      relay.closeClient(WS_CLOSE_GOING_AWAY, reason);
    }
    if (set.size === 0) relaysBySlot.delete(slotKey);
  }

  function reservedPortsForSnapshot(portless: PortlessSnapshot): Set<number> {
    const reserved = new Set<number>(deps.excludedPorts);
    if (deps.tailrexHttpsPort) reserved.add(deps.tailrexHttpsPort);
    for (const proxyPort of portless.proxyPorts) reserved.add(proxyPort);
    return reserved;
  }

  function buildActiveInfo(
    route: RouteRecord,
    req?: Request,
  ): ActivePreviewInfo {
    const url = req
      ? resolvePreviewUrl(req, {
          previewPort: effectivePort,
          previewHttpsPort: route.httpsPort,
          path: "/",
        })
      : `https://${deps.hostname}:${route.httpsPort}/`;
    return {
      port: route.port,
      httpsPort: route.httpsPort,
      url,
      blockId: route.blockId,
      ...(route.portlessHost ? { portlessHost: route.portlessHost } : {}),
      ...(route.portlessName ? { portlessName: route.portlessName } : {}),
      generation: route.generation,
    };
  }

  async function resolveRouteTarget(
    route: RouteRecord,
    portless: PortlessSnapshot,
  ): Promise<ActivePortTarget | null> {
    const live = deps.findListeningPort(route.port, route.blockId);
    if (live) return live;
    if (!route.portlessHost) return null;

    const rebound = portless.routesByHostname.get(route.portlessHost);
    if (
      !rebound ||
      deps.excludedPorts.has(rebound.port) ||
      portless.proxyPorts.has(rebound.port)
    ) {
      return null;
    }

    let candidate = deps.findListeningPort(rebound.port);
    if (!candidate) {
      await deps.refreshPorts();
      candidate = deps.findListeningPort(rebound.port);
    }
    if (!candidate) return null;

    route.port = candidate.port;
    route.connectHost = candidate.connectHost;
    route.blockId = candidate.blockId;
    route.stoppedSince = null;
    return candidate;
  }

  const handleRequest = authorized(
    async (req, who, server: Bun.Server<PreviewRelayData>) => {
      const url = new URL(req.url);
      const isHttps = isHttpsRequest(req);
      const externalPort = requestHostPort(req, effectivePort);
      const httpsRoute = isHttps
        ? routesByHttpsPort.get(externalPort)
        : undefined;
      const useMultiPortRoute = Boolean(tailscale && isHttps);

      if (url.pathname === PREVIEW_ENTER_PATH && req.method === "GET") {
        const activeTarget = useMultiPortRoute ? httpsRoute : localCurrent;
        if (!activeTarget) {
          return htmlPage(
            404,
            "Rex Preview",
            "プレビューするポートが選択されていません。tailrex からポートを選んでください。",
            "No preview port is selected. Choose a port from tailrex.",
          );
        }
        const headers = new Headers({
          location: sameOriginPath(url.searchParams.get("to")),
          ...NO_STORE,
        });
        if (
          url.searchParams.get("gen") === String(activeTarget.generation) &&
          isHttps
        ) {
          headers.set("clear-site-data", '"cache", "cookies", "storage"');
        }
        return new Response(null, { status: 302, headers });
      }

      const activeRoute = useMultiPortRoute ? httpsRoute : undefined;
      const fallbackTarget = useMultiPortRoute ? undefined : localCurrent;
      if (!activeRoute && !fallbackTarget) {
        return htmlPage(
          404,
          "Rex Preview",
          "プレビューするポートが選択されていません。tailrex からポートを選んでください。",
          "No preview port is selected. Choose a port from tailrex.",
        );
      }

      const portless = readPortless();
      const targetPort = activeRoute?.port ?? fallbackTarget!.port;
      const live = activeRoute
        ? await resolveRouteTarget(activeRoute, portless)
        : deps.findListeningPort(fallbackTarget!.port, fallbackTarget!.blockId);

      if (!live || deps.excludedPorts.has(live.port)) {
        if (activeRoute) {
          activeRoute.stoppedSince ??= now();
        }
        return htmlPage(
          502,
          `Rex Preview (:${targetPort})`,
          `ポート :${targetPort} の開発サーバーは停止しました。tailrex に戻って再選択してください。`,
          `The server on port :${targetPort} is no longer listening. Return to tailrex to pick another port.`,
        );
      }

      if (activeRoute) {
        activeRoute.stoppedSince = null;
        activeRoute.lastAccessedAt = now();
      }

      const portlessHost =
        activeRoute?.portlessHost ??
        portless.routesByPort.get(live.port)?.hostname;
      const portlessTls = Boolean(portlessHost && portless.tls);
      const upstreamHost = portlessHost ?? `localhost:${live.port}`;
      const upstreamOrigin = `${portlessTls ? "https" : "http"}://${upstreamHost}`;
      const slotKey = activeRoute
        ? slotKeyOfHttps(activeRoute.httpsPort)
        : LOCAL_SLOT_KEY;

      const previewOrigin = previewOriginOf(req);
      const reqHostName = hostNameFromHeader(
        req.headers.get("host") ?? URL.parse(req.url)?.host ?? null,
      );
      const peerRoutes: PeerRewriteRoute[] = activeRoute
        ? [...routesByHttpsPort.values()]
            .filter((other) => other.httpsPort !== activeRoute.httpsPort)
            .map((other) => ({
              port: other.port,
              portlessHost: other.portlessHost,
              previewOrigin: `https://${reqHostName}:${other.httpsPort}`,
            }))
        : [];

      if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
        if (
          !isAllowedWebSocketOrigin(
            req.headers.get("origin"),
            previewOrigin,
            peerRoutes,
          )
        ) {
          return forbidden("bad origin");
        }
        const protocols = parseRequestedProtocols(
          req.headers.get("sec-websocket-protocol"),
        );
        const targetUrl = `ws://${live.connectHost}:${live.port}${url.pathname}${url.search}`;
        const upgraded = server.upgrade(req, {
          data: {
            slotKey,
            targetUrl,
            hostHeader: upstreamHost,
            originHeader: upstreamOrigin,
            cookieHeader: req.headers.get("cookie"),
            protocols,
            who,
          },
          headers: protocols.length
            ? { "Sec-WebSocket-Protocol": protocols[0]! }
            : {},
        });
        return upgraded ? undefined : badRequest("expected a WebSocket");
      }

      const upstreamUrl = `http://${live.connectHost}:${live.port}${url.pathname}${url.search}`;
      const headers = rewriteUpstreamRequestHeaders(
        req.headers,
        live.port,
        previewOrigin,
        { portlessHost, portlessTls },
      );
      const hasBody = req.method !== "GET" && req.method !== "HEAD";

      try {
        const upstreamResponse = await fetch(upstreamUrl, {
          method: req.method,
          headers,
          body: hasBody ? req.body : undefined,
          redirect: "manual",
          signal: req.signal,
        });
        const responseHeaders = rewriteDownstreamResponseHeaders(
          upstreamResponse.headers,
          live.port,
          previewOrigin,
          {
            portlessHost,
            portlessProxyPorts: portless.proxyPorts,
            peerRoutes,
          },
        );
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
    },
  );

  const server = Bun.serve<PreviewRelayData>({
    hostname: deps.hostname,
    port: deps.previewPort,
    idleTimeout: PREVIEW_IDLE_TIMEOUT_SECONDS,
    fetch: handleRequest,
    websocket: previewWebSocketHandler(relaysBySlot),
  });

  const effectivePort = server.port ?? deps.previewPort;
  const ownedProxyUrl = `http://${deps.hostname}:${effectivePort}`;

  const pruneTimer =
    tailscale && pruneIntervalMs > 0
      ? setInterval(() => {
          void pruneStoppedRoutes();
        }, pruneIntervalMs)
      : null;
  pruneTimer?.unref?.();

  async function selectMultiPort(
    target: ActivePortTarget,
    req: Request,
    destination: string,
  ): Promise<SelectPortResult> {
    if (!tailscale) {
      return { ok: false, status: 503, message: "tailscale unavailable" };
    }
    return withTailscaleLock(async () => {
      const portless = readPortless();
      const portlessRoute = portless.routesByPort.get(target.port);
      const portlessHost = portlessRoute?.hostname;
      const portlessName = portlessRoute?.displayName;

      const existing = [...routesByHttpsPort.values()].find((route) =>
        portlessHost
          ? route.portlessHost === portlessHost
          : !route.portlessHost && route.port === target.port,
      );

      if (existing) {
        existing.port = target.port;
        existing.connectHost = target.connectHost;
        existing.blockId = target.blockId;
        existing.lastAccessedAt = now();
        existing.stoppedSince = null;

        const inspection = await tailscale.inspect(ownedProxyUrl);
        if (!inspection?.ownedHttpsPorts.has(existing.httpsPort)) {
          const ok = await tailscale.publish(existing.httpsPort, ownedProxyUrl);
          if (!ok) {
            return {
              ok: false,
              status: 503,
              message: "failed to publish tailscale preview port",
            };
          }
        }

        lastSelectedTarget = {
          port: existing.port,
          connectHost: existing.connectHost,
          blockId: existing.blockId,
          generation: existing.generation,
        };

        return {
          ok: true,
          port: existing.port,
          httpsPort: existing.httpsPort,
          ...(existing.portlessName
            ? { portlessName: existing.portlessName }
            : {}),
          url: resolvePreviewUrl(req, {
            previewPort: effectivePort,
            previewHttpsPort: existing.httpsPort,
            path: destination,
          }),
          generation: existing.generation,
        };
      }

      const inspection = await tailscale.inspect(ownedProxyUrl);
      const occupiedExternalPorts = new Set<number>(
        inspection?.occupiedPorts ?? [],
      );
      for (const owned of inspection?.ownedHttpsPorts ?? []) {
        occupiedExternalPorts.delete(owned);
      }

      while (routesByHttpsPort.size >= maxPorts) {
        const evicted = pickEvictionCandidate([...routesByHttpsPort.values()]);
        if (!evicted) break;
        closeSlotRelays(slotKeyOfHttps(evicted.httpsPort), "preview evicted");
        routesByHttpsPort.delete(evicted.httpsPort);
        await tailscale.unpublish(evicted.httpsPort);
      }

      const reserved = reservedPortsForSnapshot(portless);
      const activeHttpsPorts = new Set<number>(routesByHttpsPort.keys());
      const chosen = chooseHttpsPort({
        localPort: target.port,
        portlessHost,
        fallbackBasePort: deps.previewHttpsPort,
        reservedPorts: reserved,
        occupiedExternalPorts,
        activeHttpsPorts,
        persistedPortlessPorts,
      });

      let finalHttpsPort = chosen.httpsPort;

      if (!inspection?.ownedHttpsPorts.has(finalHttpsPort)) {
        let published = await tailscale.publish(finalHttpsPort, ownedProxyUrl);
        if (!published) {
          const retry = chooseHttpsPort({
            localPort: deps.previewHttpsPort,
            fallbackBasePort: deps.previewHttpsPort,
            reservedPorts: reserved,
            occupiedExternalPorts: new Set([
              ...occupiedExternalPorts,
              finalHttpsPort,
            ]),
            activeHttpsPorts,
            persistedPortlessPorts,
          });
          if (
            retry.httpsPort !== finalHttpsPort &&
            (inspection?.ownedHttpsPorts.has(retry.httpsPort) ||
              (await tailscale.publish(retry.httpsPort, ownedProxyUrl)))
          ) {
            finalHttpsPort = retry.httpsPort;
            published = true;
          } else if (
            inspection?.ownedHttpsPorts.has(deps.previewHttpsPort) &&
            !activeHttpsPorts.has(deps.previewHttpsPort)
          ) {
            finalHttpsPort = deps.previewHttpsPort;
            published = true;
          }
        }
        if (!published) {
          return {
            ok: false,
            status: 503,
            message: "failed to publish tailscale preview port",
          };
        }
      }

      if (
        portlessHost &&
        finalHttpsPort === chosen.httpsPort &&
        chosen.persistedChanged
      ) {
        persistedPortlessPorts.set(portlessHost, finalHttpsPort);
        if (deps.stateDir) {
          savePortlessPortMap(deps.stateDir, persistedPortlessPorts);
        }
      }

      generation += 1;
      const appKey = appKeyOf(target.port, portlessHost);
      const prevOwner = lastOwnerByHttpsPort.get(finalHttpsPort);
      const needsClearSiteData =
        prevOwner !== undefined && prevOwner !== appKey;
      lastOwnerByHttpsPort.set(finalHttpsPort, appKey);

      if (needsClearSiteData) {
        closeSlotRelays(slotKeyOfHttps(finalHttpsPort), "preview switched");
      }

      const route: RouteRecord = {
        httpsPort: finalHttpsPort,
        port: target.port,
        connectHost: target.connectHost,
        blockId: target.blockId,
        ...(portlessHost ? { portlessHost } : {}),
        ...(portlessName ? { portlessName } : {}),
        generation,
        lastAccessedAt: now(),
        stoppedSince: null,
      };
      routesByHttpsPort.set(finalHttpsPort, route);
      lastSelectedTarget = {
        port: target.port,
        connectHost: target.connectHost,
        blockId: target.blockId,
        generation,
      };

      const path = needsClearSiteData
        ? previewEnterPath(generation, destination)
        : destination;
      return {
        ok: true,
        port: target.port,
        httpsPort: finalHttpsPort,
        ...(portlessName ? { portlessName } : {}),
        url: resolvePreviewUrl(req, {
          previewPort: effectivePort,
          previewHttpsPort: finalHttpsPort,
          path,
        }),
        generation,
      };
    });
  }

  async function pruneStoppedRoutes(): Promise<number[]> {
    if (!tailscale) return [];
    return withTailscaleLock(async () => {
      const portless = readPortless();
      const currentMs = now();
      const unpublished: number[] = [];

      for (const route of [...routesByHttpsPort.values()]) {
        const live = await resolveRouteTarget(route, portless);
        if (live) {
          route.stoppedSince = null;
          continue;
        }
        route.stoppedSince ??= currentMs;
        if (currentMs - route.stoppedSince >= idlePruneMs) {
          closeSlotRelays(slotKeyOfHttps(route.httpsPort), "preview expired");
          routesByHttpsPort.delete(route.httpsPort);
          await tailscale.unpublish(route.httpsPort);
          unpublished.push(route.httpsPort);
        }
      }
      return unpublished;
    });
  }

  async function reconcileTailscaleServe(): Promise<number[]> {
    if (!tailscale) return [];
    return withTailscaleLock(async () => {
      const inspection = await tailscale.inspect(ownedProxyUrl);
      const unpublished: number[] = [];
      for (const port of inspection?.ownedHttpsPorts ?? []) {
        if (port === deps.previewHttpsPort || routesByHttpsPort.has(port)) {
          continue;
        }
        await tailscale.unpublish(port);
        unpublished.push(port);
      }
      return unpublished;
    });
  }

  return {
    get port() {
      return effectivePort;
    },
    get multiPort() {
      return Boolean(tailscale);
    },
    get current() {
      return tailscale ? (lastSelectedTarget ?? localCurrent) : localCurrent;
    },
    portlessSnapshot() {
      return readPortless();
    },
    listActive(req?: Request) {
      return [...routesByHttpsPort.values()]
        .sort((a, b) => a.httpsPort - b.httpsPort)
        .map((route) => buildActiveInfo(route, req));
    },
    async closePort(input) {
      return withTailscaleLock(async () => {
        const httpsPort = isValidTcpPort(input.httpsPort)
          ? input.httpsPort
          : undefined;
        const port = isValidTcpPort(input.port) ? input.port : undefined;

        const route =
          httpsPort !== undefined
            ? routesByHttpsPort.get(httpsPort)
            : port !== undefined
              ? [...routesByHttpsPort.values()].find((r) => r.port === port)
              : undefined;

        if (route) {
          closeSlotRelays(slotKeyOfHttps(route.httpsPort), "preview closed");
          routesByHttpsPort.delete(route.httpsPort);
          if (tailscale) {
            await tailscale.unpublish(route.httpsPort);
          }
          if (
            lastSelectedTarget &&
            lastSelectedTarget.port === route.port &&
            lastSelectedTarget.blockId === route.blockId
          ) {
            const next = [...routesByHttpsPort.values()].at(-1);
            lastSelectedTarget = next
              ? {
                  port: next.port,
                  connectHost: next.connectHost,
                  blockId: next.blockId,
                  generation: next.generation,
                }
              : null;
          }
          return { ok: true, closedHttpsPort: route.httpsPort };
        }

        if (port !== undefined && localCurrent?.port === port) {
          closeSlotRelays(LOCAL_SLOT_KEY, "preview closed");
          localCurrent = null;
          return { ok: true };
        }

        return { ok: false };
      });
    },
    async selectPort(input, req) {
      const port = input.port;
      const destination = sameOriginPath(input.path);
      const portless = readPortless();
      if (
        !isValidTcpPort(port) ||
        deps.excludedPorts.has(port) ||
        portless.proxyPorts.has(port)
      ) {
        return { ok: false, status: 400, message: "invalid port" };
      }
      const preferredBlockId =
        typeof input.blockId === "string" && input.blockId
          ? input.blockId
          : undefined;
      const sessionId =
        typeof input.sessionId === "string" && input.sessionId
          ? input.sessionId
          : undefined;

      let target = deps.findListeningPort(port, preferredBlockId);
      if (!target) {
        await deps.refreshPorts(sessionId);
        target = deps.findListeningPort(port, preferredBlockId);
      }
      if (!target || deps.excludedPorts.has(target.port)) {
        return {
          ok: false,
          status: 404,
          message: "port is not listening in Rex",
        };
      }

      if (tailscale && isHttpsRequest(req)) {
        return selectMultiPort(target, req, destination);
      }

      const switched =
        !localCurrent ||
        localCurrent.port !== target.port ||
        localCurrent.connectHost !== target.connectHost;
      if (switched) {
        generation += 1;
        closeSlotRelays(LOCAL_SLOT_KEY, "preview switched");
      }
      localCurrent = {
        port: target.port,
        connectHost: target.connectHost,
        blockId: target.blockId,
        generation,
      };

      const path = switched
        ? previewEnterPath(generation, destination)
        : destination;
      const url = resolvePreviewUrl(req, {
        previewPort: effectivePort,
        previewHttpsPort: deps.previewHttpsPort,
        path,
      });
      return { ok: true, port: target.port, url, generation };
    },
    pruneStoppedRoutes,
    reconcileTailscaleServe,
    stop() {
      if (pruneTimer !== null) clearInterval(pruneTimer);
      void server.stop(true);
    },
  };
}

export function startPreviewServer(
  deps: PreviewServiceDeps,
): PreviewService | null {
  try {
    return createPreviewService(deps);
  } catch (error) {
    console.error(
      `preview server disabled (port ${deps.previewPort}): ${error}`,
    );
    return null;
  }
}
