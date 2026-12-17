import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createGuards, createLoginRefresher, parseLogins, tailscaleSelfLogin } from "./access";
import { applyStateEnv, resolveStateDir } from "./config";
import { NO_STORE, badRequest, jsonResponse, readJson } from "./http";
import { macIdleSeconds, startNotifier } from "./notify";
import { DEFAULT_PREVIEW_HTTPS_PORT, DEFAULT_PREVIEW_PORT, startPreviewServer } from "./preview";
import { parseEndpoint, parsePromptAnswer, parseSubscription } from "./push-requests";
import { firstProtocol, relayTo, type RelayData, type RelayPath } from "./relay";
import { rexSocketPath, rexSocketUrl } from "./rexsocket";
import { parseFrameOrigins, serveDirectory } from "./static";
import { readMacRexTheme } from "./theme";
import { watchInstallLink } from "./upgrade-watch";
import { maxUploadBytes, upload } from "./upload";

type BuildInfo = { version: string; commit: string };

function readBuildInfo(baseDir = import.meta.dir): BuildInfo {
  const buildInfoPath = join(baseDir, "build-info.json");
  if (existsSync(buildInfoPath)) {
    try {
      const parsed = JSON.parse(readFileSync(buildInfoPath, "utf8")) as Partial<BuildInfo>;
      return {
        version: typeof parsed.version === "string" && parsed.version ? parsed.version : "0.1.0",
        commit: typeof parsed.commit === "string" && parsed.commit ? parsed.commit : "unknown",
      };
    } catch {
      // Fall back to package.json below.
    }
  }
  const pkgPath = join(baseDir, "..", "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
      return { version: typeof pkg.version === "string" && pkg.version ? pkg.version : "0.1.0", commit: "dev" };
    } catch {
      // Fall back to default below.
    }
  }
  return { version: "0.1.0", commit: "dev" };
}

export function resolveDistDir(baseDir = import.meta.dir, env: Record<string, string | undefined> = process.env): string {
  const configured = env.REX_WEB_DIST_DIR?.trim();
  if (configured) return configured;
  const localDist = join(baseDir, "dist");
  return existsSync(localDist) ? localDist : join(baseDir, "..", "dist");
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    console.error(`invalid REX_WEB_PORT: ${raw}`);
    process.exit(1);
  }
  return parsed;
}

const stateDir = resolveStateDir();
applyStateEnv(stateDir);

const buildInfo = readBuildInfo();
const distDir = resolveDistDir();
const port = parsePort(process.env.REX_WEB_PORT, 7298);
const previewPort = parsePort(process.env.REX_WEB_PREVIEW_PORT, DEFAULT_PREVIEW_PORT);
const previewHttpsPort = parsePort(process.env.REX_WEB_PREVIEW_HTTPS_PORT, DEFAULT_PREVIEW_HTTPS_PORT);
const hostname = process.env.REX_WEB_HOST ?? "127.0.0.1";

const upstream = rexSocketUrl(rexSocketPath(), stateDir);
const notifier = await startNotifier({ stateDir, controlUrl: upstream("/api/control") });
const explicitLogins = process.env.REX_WEB_ALLOWED_LOGINS;
const allowedLogins = parseLogins(explicitLogins ?? (await tailscaleSelfLogin()) ?? "");
const loginRefresher =
  explicitLogins === undefined && allowedLogins.size === 0 ? createLoginRefresher(allowedLogins) : null;
const { authorized, sameOriginOnly } = createGuards(allowedLogins);
// Pages allowed to frame the app and to send it input with postMessage,
// such as chrome-extension://<id> for a side panel.
const frameOrigins = parseFrameOrigins(process.env.REX_WEB_FRAME_ORIGINS ?? "");
const excludedPorts = new Set([port, previewPort].filter((p) => p > 0));
const preview = startPreviewServer({
  hostname,
  previewPort,
  previewHttpsPort,
  excludedPorts,
  allowedLogins,
  findListeningPort: (targetPort, preferredBlockId) =>
    notifier.findListeningPort(targetPort, preferredBlockId, excludedPorts),
  refreshPorts: (sessionId) => notifier.refreshPorts(sessionId),
});

