import { reloadApp } from "./actions";
import {
  CURRENT_SHELL_CACHE,
  REFRESH_SHELL,
  SHELL_UPDATED,
  VERSION_FILE,
  VERSION_META,
  versionIn,
} from "./core/shell-version";
import { $ } from "./dom";

const CHECK_EVERY_MS = 5 * 60_000;
let loadedVersion =
  document.querySelector<HTMLMetaElement>(`meta[name="${VERSION_META}"]`)
    ?.content || null;

const serviceWorker = () => navigator.serviceWorker?.controller ?? null;

async function versionOnNextLoad() {
  const versionUrl = new URL(VERSION_FILE, location.href).href;
  const response = serviceWorker()
    ? await (await caches.open(CURRENT_SHELL_CACHE)).match(versionUrl)
    : await fetch(versionUrl, { cache: "no-store" });
  return versionIn(response);
}

async function checkVersion() {
  const version = await versionOnNextLoad().catch(() => null);
  if (!version) return;
  loadedVersion ??= version;
  const bar = $("#update-bar");
  const shown = bar.matches(":popover-open");
  if (version !== loadedVersion && !shown) bar.showPopover();
  if (version === loadedVersion && shown) bar.hidePopover();
}

function lookForNewVersion() {
  serviceWorker()?.postMessage({ type: REFRESH_SHELL });
  void checkVersion();
}

export function watchForUpdates() {
  $("#update-reload").addEventListener("click", reloadApp);
  navigator.serviceWorker?.addEventListener("message", ({ data }) => {
    if (data?.type === SHELL_UPDATED) void checkVersion();
  });
  lookForNewVersion();
  setInterval(() => {
    if (!document.hidden && navigator.onLine !== false) lookForNewVersion();
  }, CHECK_EVERY_MS);
  document.addEventListener(
    "visibilitychange",
    () => document.hidden || lookForNewVersion(),
  );
}
