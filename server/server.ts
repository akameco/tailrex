// Serves the rex-web PWA and relays its WebSockets to the local Rex server.
//
// Put it behind `tailscale serve` so that phones on the tailnet can reach
// it. Rex refuses WebSockets whose Origin isn't its own, so a page can't
// talk to Rex directly; this server relays /api/control and /api/data over
// Rex's Unix socket instead, and does its own checks:
//   - Origin must be this server's own host (no cross-site WebSockets).
//   - Through tailscale serve, Tailscale-User-Login must be an allowed login.
//   - Without tailscale serve, only loopback connections are accepted.

import type { ServerWebSocket } from "bun";
import { join, normalize } from "node:path";
import { macIdleSeconds, startNotifier } from "./notify";
import { rexSocketPath, rexSocketUrl } from "./rexsocket";
import { upload } from "./upload";

const root = join(import.meta.dir, "..");
const dist = join(root, "dist");
const port = Number(process.env.REX_WEB_PORT ?? 7298);
const host = process.env.REX_WEB_HOST ?? "127.0.0.1";
const stateDir = join(root, ".rex-web");
const upstream = rexSocketUrl(rexSocketPath(), stateDir);
const notifier = await startNotifier({ stateDir, controlUrl: upstream("/api/control") });

const allowedLogins = new Set(
  (process.env.REX_WEB_ALLOWED_LOGINS ?? (await tailscaleSelfLogin()) ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
);

async function tailscaleSelfLogin(): Promise<string | null> {
  try {
    const p = Bun.spawn(["tailscale", "status", "--self", "--json"], { stdout: "pipe", stderr: "ignore" });
    const j = JSON.parse(await new Response(p.stdout).text());
    const uid = j.Self?.UserID;
    return j.User?.[uid]?.LoginName ?? null;
  } catch {
    return null;
  }
}

type Who = { ok: true; who: string } | { ok: false; why: string };

function authorize(req: Request, server: Bun.Server<WsData>): Who {
  const login = req.headers.get("tailscale-user-login");
  if (login) {
    if (allowedLogins.has(login.toLowerCase())) return { ok: true, who: login };
    return { ok: false, why: `login ${login} is not allowed` };
  }
  const forwarded = req.headers.get("x-forwarded-for");
  const addr = server.requestIP(req)?.address ?? "";
  const loopback = addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
  if (!forwarded && loopback) return { ok: true, who: "local" };
  return { ok: false, why: "not a tailnet request from an allowed user" };
}

function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host === req.headers.get("host");
  } catch {
    return false;
  }
}

type WsData = { path: "/api/control" | "/api/data"; protocol: string; who: string };
type Relay = { up: WebSocket; queue: (string | ArrayBufferLike | Uint8Array)[]; open: boolean };
const relays = new WeakMap<ServerWebSocket<WsData>, Relay>();

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