const done = () => jsonResponse({ ok: true });
const badSubscription = () => badRequest("bad subscription");

const relayUpgrade = (path: RelayPath) =>
  authorized(
    sameOriginOnly((req, who, server: Bun.Server<RelayData>) => {
      const protocol = firstProtocol(req.headers.get("sec-websocket-protocol"));
      const upgraded = server.upgrade(req, {
        data: { path, protocol, who },
        headers: protocol ? { "Sec-WebSocket-Protocol": protocol } : {},
      });
      return upgraded ? undefined : badRequest("expected a WebSocket");
    }),
  );

const ownOriginPost = (handle: (req: Request) => Promise<Response>) => ({ POST: authorized(sameOriginOnly(handle)) });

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
    "/api/frame-origins": authorized(() => jsonResponse({ origins: frameOrigins })),
    "/api/theme": authorized(async () => jsonResponse({ theme: await readMacRexTheme() }, { headers: NO_STORE })),
    "/api/mac-idle": authorized(async () => jsonResponse({ idle: await macIdleSeconds() }, { headers: NO_STORE })),
    "/api/upload": ownOriginPost(upload),
    "/api/push/key": authorized(() => jsonResponse({ publicKey: notifier.publicKey })),
    "/api/push/subscribe": ownOriginPost(async (req) => {
      const subscription = parseSubscription(await readJson(req));
      if (!subscription) return badSubscription();
      await notifier.subscribe(subscription);
      return done();
    }),
    "/api/push/unsubscribe": withEndpoint((endpoint) => notifier.unsubscribe(endpoint)),
    "/api/push/test": withEndpoint((endpoint) => notifier.test(endpoint)),
    "/api/push/act": ownOriginPost(async (req) => {
      const answer = parsePromptAnswer(await readJson(req));
      if (!answer) return badRequest("bad request");
      return jsonResponse(await notifier.answerPrompt(answer.token, answer.action));
    }),
    "/api/preview/config": authorized(() =>
      jsonResponse(
        {
          enabled: Boolean(preview),
          previewPort: preview?.port ?? previewPort,
          previewHttpsPort,
          current: preview?.current ?? null,
        },
        { headers: NO_STORE },
      ),
    ),
    "/api/preview/select": ownOriginPost(async (req) => {
      if (!preview) {
        return jsonResponse({ ok: false, message: "preview server unavailable" }, { status: 503, headers: NO_STORE });
      }
      const body = await readJson(req);
      if (!body || typeof body !== "object") return badRequest("bad request");
      const { port: targetPort, blockId, sessionId } = body as {
        port?: unknown;
        blockId?: unknown;
        sessionId?: unknown;
      };
      const result = await preview.selectPort({ port: targetPort, blockId, sessionId }, req);
      return jsonResponse(result, { status: result.ok ? 200 : result.status, headers: NO_STORE });
    }),
  },
  fetch: authorized((req) => serveDist(req)),
  websocket: relayTo(upstream),
});

const installWatcher =
  process.env.REX_WEB_AUTO_RESTART === "1" && process.env.REX_WEB_APP_DIR
    ? watchInstallLink(
        process.env.REX_WEB_APP_DIR,
        () => {
          console.log("rex-web updated on disk; restarting...");
          shutdown();
        },
        { intervalMs: Number(process.env.REX_WEB_RESTART_CHECK_MS) || 60_000 },
      )
    : null;

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  installWatcher?.stop();
  loginRefresher?.stop();
  preview?.stop();
  notifier.close();
  void server.stop(true);
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

console.log(`rex-web ${buildInfo.version} (${buildInfo.commit}) on http://${server.hostname}:${server.port}`);
if (preview) {
  console.log(`preview proxy on http://${hostname}:${preview.port} (tailscale https:${previewHttpsPort})`);
}
console.log(`state dir: ${stateDir}`);
console.log(`allowed tailnet logins: ${[...allowedLogins].join(", ") || "(pending)"}`);
if (frameOrigins.length) console.log(`may be framed by: ${frameOrigins.join(", ")}`);
