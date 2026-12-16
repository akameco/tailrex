import { join } from "node:path";
import { createGuards, parseLogins, tailscaleSelfLogin } from "./access";
import { NO_STORE, badRequest, jsonResponse, readJson } from "./http";
import { macIdleSeconds, startNotifier } from "./notify";
import { parseEndpoint, parsePromptAnswer, parseSubscription } from "./push-requests";
import { firstProtocol, relayTo, type RelayData, type RelayPath } from "./relay";
import { rexSocketPath, rexSocketUrl } from "./rexsocket";
import { parseFrameOrigins, serveDirectory } from "./static";
import { readMacRexTheme } from "./theme";
import { maxUploadBytes, upload } from "./upload";

function parsePort(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    console.error(`invalid REX_WEB_PORT: ${raw}`);
    process.exit(1);
  }
  return parsed;
}

const root = join(import.meta.dir, "..");
const stateDir = join(root, ".rex-web");
const port = parsePort(process.env.REX_WEB_PORT, 7298);
const hostname = process.env.REX_WEB_HOST ?? "127.0.0.1";

const upstream = rexSocketUrl(rexSocketPath(), stateDir);
const notifier = await startNotifier({ stateDir, controlUrl: upstream("/api/control") });
const allowedLogins = parseLogins(process.env.REX_WEB_ALLOWED_LOGINS ?? (await tailscaleSelfLogin()) ?? "");
const { authorized, sameOriginOnly } = createGuards(allowedLogins);
// Pages allowed to frame the app and to send it input with postMessage,
// such as chrome-extension://<id> for a side panel.
const frameOrigins = parseFrameOrigins(process.env.REX_WEB_FRAME_ORIGINS ?? "");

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

const serveDist = serveDirectory(join(root, "dist"), frameOrigins);

const server = Bun.serve<RelayData>({
  hostname,
  port,
  maxRequestBodySize: maxUploadBytes() + 1024 * 1024,
  routes: {
    "/api/health": authorized(() => jsonResponse({ ok: true, rex: notifier.connected }, { headers: NO_STORE })),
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
  },
  fetch: authorized((req) => serveDist(req)),
  websocket: relayTo(upstream),
});

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  notifier.close();
  void server.stop(true);
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

console.log(`rex-web on http://${server.hostname}:${server.port}`);
console.log(`allowed tailnet logins: ${[...allowedLogins].join(", ") || "(none)"}`);
if (frameOrigins.length) console.log(`may be framed by: ${frameOrigins.join(", ")}`);
