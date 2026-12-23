import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { PortlessSnapshot } from "../server/portless";
import {
  PREVIEW_ENTER_PATH,
  createPreviewService,
  resolvePreviewUrl,
  rewriteDownstreamResponseHeaders,
  rewriteUpstreamRequestHeaders,
  sameOriginPath,
  type PreviewService,
  type PreviewTailscaleAdapter,
} from "../server/preview";
import {
  chooseHttpsPort,
  loadPortlessPortMap,
  pickEvictionCandidate,
} from "../server/preview-ports";
import { inspectTailscaleServePorts } from "../server/tailscale";
import { createUpstreamWebSocket } from "../server/ws-relay";
import type { ActivePortTarget } from "../web/src/core/ports";

const cleanups: (() => void)[] = [];

function makeTempStateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tailrex-preview-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function emptyPortlessSnapshot(): PortlessSnapshot {
  return {
    routesByPort: new Map(),
    routesByHostname: new Map(),
    proxyPorts: new Set(),
    tls: false,
  };
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!();
  }
});

describe("preview helpers", () => {
  test("resolvePreviewUrl handles local HTTP, IPv6 host, and Tailscale HTTPS", () => {
    const localReq = new Request("http://127.0.0.1:7298/api/preview/select", {
      headers: { host: "127.0.0.1:7298" },
    });
    expect(
      resolvePreviewUrl(localReq, {
        previewPort: 7299,
        previewHttpsPort: 7444,
        path: "/foo?a=1",
      }),
    ).toBe("http://127.0.0.1:7299/foo?a=1");

    const ipv6Req = new Request("http://[::1]:7298/api/preview/select", {
      headers: { host: "[::1]:7298" },
    });
    expect(
      resolvePreviewUrl(ipv6Req, { previewPort: 7299, previewHttpsPort: 7444 }),
    ).toBe("http://[::1]:7299/");

    const tailscaleReq = new Request(
      "http://127.0.0.1:7298/api/preview/select",
      {
        headers: {
          host: "mac.tailnet.ts.net:7443",
          "tailscale-user-login": "alice@example.com",
          "x-forwarded-proto": "https",
        },
      },
    );
    expect(
      resolvePreviewUrl(tailscaleReq, {
        previewPort: 7299,
        previewHttpsPort: 7444,
        path: "/",
      }),
    ).toBe("https://mac.tailnet.ts.net:7444/");
  });

  test("rewriteUpstreamRequestHeaders strips Tailscale/hop-by-hop/encoding headers and rewrites Host/Origin/Referer", () => {
    const incoming = new Headers({
      host: "mac.tailnet.ts.net:7444",
      origin: "https://mac.tailnet.ts.net:7444",
      referer: "https://mac.tailnet.ts.net:7444/dashboard?tab=1",
      "tailscale-user-login": "alice@example.com",
      "tailscale-user-name": "Alice",
      "accept-encoding": "gzip, br",
      connection: "keep-alive, x-custom-hop",
      "x-custom-hop": "secret",
      "x-app-header": "ok",
    });

    const rewritten = rewriteUpstreamRequestHeaders(
      incoming,
      5173,
      "https://mac.tailnet.ts.net:7444",
    );
    expect(rewritten.get("host")).toBe("localhost:5173");
    expect(rewritten.get("origin")).toBe("http://localhost:5173");
    expect(rewritten.get("referer")).toBe(
      "http://localhost:5173/dashboard?tab=1",
    );
    expect(rewritten.has("tailscale-user-login")).toBe(false);
    expect(rewritten.has("tailscale-user-name")).toBe(false);
    expect(rewritten.has("accept-encoding")).toBe(false);
    expect(rewritten.has("connection")).toBe(false);
    expect(rewritten.has("x-custom-hop")).toBe(false);
    expect(rewritten.get("x-app-header")).toBe("ok");
  });

  test("rewriteDownstreamResponseHeaders rewrites Location, strips localhost Cookie domain, and drops content-encoding", () => {
    const upstream = new Headers({
      location: "http://localhost:5173/login?next=/app",
      "content-encoding": "gzip",
      "content-length": "123",
      "content-type": "text/html",
    });
    upstream.append("set-cookie", "a=1; Path=/; Domain=localhost; HttpOnly");
    upstream.append("set-cookie", "b=2; Path=/; Domain=127.0.0.1");

    const rewritten = rewriteDownstreamResponseHeaders(
      upstream,
      5173,
      "https://mac.tailnet.ts.net:7444",
    );
    expect(rewritten.get("location")).toBe(
      "https://mac.tailnet.ts.net:7444/login?next=/app",
    );
    expect(rewritten.has("content-encoding")).toBe(false);
    expect(rewritten.has("content-length")).toBe(false);
    expect(rewritten.get("x-robots-tag")).toBe("noindex");
    expect(rewritten.getSetCookie()).toEqual([
      "a=1; Path=/; HttpOnly",
      "b=2; Path=/",
    ]);
  });
});

