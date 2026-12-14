// Network first, cache as a fallback: the app works only with a live Rex
// server anyway, but the shell should still open when the network is slow.
const CACHE = "rex-web-v2";
const SHELL = ["./", "./index.html", "./app.js", "./style.css", "./rexvt.wasm", "./manifest.webmanifest", "./icon.svg"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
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
        data: { sessionId: d.sessionId, windowId: d.windowId, blockId: d.blockId },
      });
    }),
  );
});

// Open the pane the notification is about.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const t = e.notification.data || {};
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
