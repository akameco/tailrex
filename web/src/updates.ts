import { reloadApp } from "./actions";
import { $ } from "./dom";

const CHECK_EVERY_MS = 5 * 60_000;
let loadedVersion: string | null = null;

async function checkVersion() {
  const { version } = await fetch("./version.json", { cache: "no-store" })
    .then((response) => response.json())
    .catch(() => ({ version: null }));
  if (typeof version !== "string") return;
  loadedVersion ??= version;
  const bar = $("#update-bar");
  if (version !== loadedVersion && !bar.matches(":popover-open")) bar.showPopover();
}

export function watchForUpdates() {
  $("#update-reload").addEventListener("click", reloadApp);
  void checkVersion();
  setInterval(() => void checkVersion(), CHECK_EVERY_MS);
  document.addEventListener("visibilitychange", () => document.hidden || void checkVersion());
}