describe("preview server integration", () => {
  function startUpstreamApp(label: string) {
    const server = Bun.serve<{ host: string }>({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req, srv): Response | Promise<Response> | undefined {
        const url = new URL(req.url);
        if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
          const proto = req.headers.get("sec-websocket-protocol");
          if (
            srv.upgrade(req, {
              data: { host: req.headers.get("host") ?? "" },
              headers: proto ? { "Sec-WebSocket-Protocol": proto } : {},
            })
          ) {
            return;
          }
          return new Response("bad ws", { status: 400 });
        }
        if (url.pathname === "/redirect") {
          return new Response(null, {
            status: 302,
            headers: { location: `http://localhost:${srv.port}/after` },
          });
        }
        if (url.pathname === "/gzip") {
          return new Response(gzipSync(`compressed-${label}`), {
            headers: {
              "content-type": "text/plain",
              "content-encoding": "gzip",
            },
          });
        }
        if (url.pathname === "/cookies") {
          const headers = new Headers({ "content-type": "text/plain" });
          headers.append("set-cookie", "s1=one; Path=/; Domain=localhost");
          headers.append("set-cookie", "s2=two; Path=/");
          return new Response("ok", { headers });
        }
        if (url.pathname === "/echo" && req.method === "POST") {
          return req.text().then((body) =>
            Response.json({
              label,
              host: req.headers.get("host"),
              hasTailscaleHeader: req.headers.has("tailscale-user-login"),
              body,
            }),
          );
        }
        return new Response(`hello from ${label}`, {
          headers: { "content-type": "text/plain" },
        });
      },
      websocket: {
        message(ws, message) {
          if (typeof message === "string") {
            ws.send(`${label}:${message}:${ws.data.host}`);
          } else {
            ws.send(message);
          }
        },
      },
    });
    cleanups.push(() => void server.stop(true));
    return server;
  }

  test("proxies HTTP/WebSocket, enforces auth & allowlist, clears site data on switch, and detects stopped port", async () => {
    const app1 = startUpstreamApp("app1");
    const app2 = startUpstreamApp("app2");
    const activePorts = new Map<number, ActivePortTarget>([
      [
        app1.port!,
        { port: app1.port!, connectHost: "127.0.0.1", blockId: "b1" },
      ],
      [
        app2.port!,
        { port: app2.port!, connectHost: "127.0.0.1", blockId: "b2" },
      ],
    ]);

    const preview: PreviewService = createPreviewService({
      hostname: "127.0.0.1",
      previewPort: 0,
      previewHttpsPort: 7444,
      excludedPorts: new Set([7298, 7299]),
      allowedLogins: new Set(["alice@example.com"]),
      findListeningPort: (port) => activePorts.get(port) ?? null,
      refreshPorts: async () => {},
    });
    cleanups.push(() => preview.stop());

    const baseUrl = `http://127.0.0.1:${preview.port}`;

    // 1. No port selected yet -> 404
    const initialRes = await fetch(`${baseUrl}/`);
    expect(initialRes.status).toBe(404);

    // 2. Unauthorized Tailscale login -> 403
    const forbiddenRes = await fetch(`${baseUrl}/`, {
      headers: { "tailscale-user-login": "eve@example.com" },
    });
    expect(forbiddenRes.status).toBe(403);

    // 3. Unknown or excluded port -> rejected
    const selectReq = new Request("http://127.0.0.1:7298/api/preview/select", {
      headers: { host: "127.0.0.1:7298" },
    });
    expect(await preview.selectPort({ port: 7298 }, selectReq)).toEqual({
      ok: false,
      status: 400,
      message: "invalid port",
    });
    expect(await preview.selectPort({ port: 65000 }, selectReq)).toEqual({
      ok: false,
      status: 404,
      message: "port is not listening in Rex",
    });

    // 4. Select app1 -> enter URL, then re-select app1 -> root URL
    const selected1 = await preview.selectPort(
      { port: app1.port!, blockId: "b1" },
      selectReq,
    );
    expect(selected1).toEqual({
      ok: true,
      port: app1.port!,
      url: `${baseUrl}${PREVIEW_ENTER_PATH}?gen=1`,
      generation: 1,
    });
    const reselected1 = await preview.selectPort(
      { port: app1.port!, blockId: "b1" },
      selectReq,
    );
    expect(reselected1).toEqual({
      ok: true,
      port: app1.port!,
      url: `${baseUrl}/`,
      generation: 1,
    });

    // 5. Enter endpoint under HTTPS clears site data and redirects to /
    const enterRes = await fetch(`${baseUrl}${PREVIEW_ENTER_PATH}?gen=1`, {
      headers: {
        host: "mac.tailnet.ts.net:7444",
        "tailscale-user-login": "alice@example.com",
        "x-forwarded-proto": "https",
      },
      redirect: "manual",
    });
    expect(enterRes.status).toBe(302);
    expect(enterRes.headers.get("location")).toBe("/");
    expect(enterRes.headers.get("clear-site-data")).toBe(
      '"cache", "cookies", "storage"',
    );

    // 6. HTTP proxy checks: plain GET, POST body + Host/Tailscale header handling, gzip, redirect, cookies
    expect(await (await fetch(`${baseUrl}/`)).text()).toBe("hello from app1");

    const postRes = await fetch(`${baseUrl}/echo`, {
      method: "POST",
      headers: {
        "tailscale-user-login": "alice@example.com",
        "content-type": "text/plain",
      },
      body: "ping-body",
    });
    expect(await postRes.json()).toEqual({
      label: "app1",
      host: `localhost:${app1.port!}`,
      hasTailscaleHeader: false,
      body: "ping-body",
    });

    const gzipRes = await fetch(`${baseUrl}/gzip`);
    expect(gzipRes.headers.has("content-encoding")).toBe(false);
    expect(await gzipRes.text()).toBe("compressed-app1");

    const redirRes = await fetch(`${baseUrl}/redirect`, { redirect: "manual" });
    expect(redirRes.status).toBe(302);
    expect(redirRes.headers.get("location")).toBe(`${baseUrl}/after`);

    const cookieRes = await fetch(`${baseUrl}/cookies`);
    expect(cookieRes.headers.getSetCookie()).toEqual([
      "s1=one; Path=/",
      "s2=two; Path=/",
    ]);

    // 7. WebSocket proxy (text, binary, subprotocol)
    const wsResult = await new Promise<{
      protocol: string;
      text: string;
      binary: number[];
    }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${preview.port}/ws`, [
        "vite-hmr",
      ]);
      ws.binaryType = "arraybuffer";
      let text = "";
      ws.onopen = () => {
        ws.send("hello");
        ws.send(new Uint8Array([1, 2, 3]));
      };
      ws.onmessage = (event) => {
        if (typeof event.data === "string") {
          text = event.data;
        } else {
          const binary = [...new Uint8Array(event.data as ArrayBuffer)];
          const protocol = ws.protocol;
          ws.close(1000);
          resolve({ protocol, text, binary });
        }
      };
      ws.onerror = () => reject(new Error("ws failed"));
    });
    expect(wsResult).toEqual({
      protocol: "vite-hmr",
      text: `app1:hello:localhost:${app1.port!}`,
      binary: [1, 2, 3],
    });

    // 8. Switch to app2 increments generation and returns new enter URL
    const selected2 = await preview.selectPort(
      { port: app2.port!, blockId: "b2" },
      selectReq,
    );
    expect(selected2).toEqual({
      ok: true,
      port: app2.port!,
      url: `${baseUrl}${PREVIEW_ENTER_PATH}?gen=2`,
      generation: 2,
    });
    expect(await (await fetch(`${baseUrl}/`)).text()).toBe("hello from app2");

    // 9. Runtime expiry: once port disappears from Rex, proxy stops forwarding and returns 502
    activePorts.delete(app2.port!);
    const expiredRes = await fetch(`${baseUrl}/`);
    expect(expiredRes.status).toBe(502);
  });
});

describe("preview destination path", () => {
  test("sameOriginPath keeps in-app paths and refuses other origins", () => {
    expect(sameOriginPath("/a?b=1#c")).toBe("/a?b=1#c");
    for (const unsafe of [
      undefined,
      "",
      "https://evil.example/",
      "//evil.example/",
      "/\\evil.example/",
      "/.//evil.example/",
    ])
      expect(sameOriginPath(unsafe)).toBe("/");
  });

  test("selectPort opens the requested path, through the enter URL on a switch", async () => {
    const target = { port: 18800, connectHost: "127.0.0.1", blockId: "b1" };
    const preview = createPreviewService({
      hostname: "127.0.0.1",
      previewPort: 0,
      previewHttpsPort: 7444,
      excludedPorts: new Set(),
      allowedLogins: new Set(),
      findListeningPort: () => target,
      refreshPorts: async () => {},
    });
    cleanups.push(() => preview.stop());
    const base = `http://127.0.0.1:${preview.port}`;
    const req = new Request("http://127.0.0.1:7298/api/preview/select");
    const select = async () => {
      const result = await preview.selectPort(
        { port: 18800, path: "/docs?q=1#top" },
        req,
      );
      if (!result.ok) throw new Error(result.message);
      return result.url;
    };

    const entered = await fetch(await select(), { redirect: "manual" });
    expect(entered.status).toBe(302);
    expect(entered.headers.get("location")).toBe("/docs?q=1#top");
    expect(await select()).toBe(`${base}/docs?q=1#top`);
  });

  test("selectPort opens the requested path on a published HTTPS port", async () => {
    const preview = createPreviewService({
      hostname: "127.0.0.1",
      previewPort: 0,
      previewHttpsPort: 7444,
      excludedPorts: new Set(),
      allowedLogins: new Set(["alice@example.com"]),
      pruneIntervalMs: 0,
      readPortless: emptyPortlessSnapshot,
      tailscale: {
        inspect: async () => null,
        publish: async () => true,
        unpublish: async () => true,
      },
      findListeningPort: (port) => ({
        port,
        connectHost: "127.0.0.1",
        blockId: "b1",
      }),
      refreshPorts: async () => {},
    });
    cleanups.push(() => preview.stop());
    const req = new Request("https://mac.tailnet.ts.net:7443/", {
      headers: {
        host: "mac.tailnet.ts.net:7443",
        "x-forwarded-proto": "https",
      },
    });
    for (const path of ["/first", "/second?x=1"]) {
      const result = await preview.selectPort({ port: 18800, path }, req);
      expect(result.ok && result.url).toBe(
        `https://mac.tailnet.ts.net:18800${path}`,
      );
    }
  });
});

