import {
  FILE_NAME_HEADER,
  SHARE_CACHE,
  SHARE_LANDING,
  SHARED_TEXT,
  sharedFilePath,
} from "../src/core/share";
import {
  CURRENT_SHELL_CACHE,
  REFRESH_SHELL,
  SHELL_UPDATED,
  VERSION_FILE,
  isShellCache,
  servedPolicy,
  shellCacheName,
  stampedVersion,
  versionIn,
} from "../src/core/shell-version";

declare const self: ServiceWorkerGlobalScope;

const INDEX = "./index.html";
const SHELL = [
  "./",
  INDEX,
  "./app.js",
  "./style.css",
  "./rexvt.wasm",
  "./manifest.webmanifest",
  "./icon.svg",
  "./icon-192.png",
  "./icon-badge-96.png",
];
const REFRESH_AT_MOST_EVERY_MS = 30_000;
const FETCH_TIMEOUT_MS = 10_000;
const ASSET_TIMEOUT_MS = 20_000;
const TEST_NOTIFICATION_TAG = "tailrex-test";
const ANSWER_FAILED_TAG = "tailrex-answer";
const ICON = "./icon-192.png";
const BADGE = "./icon-badge-96.png";
const SEE_OTHER = 303;

const inScope = (path: string) => new URL(path, self.registration.scope);
const japanese = () => self.navigator.language.toLowerCase().startsWith("ja");

type Published = { version: string; response: Response };

async function latestVersion(): Promise<Published | null> {
  const response = await fetch(inScope(VERSION_FILE), {
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  }).catch(() => null);
  const version = await versionIn(response?.clone());
  return response && version ? { version, response } : null;
}

async function downloaded(path: string | URL) {
  const response = await fetch(inScope(String(path)), {
    cache: "reload",
    signal: AbortSignal.timeout(ASSET_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return new Response(await response.blob(), { headers: response.headers });
}

const storedVersionFile = async () =>
  (await caches.open(CURRENT_SHELL_CACHE)).match(inScope(VERSION_FILE));

let currentShell: string | null = null;
const shellOfClient = new Map<string, string>();

async function shellInUse() {
  if (!currentShell) {
    const version = await versionIn(await storedVersionFile());
    currentShell = version && shellCacheName(version);
  }
  return currentShell;
}

async function alsoUsedFrom(shell: string | null) {
  if (!shell) return [];
  const always = new Set(SHELL.map((path) => inScope(path).href));
  const requests = (await (await caches.open(shell)).keys()).filter(
    (request) => !always.has(request.url),
  );
  const fetched = await Promise.all(
    requests.map(async (request) => ({
      request,
      response: await downloaded(request.url).catch(() => null),
    })),
  );
  return fetched.flatMap(({ request, response }) =>
    response ? [{ request, response }] : [],
  );
}

async function storeShell(latest: Published) {
  const files = await Promise.all(SHELL.map(downloaded));
  const index = await files[SHELL.indexOf(INDEX)]!.clone().text();
  if (stampedVersion(index) !== latest.version)
    throw new Error("the shell changed while it was downloading");
  const extras = await alsoUsedFrom(await shellInUse());
  const name = shellCacheName(latest.version);
  const cache = await caches.open(name);
  await Promise.all([
    ...SHELL.map((path, at) => cache.put(inScope(path), files[at]!)),
    ...extras.map(({ request, response }) => cache.put(request, response)),
  ]);
  await (
    await caches.open(CURRENT_SHELL_CACHE)
  ).put(inScope(VERSION_FILE), latest.response);
  currentShell = name;
}

async function dropUnusedCaches() {
  const open = new Set(
    (
      await self.clients.matchAll({ type: "window", includeUncontrolled: true })
    ).map((client) => client.id),
  );
  for (const id of shellOfClient.keys())
    if (!open.has(id)) shellOfClient.delete(id);
  const someShellUnknown = !open.isSubsetOf(shellOfClient);
  const kept = new Set([
    SHARE_CACHE,
    CURRENT_SHELL_CACHE,
    (await shellInUse()) ?? "",
    ...shellOfClient.values(),
  ]);
  const unused = [...new Set(await caches.keys()).difference(kept)].filter(
    (name) => !(someShellUnknown && isShellCache(name)),
  );
  await Promise.all(unused.map((name) => caches.delete(name)));
}

async function tellWindows(type: string) {
  for (const client of await self.clients.matchAll({ type: "window" }))
    client.postMessage({ type });
}

let refreshing: Promise<void> | null = null;
let refreshedAt = 0;

async function refreshIfChanged() {
  const latest = await latestVersion();
  if (!latest) return;
  refreshedAt = Date.now();
  const stored = await storedVersionFile();
  const sameVersion = (await versionIn(stored?.clone())) === latest.version;
  if (sameVersion && servedPolicy(stored) === servedPolicy(latest.response))
    return dropUnusedCaches();
  await storeShell(latest);
  await dropUnusedCaches();
  if (!sameVersion) await tellWindows(SHELL_UPDATED);
}

function refreshShell() {
  if (refreshing) return refreshing;
  if (Date.now() - refreshedAt < REFRESH_AT_MOST_EVERY_MS)
    return Promise.resolve();
  refreshing = refreshIfChanged()
    .catch(() => {})
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const latest = await latestVersion();
      if (!latest) throw new Error("no version to install");
      await storeShell(latest);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === REFRESH_SHELL) event.waitUntil(refreshShell());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      await dropUnusedCaches();
      await self.clients.claim();
      await tellWindows(SHELL_UPDATED);
    })(),
  );
});

