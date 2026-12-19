import { afterEach, describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import {
  PREVIEW_ENTER_PATH,
  createPreviewService,
  resolvePreviewUrl,
  rewriteDownstreamResponseHeaders,
  rewriteUpstreamRequestHeaders,
  type PreviewService,
} from "../server/preview";
import type { ActivePortTarget } from "../web/src/core/ports";

const cleanups: (() => void)[] = [];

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
