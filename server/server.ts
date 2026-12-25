import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  createGuards,
  createLoginRefresher,
  isLoopbackHost,
  parseLogins,
  tailscaleSelfLogin,
} from "./access";
import { applyStateEnv, resolveStateDir } from "./config";
import { readBuildInfo } from "./fs-utils";
import { HTML_PREVIEW_FRAME_PATH } from "../web/src/core/html-preview";
import { startHousekeeping } from "./housekeeping";
import { htmlPreviewFrame } from "./html-preview";
import { NO_STORE, badRequest, jsonResponse, readJson } from "./http";
import { macIdleSeconds, startNotifier } from "./notify";
import {
  DEFAULT_PREVIEW_HTTPS_PORT,
  DEFAULT_PREVIEW_PORT,
  startPreviewServer,
  type PreviewTailscaleAdapter,
} from "./preview";
import { createPortlessReader } from "./portless";
import { DEFAULT_PREVIEW_MAX_PORTS } from "./preview-ports";
import {
  parseEndpoint,
  parsePromptAnswer,
  parseSubscription,
} from "./push-requests";
import {
  firstProtocol,
  relayTo,
  type RelayData,
  type RelayPath,
} from "./relay";
import { rexSocketPath, rexSocketUrl } from "./rexsocket";
import { parseFrameOrigins, serveDirectory } from "./static";
import {
  findTailscaleCli,
  inspectTailscaleServePorts,
  publishTailscaleServeHttps,
  readTailscaleServeStatus,
  unpublishTailscaleServeHttps,
} from "./tailscale";
import { readMacRexTheme } from "./theme";
import { watchInstallLink } from "./upgrade-watch";
import { expiringUploadDir, maxUploadBytes, upload } from "./upload";

const defaultBaseDir = () =>
  Bun.isStandaloneExecutable ? dirname(process.execPath) : import.meta.dir;

export function resolveDistDir(
  baseDir = defaultBaseDir(),
  env: Record<string, string | undefined> = process.env,
): string {
  const configured = env.TAILREX_DIST_DIR?.trim();
  if (configured) return configured;
  const localDist = join(baseDir, "dist");
  return existsSync(localDist) ? localDist : join(baseDir, "..", "dist");
}

export function parsePort(
  envName: string,
  raw: string | undefined,
  fallback: number,
): number {
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`invalid ${envName}: ${raw}`);
  }
  return parsed;
}