function isFromElsewhere(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  const origin = request.headers.get("origin");
  return (
    site === "cross-site" ||
    site === "same-site" ||
    (origin !== null && origin !== "null" && origin !== location.origin)
  );
}

async function keepShared(request: Request) {
  const form = await request.formData();
  const cache = await caches.open(SHARE_CACHE);
  await Promise.all((await cache.keys()).map((key) => cache.delete(key)));
  const files = form
    .getAll("files")
    .filter((entry): entry is File => typeof entry !== "string");
  await Promise.all(
    files.map((file, index) =>
      cache.put(
        inScope(sharedFilePath(index)),
        new Response(file, {
          headers: {
            "content-type": file.type || "application/octet-stream",
            [FILE_NAME_HEADER]: encodeURIComponent(file.name || "file"),
          },
        }),
      ),
    ),
  );
  const text = ["title", "text", "url"]
    .map((field) => form.get(field))
    .filter(
      (value): value is string => typeof value === "string" && value !== "",
    )
    .join("\n");
  if (text) await cache.put(inScope(SHARED_TEXT), new Response(text));
  return Response.redirect(inScope(SHARE_LANDING).href, SEE_OTHER);
}

async function networkFirst(
  event: FetchEvent,
  request: Request,
  cache: Cache | null,
) {
  try {
    const response = await fetch(request);
    if (response.ok && cache)
      event.waitUntil(cache.put(request, response.clone()));
    return response;
  } catch {
    return (await caches.match(request)) ?? Response.error();
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  const sameOrigin = url.origin === location.origin;
  if (
    request.method === "POST" &&
    sameOrigin &&
    url.pathname.endsWith("/share")
  ) {
    event.respondWith(
      isFromElsewhere(request)
        ? new Response("forbidden\n", { status: 403 })
        : keepShared(request),
    );
    return;
  }
  if (
    request.method === "GET" &&
    sameOrigin &&
    !url.pathname.startsWith("/api/") &&
    !url.pathname.endsWith("/version.json")
  ) {
    event.respondWith(shellFirst(event));
  }
});

async function shellFirst(event: FetchEvent) {
  const { request } = event;
  const opensApp =
    request.mode === "navigate" &&
    new URL(request.url).pathname === inScope("./").pathname;
  const shell =
    (!opensApp && shellOfClient.get(event.clientId)) || (await shellInUse());
  event.waitUntil(refreshShell());
  if (!shell) return networkFirst(event, request, null);
  if (opensApp && event.resultingClientId)
    shellOfClient.set(event.resultingClientId, shell);
  const cache = await caches.open(shell);
  return (
    (await cache.match(opensApp ? inScope(INDEX) : request)) ??
    networkFirst(event, request, cache)
  );
}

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
type PaneLink = Pick<
  PushPayload,
  "sessionId" | "windowId" | "blockId" | "token"
>;

function readPayload(event: PushEvent): PushPayload {
  try {
    return event.data?.json() ?? {};
  } catch {
    return {};
  }
}

async function someoneIsWatching() {
  const windows = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  return windows.some(
    (client) => client.visibilityState === "visible" && client.focused,
  );
}

self.addEventListener("push", (event) => {
  const payload = readPayload(event);
  event.waitUntil(
    (async () => {
      if (payload.tag !== TEST_NOTIFICATION_TAG && (await someoneIsWatching()))
        return;
      const link: PaneLink = {
        sessionId: payload.sessionId,
        windowId: payload.windowId,
        blockId: payload.blockId,
        token: payload.token,
      };
      await self.registration.showNotification(payload.title || "Tailrex", {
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

async function postAnswer(
  token: string,
  action: string,
): Promise<AnswerResult> {
  try {
    const response = await fetch(inScope("./api/push/act"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, action }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    return response.ok ? await response.json() : { ok: false };
  } catch {
    return { ok: false };
  }
}

function answerFailedMessage(reason: string | undefined) {
  if (reason === "changed")
    return japanese()
      ? "画面が変わっていたので送りませんでした。タップして開いてください"
      : "Not sent: the prompt had changed. Tap to open";
  return japanese()
    ? "送れませんでした。タップして開いてください"
    : "Couldn't send. Tap to open";
}

async function answer(link: PaneLink & { token: string }, action: string) {
  const result = await postAnswer(link.token, action);
  if (!result.ok) {
    await self.registration.showNotification("Tailrex", {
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
  const clients = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  const open =
    clients.find((c) => c.focused) ??
    clients.find((c) => c.visibilityState === "visible") ??
    clients[0];
  if (!open) return self.clients.openWindow(paneUrl(link).href);
  if (link.sessionId) open.postMessage({ type: "open", ...link });
  return open.focus().catch(() => self.clients.openWindow(paneUrl(link).href));
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const link: PaneLink = event.notification.data ?? {};
  const { token } = link;
  event.waitUntil(
    event.action && token
      ? answer({ ...link, token }, event.action)
      : openPane(link),
  );
});