describe("tailscale serve inspection and port allocation", () => {
  test("inspectTailscaleServePorts distinguishes owned preview ports from external services", () => {
    const inspection = inspectTailscaleServePorts(
      {
        TCP: {
          "7443": { HTTPS: true },
          "7444": { HTTPS: true },
          "3000": { HTTPS: true },
          "8443": { HTTPS: true },
          "9000": { HTTPS: true },
        },
        Web: {
          "mac.ts.net:7443": {
            Handlers: { "/": { Proxy: "http://127.0.0.1:7298" } },
          },
          "mac.ts.net:7444": {
            Handlers: { "/": { Proxy: "http://127.0.0.1:7299" } },
          },
          "mac.ts.net:3000": {
            Handlers: { "/": { Proxy: "http://127.0.0.1:7299/" } },
          },
          "mac.ts.net:8443": {
            Handlers: { "/": { Proxy: "http://127.0.0.1:8791" } },
          },
          "mac.ts.net:9000": {
            Handlers: {
              "/": { Proxy: "http://127.0.0.1:7299" },
              "/extra": { Text: "hi" },
            },
          },
        },
      },
      "http://127.0.0.1:7299",
    );

    expect([...inspection.ownedHttpsPorts].sort((a, b) => a - b)).toEqual([
      3000, 7444,
    ]);
    expect([...inspection.occupiedPorts].sort((a, b) => a - b)).toEqual([
      3000, 7443, 7444, 8443, 9000,
    ]);
  });

  test("chooseHttpsPort maps same port, avoids collisions and privileged ports, and persists portless names", () => {
    const reserved = new Set([7298, 7299, 7443]);
    const occupied = new Set([8443]);
    const active = new Set<number>();

    expect(
      chooseHttpsPort({
        localPort: 3000,
        fallbackBasePort: 7444,
        reservedPorts: reserved,
        occupiedExternalPorts: occupied,
        activeHttpsPorts: active,
      }),
    ).toEqual({ httpsPort: 3000, persistedChanged: false });

    expect(
      chooseHttpsPort({
        localPort: 8443,
        fallbackBasePort: 7444,
        reservedPorts: reserved,
        occupiedExternalPorts: occupied,
        activeHttpsPorts: active,
      }),
    ).toEqual({ httpsPort: 7444, persistedChanged: false });

    expect(
      chooseHttpsPort({
        localPort: 80,
        fallbackBasePort: 7444,
        reservedPorts: reserved,
        occupiedExternalPorts: occupied,
        activeHttpsPorts: active,
      }),
    ).toEqual({ httpsPort: 7444, persistedChanged: false });

    const persisted = new Map<string, number>();
    const firstPortless = chooseHttpsPort({
      localPort: 4127,
      portlessHost: "myapp.localhost",
      fallbackBasePort: 7444,
      reservedPorts: reserved,
      occupiedExternalPorts: occupied,
      activeHttpsPorts: active,
      persistedPortlessPorts: persisted,
    });
    expect(firstPortless.persistedChanged).toBe(true);
    expect(firstPortless.httpsPort).toBeGreaterThanOrEqual(7450);

    persisted.set("myapp.localhost", firstPortless.httpsPort);
    const secondPortless = chooseHttpsPort({
      localPort: 4519,
      portlessHost: "myapp.localhost",
      fallbackBasePort: 7444,
      reservedPorts: reserved,
      occupiedExternalPorts: occupied,
      activeHttpsPorts: active,
      persistedPortlessPorts: persisted,
    });
    expect(secondPortless).toEqual({
      httpsPort: firstPortless.httpsPort,
      persistedChanged: false,
    });
  });

  test("pickEvictionCandidate prefers stopped routes before active LRU", () => {
    expect(
      pickEvictionCandidate([
        { id: "a", stoppedSince: null, lastAccessedAt: 10 },
        { id: "b", stoppedSince: 50, lastAccessedAt: 100 },
        { id: "c", stoppedSince: 20, lastAccessedAt: 200 },
      ])?.id,
    ).toBe("c");

    expect(
      pickEvictionCandidate([
        { id: "a", stoppedSince: null, lastAccessedAt: 30 },
        { id: "b", stoppedSince: null, lastAccessedAt: 10 },
      ])?.id,
    ).toBe("b");
  });
});

