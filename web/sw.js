// Network first, cache as a fallback: the app works only with a live Rex
// server anyway, but the shell should still open when the network is slow.
const CACHE = "rex-web-v3";
const SHELL = ["./", "./index.html", "./app.js", "./style.css", "./rexvt.wasm", "./manifest.webmanifest", "./icon.svg"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== "rex-web-share").map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // Android's share sheet posts here (manifest share_target). Keep what was
  // shared for the app, which asks where to send it.
  if (e.request.method === "POST" && url.origin === location.origin && url.pathname.endsWith("/share")) {
    // The share sheet sends no Origin, or our own; a form on another site
    // would be cross-site.
    const site = e.request.headers.get("sec-fetch-site");
    const origin = e.request.headers.get("origin");
    if (site === "cross-site" || site === "same-site" || (origin && origin !== "null" && origin !== location.origin)) {
      e.respondWith(new Response("forbidden\n", { status: 403 }));
      return;
    }
    e.respondWith(
      (async () => {
        const form = await e.request.formData();
        const cache = await caches.open("rex-web-share");
        for (const k of await cache.keys()) await cache.delete(k);
        let i = 0;
        for (const f of form.getAll("files")) {
          if (typeof f === "string") continue;
          const headers = { "content-type": f.type || "application/octet-stream", "x-file-name": encodeURIComponent(f.name || "file") };
          await cache.put(new URL(`./shared/${i++}`, self.registration.scope), new Response(f, { headers }));
        }
        const text = ["title", "text", "url"].map((k) => form.get(k)).filter((v) => typeof v === "string" && v).join("\n");
        if (text) await cache.put(new URL("./shared/text", self.registration.scope), new Response(text));
        return Response.redirect(new URL("./?share=1", self.registration.scope).href, 303);
      })(),
    );
    return;
  }
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || Response.error())),
  );
});

// Web Push from the rex-web server: a program started waiting for the user.
self.addEventListener("push", (e) => {
  let d = {};
  try {
    d = e.data ? e.data.json() : {};
  } catch {}
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      // The app is on screen and already shows the status: stay quiet, unless
      // it's a test.
      const watching = list.some((c) => c.visibilityState === "visible" && c.focused);
      if (watching && d.tag !== "rex-web-test") return;
      return self.registration.showNotification(d.title || "Rex", {
        body: d.body || "",
        tag: d.tag,
        renotify: true,
        icon: "./icon-192.png",
        badge: "./icon-192.png",
        // Buttons such as Allow / Deny for a prompt the server can answer.
        actions: Array.isArray(d.actions) ? d.actions : [],
        data: { sessionId: d.sessionId, windowId: d.windowId, blockId: d.blockId, token: d.token },
      });
    }),
  );
});

// A button on the notification: send the answer without opening the app.
async function answer(t, action) {
  let result = { ok: false, reason: "failed" };
  try {
    const res = await fetch(new URL("./api/push/act", self.registration.scope), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: t.token, action }),
    });
    if (res.ok) result = await res.json();
  } catch {}
  if (result.ok) return;
  const ja = (self.navigator.language || "").toLowerCase().startsWith("ja");
  const body =
    result.reason === "changed"
      ? ja ? "画面が変わっていたので送りませんでした。タップして開いてください" : "Not sent: the prompt had changed. Tap to open"
      : ja ? "送れませんでした。タップして開いてください" : "Couldn't send. Tap to open";
  await self.registration.showNotification("Rex", { body, tag: "rex-web-answer", data: t });
}

// Open the pane the notification is about.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const t = e.notification.data || {};
  if (e.action && t.token) {
    e.waitUntil(answer(t, e.action));
    return;
  }
  const url = new URL("./", self.registration.scope);
  if (t.sessionId) {
    url.searchParams.set("s", t.sessionId);
    if (t.windowId) url.searchParams.set("w", t.windowId);
    if (t.blockId) url.searchParams.set("b", t.blockId);
  }
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      const c = list[0];
      if (c) {
        if (t.sessionId) c.postMessage({ type: "open", ...t });
        return c.focus();
      }
      return self.clients.openWindow(url.href);
    }),
  );
});