export async function startServer() {
  const stateDir = resolveStateDir();
  applyStateEnv(stateDir);

  const buildInfo = readBuildInfo(defaultBaseDir(), {
    fallbackToPackage: true,
  });
  const distDir = resolveDistDir();
  const port = parsePort("TAILREX_PORT", process.env.TAILREX_PORT, 7298);
  const previewPort = parsePort(
    "TAILREX_PREVIEW_PORT",
    process.env.TAILREX_PREVIEW_PORT,
    DEFAULT_PREVIEW_PORT,
  );
  const previewHttpsPort = parsePort(
    "TAILREX_PREVIEW_HTTPS_PORT",
    process.env.TAILREX_PREVIEW_HTTPS_PORT,
    DEFAULT_PREVIEW_HTTPS_PORT,
  );
  const tailrexHttpsPort = parsePort(
    "TAILREX_HTTPS_PORT",
    process.env.TAILREX_HTTPS_PORT,
    7443,
  );
  const rawMaxPorts = Number(
    process.env.TAILREX_PREVIEW_MAX_PORTS ?? DEFAULT_PREVIEW_MAX_PORTS,
  );
  const previewMaxPorts = Number.isFinite(rawMaxPorts)
    ? Math.min(32, Math.max(1, Math.floor(rawMaxPorts)))
    : DEFAULT_PREVIEW_MAX_PORTS;
  const hostname = process.env.TAILREX_HOST ?? "127.0.0.1";
  if (!isLoopbackHost(hostname)) {
    console.warn(
      `warning: TAILREX_HOST=${hostname} listens beyond this Mac, though only loopback requests are accepted`,
    );
  }

  const upstream = rexSocketUrl(rexSocketPath(), stateDir);
  const notifier = await startNotifier({
    stateDir,
    controlUrl: upstream("/api/control"),
  });
  const explicitLogins = process.env.TAILREX_ALLOWED_LOGINS;
  const allowedLogins = parseLogins(
    explicitLogins ?? (await tailscaleSelfLogin()) ?? "",
  );
  const loginRefresher =
    explicitLogins === undefined && allowedLogins.size === 0
      ? createLoginRefresher(allowedLogins)
      : null;
  const { authorized, sameOriginOnly } = createGuards(allowedLogins);
  // Pages allowed to frame the app and to send it input with postMessage,
  // such as chrome-extension://<id> for a side panel.
  const frameOrigins = parseFrameOrigins(
    process.env.TAILREX_FRAME_ORIGINS ?? "",
  );
  const excludedPorts = new Set([port, previewPort].filter((p) => p > 0));
  const tailscaleCli = findTailscaleCli();
  const tailscaleAdapter: PreviewTailscaleAdapter | null = tailscaleCli
    ? {
        inspect: async (ownedProxyUrl) =>
          inspectTailscaleServePorts(
            await readTailscaleServeStatus(tailscaleCli),
            ownedProxyUrl,
          ),
        publish: (httpsPort, targetUrl) =>
          publishTailscaleServeHttps(tailscaleCli, httpsPort, targetUrl),
        unpublish: (httpsPort) =>
          unpublishTailscaleServeHttps(tailscaleCli, httpsPort),
      }
    : null;
  const portlessReader = createPortlessReader();
  const preview = startPreviewServer({
    hostname,
    previewPort,
    previewHttpsPort,
    excludedPorts,
    allowedLogins,
    stateDir,
    tailrexHttpsPort,
    maxPorts: previewMaxPorts,
    tailscale: tailscaleAdapter,
    readPortless: portlessReader,
    findListeningPort: (targetPort, preferredBlockId) =>
      notifier.findListeningPort(targetPort, preferredBlockId, excludedPorts),
    refreshPorts: (sessionId) => notifier.refreshPorts(sessionId),
  });

  const done = () => jsonResponse({ ok: true });
  const badSubscription = () => badRequest("bad subscription");

  const relayUpgrade = (path: RelayPath) =>
    authorized(
      sameOriginOnly((req, who, server: Bun.Server<RelayData>) => {
        const protocol = firstProtocol(
          req.headers.get("sec-websocket-protocol"),
        );
        const upgraded = server.upgrade(req, {
          data: { path, protocol, who },
          headers: protocol ? { "Sec-WebSocket-Protocol": protocol } : {},
        });
        return upgraded ? undefined : badRequest("expected a WebSocket");
      }),
    );

  const ownOriginPost = (handle: (req: Request) => Promise<Response>) => ({
    POST: authorized(sameOriginOnly(handle)),
  });

  const withEndpoint = (handle: (endpoint: string) => Promise<void>) =>
    ownOriginPost(async (req) => {
      const endpoint = parseEndpoint(await readJson(req));
      if (!endpoint) return badSubscription();
      await handle(endpoint);
      return done();
    });

  const serveDist = serveDirectory(distDir, frameOrigins);

  const server = Bun.serve<RelayData>({
    hostname,
    port,
    maxRequestBodySize: maxUploadBytes() + 1024 * 1024,
    routes: {
      "/api/health": authorized(() =>
        jsonResponse(
          {
            ok: true,
            rex: notifier.connected,
            authReady: allowedLogins.size > 0,
            preview: Boolean(preview),
            version: buildInfo.version,
            commit: buildInfo.commit,
          },
          { headers: NO_STORE },
        ),
      ),
      "/api/control": relayUpgrade("/api/control"),
      "/api/data": relayUpgrade("/api/data"),
      "/api/whoami": authorized((_req, who) => jsonResponse({ who })),
      "/api/frame-origins": authorized(() =>
        jsonResponse({ origins: frameOrigins }),
      ),
      [HTML_PREVIEW_FRAME_PATH]: authorized(() =>
        htmlPreviewFrame(frameOrigins),
      ),
      "/api/theme": authorized(async () =>
        jsonResponse({ theme: await readMacRexTheme() }, { headers: NO_STORE }),
      ),
      "/api/mac-idle": authorized(async () =>
        jsonResponse({ idle: await macIdleSeconds() }, { headers: NO_STORE }),
      ),
      "/api/upload": ownOriginPost(upload),
      "/api/push/key": authorized(() =>
        jsonResponse({ publicKey: notifier.publicKey }),
      ),
      "/api/push/subscribe": ownOriginPost(async (req) => {
        const subscription = parseSubscription(await readJson(req));
        if (!subscription) return badSubscription();
        await notifier.subscribe(subscription);
        return done();
      }),
      "/api/push/unsubscribe": withEndpoint((endpoint) =>
        notifier.unsubscribe(endpoint),
      ),
      "/api/push/test": withEndpoint((endpoint) => notifier.test(endpoint)),
      "/api/push/act": ownOriginPost(async (req) => {
        const answer = parsePromptAnswer(await readJson(req));
        if (!answer) return badRequest("bad request");
        return jsonResponse(
          await notifier.answerPrompt(answer.token, answer.action),
        );
      }),
      "/api/preview/config": authorized((req) => {
        const snapshot = preview?.portlessSnapshot();
        return jsonResponse(
          {
            enabled: Boolean(preview),
            previewPort: preview?.port ?? previewPort,
            previewHttpsPort,
            multiPort: preview?.multiPort ?? false,
            current: preview?.current ?? null,
            active: preview?.listActive(req) ?? [],
            portless: {
              routes: [...(snapshot?.routesByPort.values() ?? [])].map(
                (route) => ({
                  port: route.port,
                  hostname: route.hostname,
                  displayName: route.displayName,
                }),
              ),
              proxyPorts: [...(snapshot?.proxyPorts ?? [])],
            },
          },
          { headers: NO_STORE },
        );
      }),
      "/api/preview/select": ownOriginPost(async (req) => {
        if (!preview) {
          return jsonResponse(
            { ok: false, message: "preview server unavailable" },
            { status: 503, headers: NO_STORE },
          );
        }
        const body = await readJson(req);
        if (!body || typeof body !== "object") return badRequest("bad request");
        const {
          port: targetPort,
          blockId,
          sessionId,
          path,
        } = body as {
          port?: unknown;
          blockId?: unknown;
          sessionId?: unknown;
          path?: unknown;
        };
        const result = await preview.selectPort(
          { port: targetPort, blockId, sessionId, path },
          req,
        );
        return jsonResponse(result, {
          status: result.ok ? 200 : result.status,
          headers: NO_STORE,
        });
      }),
      "/api/preview/close": ownOriginPost(async (req) => {
        if (!preview) {
          return jsonResponse(
            { ok: false, message: "preview server unavailable" },
            { status: 503, headers: NO_STORE },
          );
        }
        const body = await readJson(req);
        if (!body || typeof body !== "object") return badRequest("bad request");
        const { httpsPort, port: targetPort } = body as {
          httpsPort?: unknown;
          port?: unknown;
        };
        const result = await preview.closePort({
          httpsPort,
          port: targetPort,
        });
        return jsonResponse(
          { ok: result.ok, active: preview.listActive(req) },
          { headers: NO_STORE },
        );
      }),
    },
    fetch: authorized((req) => serveDist(req)),
    websocket: relayTo(upstream),
  });

  const housekeeping = startHousekeeping({
    stateDir,
    expiringUploadDir: expiringUploadDir(),
  });

  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    housekeeping.stop();
    installWatcher?.stop();
    loginRefresher?.stop();
    preview?.stop();
    notifier.close();
    await server.stop(true);
    process.exit(0);
  }

  const installWatcher =
    process.env.TAILREX_AUTO_RESTART === "1" && process.env.TAILREX_APP_DIR
      ? watchInstallLink(
          process.env.TAILREX_APP_DIR,
          () => {
            console.log("tailrex updated on disk; restarting...");
            void shutdown();
          },
          {
            intervalMs: Number(process.env.TAILREX_RESTART_CHECK_MS) || 60_000,
          },
        )
      : null;

  const onSignal = () => void shutdown();
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  console.log(
    `tailrex ${buildInfo.version} (${buildInfo.commit}) on http://${server.hostname}:${server.port}`,
  );
  if (preview) {
    console.log(
      `preview proxy on http://${hostname}:${preview.port} (tailscale https:${previewHttpsPort})`,
    );
    void preview
      .reconcileTailscaleServe()
      .catch((error) => console.error(`preview reconcile failed: ${error}`));
  }
  console.log(`state dir: ${stateDir}`);
  console.log(
    `allowed tailnet logins: ${[...allowedLogins].join(", ") || "(pending)"}`,
  );
  if (frameOrigins.length)
    console.log(`may be framed by: ${frameOrigins.join(", ")}`);

  return { server, shutdown };
}

if (import.meta.main) {
  try {
    await startServer();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