const server = Bun.serve<WsData>({
  hostname: host,
  port,
  async fetch(req, server) {
    const url = new URL(req.url);
    const auth = authorize(req, server);
    if (!auth.ok) return new Response(`forbidden: ${auth.why}\n`, { status: 403 });

    if (url.pathname === "/api/control" || url.pathname === "/api/data") {
      if (!sameOrigin(req)) return new Response("forbidden: bad origin\n", { status: 403 });
      const protocol = (req.headers.get("sec-websocket-protocol") ?? "").split(",")[0]!.trim();
      const ok = server.upgrade(req, {
        data: { path: url.pathname, protocol, who: auth.who },
        headers: protocol ? { "Sec-WebSocket-Protocol": protocol } : {},
      });
      return ok ? undefined : new Response("expected a WebSocket\n", { status: 400 });
    }

    if (url.pathname === "/api/whoami") return Response.json({ who: auth.who });

    // Seconds since this Mac's keyboard or mouse was used, so the app can give
    // a pane back to the Mac while someone is working on it.
    if (url.pathname === "/api/mac-idle") return Response.json({ idle: await macIdleSeconds() }, { headers: { "cache-control": "no-store" } });

    if (url.pathname === "/api/upload" && req.method === "POST") {
      if (!sameOrigin(req)) return new Response("forbidden: bad origin\n", { status: 403 });
      return upload(req);
    }

    if (url.pathname === "/api/push/key") return Response.json({ publicKey: notifier.publicKey });
    if (url.pathname.startsWith("/api/push/") && req.method === "POST") {
      // A cross-site page can POST without CORS; require our own Origin.
      if (!sameOrigin(req)) return new Response("forbidden: bad origin\n", { status: 403 });
      const body: any = await req.json().catch(() => null);
      if (url.pathname === "/api/push/act") {
        if (typeof body?.token !== "string" || typeof body?.action !== "string") return new Response("bad request\n", { status: 400 });
        return Response.json(await notifier.act(body.token, body.action));
      }
      const endpoint = typeof body?.endpoint === "string" ? body.endpoint : "";
      if (!endpoint.startsWith("https://")) return new Response("bad subscription\n", { status: 400 });
      if (url.pathname === "/api/push/subscribe") {
        if (typeof body?.keys?.p256dh !== "string" || !body.keys.p256dh || typeof body?.keys?.auth !== "string" || !body.keys.auth) {
          return new Response("bad subscription\n", { status: 400 });
        }
        await notifier.subscribe(body);
      }
      else if (url.pathname === "/api/push/unsubscribe") await notifier.unsubscribe(endpoint);
      else if (url.pathname === "/api/push/test") await notifier.test(endpoint);
      else return new Response("not found\n", { status: 404 });
      return Response.json({ ok: true });
    }

    let path = normalize(decodeURIComponent(url.pathname));
    if (path.endsWith("/")) path += "index.html";
    const file = Bun.file(join(dist, path));
    if (!path.startsWith("/") || path.includes("..") || !(await file.exists())) {
      return new Response("not found\n", { status: 404 });
    }
    const ext = path.slice(path.lastIndexOf("."));
    // File names aren't hashed, so every file revalidates. No other site may
    // frame the app: a page open on this Mac could overlay it and steal taps
    // on a terminal (clickjacking).
    const headers = {
      "content-type": types[ext] ?? "application/octet-stream",
      "cache-control": "no-cache",
      "content-security-policy": "frame-ancestors 'self'",
      "x-frame-options": "SAMEORIGIN",
    };
    return new Response(file, { headers });
  },
  websocket: {
    maxPayloadLength: 4 * 1024 * 1024,
    open(ws) {
      const up = new WebSocket(upstream(ws.data.path), ws.data.protocol ? [ws.data.protocol] : []);
      up.binaryType = "arraybuffer";
      const relay: Relay = { up, queue: [], open: false };
      relays.set(ws, relay);
      up.onopen = () => {
        relay.open = true;
        for (const m of relay.queue) up.send(m as any);
        relay.queue = [];
      };
      up.onmessage = (ev) => {
        if (typeof ev.data === "string") ws.sendText(ev.data);
        else ws.sendBinary(new Uint8Array(ev.data as ArrayBuffer));
      };
      up.onclose = (ev) => {
        // 1005 and 1006 can't be sent in a close frame. Report them as 4006,
        // which the app treats as a dropped connection and resumes.
        const code = ev.code === 1005 || ev.code === 1006 ? 4006 : ev.code;
        try {
          ws.close(code, ev.reason);
        } catch {
          ws.terminate();
        }
      };
      up.onerror = () => {};
    },
    message(ws, msg) {
      const relay = relays.get(ws);
      if (!relay) return;
      const data = typeof msg === "string" ? msg : new Uint8Array(msg);
      if (relay.open) relay.up.send(data as any);
      else relay.queue.push(data);
    },
    close(ws, code) {
      const relay = relays.get(ws);
      if (!relay) return;
      relays.delete(ws);
      // A clean close ends the Rex client or stream. Anything else drops the
      // upstream without a close frame, so Rex keeps it for a resume.
      if (code === 1000) relay.up.close(1000);
      else (relay.up as any).terminate?.() ?? relay.up.close(4006);
    },
  },
});

console.log(`rex-web on http://${server.hostname}:${server.port}`);
console.log(`allowed tailnet logins: ${[...allowedLogins].join(", ") || "(none)"}`);
