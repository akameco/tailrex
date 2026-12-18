import { FILE_NAME_HEADER, SHARE_CACHE, SHARE_LANDING, SHARED_TEXT, sharedFilePath } from "../src/core/share";

declare const self: ServiceWorkerGlobalScope;

const SHELL_CACHE = "rex-web-v6";
const SHELL = ["./", "./index.html", "./app.js", "./style.css", "./rexvt.wasm", "./manifest.webmanifest", "./icon.svg", "./icon-192.png", "./icon-badge-96.png"];
const KEPT_CACHES = new Set([SHELL_CACHE, SHARE_CACHE]);
const TEST_NOTIFICATION_TAG = "rex-web-test";
const ANSWER_FAILED_TAG = "rex-web-answer";
const ICON = "./icon-192.png";
const BADGE = "./icon-badge-96.png";
const SEE_OTHER = 303;

const inScope = (path: string) => new URL(path, self.registration.scope);
const japanese = () => self.navigator.language.toLowerCase().startsWith("ja");

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      await (await caches.open(SHELL_CACHE)).addAll(SHELL);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const stale = (await caches.keys()).filter((name) => !KEPT_CACHES.has(name));
      await Promise.all(stale.map((name) => caches.delete(name)));
      await self.clients.claim();
    })(),
  );
});

function isFromElsewhere(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  const origin = request.headers.get("origin");
  return site === "cross-site" || site === "same-site" || (origin !== null && origin !== "null" && origin !== location.origin);
}

async function keepShared(request: Request) {
  const form = await request.formData();
  const cache = await caches.open(SHARE_CACHE);
  await Promise.all((await cache.keys()).map((key) => cache.delete(key)));
  const files = form.getAll("files").filter((entry): entry is File => typeof entry !== "string");
  await Promise.all(
    files.map((file, index) =>
      cache.put(
        inScope(sharedFilePath(index)),
        new Response(file, { headers: { "content-type": file.type || "application/octet-stream", [FILE_NAME_HEADER]: encodeURIComponent(file.name || "file") } }),
      ),
    ),
  );
  const text = ["title", "text", "url"]
    .map((field) => form.get(field))
    .filter((value): value is string => typeof value === "string" && value !== "")
    .join("\n");
  if (text) await cache.put(inScope(SHARED_TEXT), new Response(text));
  return Response.redirect(inScope(SHARE_LANDING).href, SEE_OTHER);
}

async function networkFirst(request: Request) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const copy = response.clone();
      void caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
    }
    return response;
  } catch {
    return (await caches.match(request)) ?? Response.error();
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  const sameOrigin = url.origin === location.origin;
  if (request.method === "POST" && sameOrigin && url.pathname.endsWith("/share")) {
    event.respondWith(isFromElsewhere(request) ? new Response("forbidden\n", { status: 403 }) : keepShared(request));
    return;
  }
  if (request.method === "GET" && sameOrigin && !url.pathname.startsWith("/api/") && !url.pathname.endsWith("/version.json")) {
    event.respondWith(networkFirst(request));
  }
});

type NotificationButton = { action: string; title: string };

type PushPayload = {
  title?: string;
  body?: string;
  tag?: string;
  actions?: NotificationButton[];
  sessionId?: string;
  windowId?: string;
  blockId?: string;
  token?: string;
};
type PaneLink = Pick<PushPayload, "sessionId" | "windowId" | "blockId" | "token">;

function readPayload(event: PushEvent): PushPayload {
  try {
    return event.data?.json() ?? {};
  } catch {
    return {};
  }
}

async function someoneIsWatching() {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return windows.some((client) => client.visibilityState === "visible" && client.focused);
}

self.addEventListener("push", (event) => {
  const payload = readPayload(event);
  event.waitUntil(
    (async () => {
      if (payload.tag !== TEST_NOTIFICATION_TAG && (await someoneIsWatching())) return;
      const link: PaneLink = { sessionId: payload.sessionId, windowId: payload.windowId, blockId: payload.blockId, token: payload.token };
      await self.registration.showNotification(payload.title || "Rex", {
        body: payload.body || "",
        tag: payload.tag,
        renotify: true,
        icon: ICON,
        badge: BADGE,
        actions: Array.isArray(payload.actions) ? payload.actions : [],
        data: link,
      } as NotificationOptions);
    })(),
  );
});

type AnswerResult = { ok: boolean; reason?: string };

async function postAnswer(token: string, action: string): Promise<AnswerResult> {
  try {
    const response = await fetch(inScope("./api/push/act"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, action }),
    });
    return response.ok ? await response.json() : { ok: false };
  } catch {
    return { ok: false };
  }
}

function answerFailedMessage(reason: string | undefined) {
  if (reason === "changed")
    return japanese() ? "画面が変わっていたので送りませんでした。タップして開いてください" : "Not sent: the prompt had changed. Tap to open";
  return japanese() ? "送れませんでした。タップして開いてください" : "Couldn't send. Tap to open";
}

async function answer(link: PaneLink & { token: string }, action: string) {
  const result = await postAnswer(link.token, action);
  if (!result.ok) {
    await self.registration.showNotification("Rex", {
      body: answerFailedMessage(result.reason),
      tag: ANSWER_FAILED_TAG,
      icon: ICON,
      badge: BADGE,
      data: link,
    });
  }
}

function paneUrl({ sessionId, windowId, blockId }: PaneLink) {
  const url = inScope("./");
  if (!sessionId) return url;
  url.searchParams.set("s", sessionId);
  if (windowId) url.searchParams.set("w", windowId);
  if (blockId) url.searchParams.set("b", blockId);
  return url;
}

async function openPane(link: PaneLink) {
  const [open] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (!open) return self.clients.openWindow(paneUrl(link).href);
  if (link.sessionId) open.postMessage({ type: "open", ...link });
  return open.focus();
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const link: PaneLink = event.notification.data ?? {};
  const { token } = link;
  event.waitUntil(event.action && token ? answer({ ...link, token }, event.action) : openPane(link));
});