describe("multi-port and portless preview integration", () => {
  function startEchoApp(label: string) {
    const server = Bun.serve<{ host: string; origin: string }>({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req, srv): Response | undefined {
        const url = new URL(req.url);
        if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
          if (
            srv.upgrade(req, {
              data: {
                host: req.headers.get("host") ?? "",
                origin: req.headers.get("origin") ?? "",
              },
            })
          ) {
            return;
          }
          return new Response("bad ws", { status: 400 });
        }
        if (url.pathname === "/redirect-self") {
          return new Response(null, {
            status: 302,
            headers: {
              location: `https://${req.headers.get("host")}/done`,
            },
          });
        }
        if (url.pathname === "/redirect-api") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://api.myapp.localhost/auth" },
          });
        }
        if (url.pathname === "/cookies") {
          const headers = new Headers({ "content-type": "text/plain" });
          headers.append(
            "set-cookie",
            "sid=abc; Path=/; Domain=myapp.localhost",
          );
          return new Response("ok", { headers });
        }
        return Response.json({
          label,
          host: req.headers.get("host"),
          origin: req.headers.get("origin"),
          xfProto: req.headers.get("x-forwarded-proto"),
        });
      },
      websocket: {
        message(ws, message) {
          ws.send(`${label}:${String(message)}:${ws.data.host}`);
        },
      },
    });
    cleanups.push(() => void server.stop(true));
    return server;
  }

  function createFakeTailscale(initialExternalOccupied: number[] = []) {
    const owned = new Map<number, string>([[7444, "http://127.0.0.1:0"]]);
    const external = new Set<number>(initialExternalOccupied);
    const publishedCalls: number[] = [];
    const unpublishedCalls: number[] = [];

    const adapter: PreviewTailscaleAdapter = {
      async inspect() {
        return {
          ownedHttpsPorts: new Set(owned.keys()),
          occupiedPorts: new Set([...owned.keys(), ...external]),
        };
      },
      async publish(httpsPort, targetUrl) {
        if (external.has(httpsPort)) return false;
        owned.set(httpsPort, targetUrl);
        publishedCalls.push(httpsPort);
        return true;
      },
      async unpublish(httpsPort) {
        owned.delete(httpsPort);
        unpublishedCalls.push(httpsPort);
        return true;
      },
    };
    return { adapter, owned, external, publishedCalls, unpublishedCalls };
  }

  test("serves multiple ports concurrently with isolated WS, collision fallback, eviction, and prune", async () => {
    const app1 = startEchoApp("app1");
    const app2 = startEchoApp("app2");
    const app3 = startEchoApp("app3");
    const activePorts = new Map<number, ActivePortTarget>([
      [
        app1.port!,
        { port: app1.port!, connectHost: "127.0.0.1", blockId: "b1" },
      ],
      [
        app2.port!,
        { port: app2.port!, connectHost: "127.0.0.1", blockId: "b2" },
      ],
      [
        app3.port!,
        { port: app3.port!, connectHost: "127.0.0.1", blockId: "b3" },
      ],
    ]);
    const fakeTs = createFakeTailscale([app2.port!]);
    fakeTs.owned.set(9999, "http://127.0.0.1:0");

    let clock = 1_000;
    const preview = createPreviewService({
      hostname: "127.0.0.1",
      previewPort: 0,
      previewHttpsPort: 7444,
      tailrexHttpsPort: 7443,
      excludedPorts: new Set([7298, 7299]),
      allowedLogins: new Set(["alice@example.com"]),
      stateDir: makeTempStateDir(),
      maxPorts: 2,
      idlePruneMs: 5_000,
      pruneIntervalMs: 0,
      now: () => clock,
      tailscale: fakeTs.adapter,
      readPortless: emptyPortlessSnapshot,
      findListeningPort: (port) => activePorts.get(port) ?? null,
      refreshPorts: async () => {},
    });
    cleanups.push(() => preview.stop());

    // Startup reconciliation removes stale owned dynamic port 9999 but keeps 7444
    expect(await preview.reconcileTailscaleServe()).toEqual([9999]);
    expect(fakeTs.owned.has(7444)).toBe(true);

    const httpsSelectReq = new Request(
      "https://mac.tailnet.ts.net:7443/api/preview/select",
      {
        headers: {
          host: "mac.tailnet.ts.net:7443",
          "tailscale-user-login": "alice@example.com",
          "x-forwarded-proto": "https",
        },
      },
    );

    // Select app1 -> gets its own port (same as app1.port)
    const sel1 = await preview.selectPort(
      { port: app1.port!, blockId: "b1" },
      httpsSelectReq,
    );
    expect(sel1.ok).toBe(true);
    if (!sel1.ok) throw new Error("sel1 failed");
    expect(sel1.httpsPort).toBe(app1.port!);
    expect(sel1.url).toBe(`https://mac.tailnet.ts.net:${app1.port!}/`);

    // Select app2 (collides with external occupied) -> falls back to 7444 without closing app1 WS
    const ws1 = createUpstreamWebSocket(`ws://127.0.0.1:${preview.port}/ws`, {
      headers: {
        host: `mac.tailnet.ts.net:${app1.port!}`,
        "tailscale-user-login": "alice@example.com",
        "x-forwarded-proto": "https",
      },
    });
    await new Promise<void>((resolve, reject) => {
      ws1.onopen = () => resolve();
      ws1.onerror = () => reject(new Error("ws1 failed"));
    });
    let ws1Closed = false;
    ws1.onclose = () => {
      ws1Closed = true;
    };

    clock = 2_000;
    const sel2 = await preview.selectPort(
      { port: app2.port!, blockId: "b2" },
      httpsSelectReq,
    );
    expect(sel2.ok).toBe(true);
    if (!sel2.ok) throw new Error("sel2 failed");
    expect(sel2.httpsPort).toBe(7444);
    expect(sel2.url).toBe("https://mac.tailnet.ts.net:7444/");
    expect(ws1Closed).toBe(false);

    // Both routes serve simultaneously based on Host port
    const res1 = await fetch(`http://127.0.0.1:${preview.port}/`, {
      headers: {
        host: `mac.tailnet.ts.net:${app1.port!}`,
        "tailscale-user-login": "alice@example.com",
        "x-forwarded-proto": "https",
      },
    });
    expect(((await res1.json()) as { label: string }).label).toBe("app1");

    const res2 = await fetch(`http://127.0.0.1:${preview.port}/`, {
      headers: {
        host: "mac.tailnet.ts.net:7444",
        "tailscale-user-login": "alice@example.com",
        "x-forwarded-proto": "https",
      },
    });
    expect(((await res2.json()) as { label: string }).label).toBe("app2");

    // Select app3 -> exceeds maxPorts (2); app1 (oldest LRU) is evicted and its WS is closed
    clock = 3_000;
    const sel3 = await preview.selectPort(
      { port: app3.port!, blockId: "b3" },
      httpsSelectReq,
    );
    expect(sel3.ok).toBe(true);
    await Bun.sleep(30);
    expect(ws1Closed).toBe(true);
    expect(fakeTs.unpublishedCalls).toContain(app1.port!);

    // Stop app2 and verify pruneStoppedRoutes unpublishes after idlePruneMs
    activePorts.delete(app2.port!);
    clock = 4_000;
    expect(await preview.pruneStoppedRoutes()).toEqual([]);
    clock = 10_000;
    expect(await preview.pruneStoppedRoutes()).toEqual([7444]);

    // Close app3 explicitly
    const closed = await preview.closePort({ httpsPort: app3.port! });
    expect(closed).toEqual({ ok: true, closedHttpsPort: app3.port! });
    expect(preview.listActive()).toEqual([]);
  });

  function openPreviewWebSocket(
    previewPort: number,
    headers: Record<string, string>,
  ): Promise<"open" | "rejected"> {
    return new Promise((resolve) => {
      const ws = createUpstreamWebSocket(`ws://127.0.0.1:${previewPort}/hmr`, {
        headers,
      });
      ws.onopen = () => {
        ws.close(1000);
        resolve("open");
      };
      ws.onerror = () => resolve("rejected");
    });
  }

  test("WebSocket upgrades accept only the preview's own origin, peer previews, and clients without Origin", async () => {
    const web = startEchoApp("web");
    const api = startEchoApp("api");
    const activePorts = new Map<number, ActivePortTarget>([
      [web.port!, { port: web.port!, connectHost: "127.0.0.1", blockId: "b1" }],
      [api.port!, { port: api.port!, connectHost: "127.0.0.1", blockId: "b2" }],
    ]);
    const portless: PortlessSnapshot = {
      ...emptyPortlessSnapshot(),
      routesByPort: new Map([
        [
          api.port!,
          {
            hostname: "api.myapp.localhost",
            displayName: "api.myapp",
            port: api.port!,
          },
        ],
      ]),
      proxyPorts: new Set([443]),
      tls: true,
    };
    const preview = createPreviewService({
      hostname: "127.0.0.1",
      previewPort: 0,
      previewHttpsPort: 7444,
      tailrexHttpsPort: 7443,
      excludedPorts: new Set([7298, 7299]),
      allowedLogins: new Set(["alice@example.com"]),
      stateDir: makeTempStateDir(),
      pruneIntervalMs: 0,
      tailscale: createFakeTailscale().adapter,
      readPortless: () => portless,
      findListeningPort: (port) => activePorts.get(port) ?? null,
      refreshPorts: async () => {},
    });
    cleanups.push(() => preview.stop());

    const tailnetHeaders = (httpsPort: number) => ({
      host: `mac.tailnet.ts.net:${httpsPort}`,
      "tailscale-user-login": "alice@example.com",
      "x-forwarded-proto": "https",
    });
    const selWeb = await preview.selectPort(
      { port: web.port!, blockId: "b1" },
      new Request("https://mac.tailnet.ts.net:7443/", {
        headers: tailnetHeaders(7443),
      }),
    );
    const selApi = await preview.selectPort(
      { port: api.port!, blockId: "b2" },
      new Request("https://mac.tailnet.ts.net:7443/", {
        headers: tailnetHeaders(7443),
      }),
    );
    await preview.selectPort(
      { port: web.port!, blockId: "b1" },
      new Request("http://127.0.0.1:7298/", {
        headers: { host: "127.0.0.1:7298" },
      }),
    );
    if (!selWeb.ok || !selApi.ok) throw new Error("select failed");
    const webOrigin = `https://mac.tailnet.ts.net:${selWeb.httpsPort!}`;
    const localHost = `127.0.0.1:${preview.port}`;

    const outcomes = {
      sameOrigin: await openPreviewWebSocket(preview.port, {
        ...tailnetHeaders(selWeb.httpsPort!),
        origin: webOrigin,
      }),
      peerPreviewToPortless: await openPreviewWebSocket(preview.port, {
        ...tailnetHeaders(selApi.httpsPort!),
        origin: webOrigin,
      }),
      noOrigin: await openPreviewWebSocket(
        preview.port,
        tailnetHeaders(selWeb.httpsPort!),
      ),
      localSameOrigin: await openPreviewWebSocket(preview.port, {
        host: localHost,
        origin: `http://${localHost}`,
      }),
      crossSite: await openPreviewWebSocket(preview.port, {
        ...tailnetHeaders(selWeb.httpsPort!),
        origin: "https://evil.example",
      }),
      opaqueOrigin: await openPreviewWebSocket(preview.port, {
        ...tailnetHeaders(selWeb.httpsPort!),
        origin: "null",
      }),
      downgradedScheme: await openPreviewWebSocket(preview.port, {
        ...tailnetHeaders(selWeb.httpsPort!),
        origin: `http://mac.tailnet.ts.net:${selWeb.httpsPort!}`,
      }),
      unpublishedPort: await openPreviewWebSocket(preview.port, {
        ...tailnetHeaders(selWeb.httpsPort!),
        origin: "https://mac.tailnet.ts.net:7443",
      }),
      localCrossSite: await openPreviewWebSocket(preview.port, {
        host: localHost,
        origin: "https://evil.example",
      }),
    };
    expect(outcomes).toEqual({
      sameOrigin: "open",
      peerPreviewToPortless: "open",
      noOrigin: "open",
      localSameOrigin: "open",
      crossSite: "rejected",
      opaqueOrigin: "rejected",
      downgradedScheme: "rejected",
      unpublishedPort: "rejected",
      localCrossSite: "rejected",
    });
  });

  test("portless routes persist HTTPS port, rewrite Host/redirects/cookies, and rebind after restart", async () => {
    const stateDir = makeTempStateDir();
    const webApp1 = startEchoApp("web-v1");
    const webApp2 = startEchoApp("web-v2");
    const apiApp = startEchoApp("api");

    const activePorts = new Map<number, ActivePortTarget>([
      [
        webApp1.port!,
        { port: webApp1.port!, connectHost: "127.0.0.1", blockId: "b1" },
      ],
      [
        apiApp.port!,
        { port: apiApp.port!, connectHost: "127.0.0.1", blockId: "b2" },
      ],
    ]);

    let portless: PortlessSnapshot = {
      routesByPort: new Map([
        [
          webApp1.port!,
          {
            hostname: "myapp.localhost",
            displayName: "myapp",
            port: webApp1.port!,
          },
        ],
        [
          apiApp.port!,
          {
            hostname: "api.myapp.localhost",
            displayName: "api.myapp",
            port: apiApp.port!,
          },
        ],
      ]),
      routesByHostname: new Map([
        [
          "myapp.localhost",
          {
            hostname: "myapp.localhost",
            displayName: "myapp",
            port: webApp1.port!,
          },
        ],
        [
          "api.myapp.localhost",
          {
            hostname: "api.myapp.localhost",
            displayName: "api.myapp",
            port: apiApp.port!,
          },
        ],
      ]),
      proxyPorts: new Set([443]),
      tls: true,
    };

    const fakeTs = createFakeTailscale();
    const preview = createPreviewService({
      hostname: "127.0.0.1",
      previewPort: 0,
      previewHttpsPort: 7444,
      tailrexHttpsPort: 7443,
      excludedPorts: new Set([7298, 7299]),
      allowedLogins: new Set(["alice@example.com"]),
      stateDir,
      pruneIntervalMs: 0,
      tailscale: fakeTs.adapter,
      readPortless: () => portless,
      findListeningPort: (port) => activePorts.get(port) ?? null,
      refreshPorts: async () => {},
    });
    cleanups.push(() => preview.stop());

    const httpsSelectReq = new Request(
      "https://mac.tailnet.ts.net:7443/api/preview/select",
      {
        headers: {
          host: "mac.tailnet.ts.net:7443",
          "tailscale-user-login": "alice@example.com",
          "x-forwarded-proto": "https",
        },
      },
    );

    const selWeb = await preview.selectPort(
      { port: webApp1.port!, blockId: "b1" },
      httpsSelectReq,
    );
    const selApi = await preview.selectPort(
      { port: apiApp.port!, blockId: "b2" },
      httpsSelectReq,
    );
    if (!selWeb.ok || !selApi.ok) throw new Error("select failed");
    expect(selWeb.portlessName).toBe("myapp");
    expect(selWeb.httpsPort).toBeGreaterThanOrEqual(7450);
    expect(loadPortlessPortMap(stateDir).get("myapp.localhost")).toBe(
      selWeb.httpsPort,
    );

    // Upstream receives portless Host + x-forwarded-proto: https
    const webEcho = await fetch(`http://127.0.0.1:${preview.port}/`, {
      headers: {
        host: `mac.tailnet.ts.net:${selWeb.httpsPort!}`,
        "tailscale-user-login": "alice@example.com",
        "x-forwarded-proto": "https",
      },
    });
    expect(await webEcho.json()).toEqual({
      label: "web-v1",
      host: "myapp.localhost",
      origin: null,
      xfProto: "https",
    });

    // Self & peer redirects rewrite cleanly; *.localhost cookie Domain is stripped
    const redirSelf = await fetch(
      `http://127.0.0.1:${preview.port}/redirect-self`,
      {
        headers: {
          host: `mac.tailnet.ts.net:${selWeb.httpsPort!}`,
          "tailscale-user-login": "alice@example.com",
          "x-forwarded-proto": "https",
        },
        redirect: "manual",
      },
    );
    expect(redirSelf.headers.get("location")).toBe(
      `https://mac.tailnet.ts.net:${selWeb.httpsPort!}/done`,
    );

    const redirPeer = await fetch(
      `http://127.0.0.1:${preview.port}/redirect-api`,
      {
        headers: {
          host: `mac.tailnet.ts.net:${selWeb.httpsPort!}`,
          "tailscale-user-login": "alice@example.com",
          "x-forwarded-proto": "https",
        },
        redirect: "manual",
      },
    );
    expect(redirPeer.headers.get("location")).toBe(
      `https://mac.tailnet.ts.net:${selApi.httpsPort!}/auth`,
    );

    const cookieRes = await fetch(`http://127.0.0.1:${preview.port}/cookies`, {
      headers: {
        host: `mac.tailnet.ts.net:${selWeb.httpsPort!}`,
        "tailscale-user-login": "alice@example.com",
        "x-forwarded-proto": "https",
      },
    });
    expect(cookieRes.headers.getSetCookie()).toEqual(["sid=abc; Path=/"]);

    // Restart myapp onto webApp2.port! -> same HTTPS port transparently rebinds
    activePorts.delete(webApp1.port!);
    activePorts.set(webApp2.port!, {
      port: webApp2.port!,
      connectHost: "127.0.0.1",
      blockId: "b1",
    });
    portless = {
      ...portless,
      routesByPort: new Map([
        [
          webApp2.port!,
          {
            hostname: "myapp.localhost",
            displayName: "myapp",
            port: webApp2.port!,
          },
        ],
        [
          apiApp.port!,
          {
            hostname: "api.myapp.localhost",
            displayName: "api.myapp",
            port: apiApp.port!,
          },
        ],
      ]),
      routesByHostname: new Map([
        [
          "myapp.localhost",
          {
            hostname: "myapp.localhost",
            displayName: "myapp",
            port: webApp2.port!,
          },
        ],
        [
          "api.myapp.localhost",
          {
            hostname: "api.myapp.localhost",
            displayName: "api.myapp",
            port: apiApp.port!,
          },
        ],
      ]),
    };

    const reboundRes = await fetch(`http://127.0.0.1:${preview.port}/`, {
      headers: {
        host: `mac.tailnet.ts.net:${selWeb.httpsPort!}`,
        "tailscale-user-login": "alice@example.com",
        "x-forwarded-proto": "https",
      },
    });
    expect(((await reboundRes.json()) as { label: string }).label).toBe(
      "web-v2",
    );

    // Re-selecting the restarted port returns the exact same HTTPS port without Clear-Site-Data
    const reselected = await preview.selectPort(
      { port: webApp2.port!, blockId: "b1" },
      httpsSelectReq,
    );
    expect(reselected).toEqual({
      ok: true,
      port: webApp2.port!,
      httpsPort: selWeb.httpsPort!,
      portlessName: "myapp",
      url: `https://mac.tailnet.ts.net:${selWeb.httpsPort!}/`,
      generation: selWeb.generation,
    });
  });
});
