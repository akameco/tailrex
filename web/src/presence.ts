import { app } from "./app";
import { PRESENCE_ACTIVE_MS, macUsedSincePhone, nextPresenceCheckMs } from "./core/presence";
import { t } from "./i18n";
import { paneManager } from "./navigation";
import { settings } from "./settings";
import { toast } from "./ui/overlay";

const FETCH_TIMEOUT_MS = 5000;

let phoneUsedAt = Date.now();
let checking = false;
let checkTimer: ReturnType<typeof setTimeout> | undefined;

const canCheck = () =>
  settings.yieldToMac &&
  Boolean(app.view?.fit) &&
  !app.view?.fitIsPaused &&
  !document.hidden &&
  navigator.onLine !== false;

function stopTimer() {
  clearTimeout(checkTimer);
  checkTimer = undefined;
}

function schedule(delayMs = PRESENCE_ACTIVE_MS) {
  stopTimer();
  if (document.hidden) return;
  checkTimer = setTimeout(() => {
    checkTimer = undefined;
    void yieldIfMacInUse();
  }, delayMs);
}

function phoneUsed() {
  phoneUsedAt = Date.now();
  app.macInUse = false;
  const resumed = paneManager.resumeFit();
  if (resumed) toast(t("この画面の大きさに戻しました", "Fitted to this screen again"));
  if (!checking && checkTimer === undefined && !document.hidden) {
    schedule(PRESENCE_ACTIVE_MS);
  }
}

async function macIdleSeconds(): Promise<number | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch("./api/mac-idle", { cache: "no-store", signal: controller.signal });
    if (!response.ok) return null;
    const { idle } = (await response.json()) as { idle?: unknown };
    return typeof idle === "number" ? idle : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function yieldIfMacInUse() {
  if (checking) return;
  if (!canCheck()) {
    if (!document.hidden && !app.view?.fitIsPaused) schedule(PRESENCE_ACTIVE_MS);
    return;
  }
  checking = true;
  let nextDelayMs = PRESENCE_ACTIVE_MS;
  try {
    const idle = await macIdleSeconds();
    nextDelayMs = nextPresenceCheckMs(idle, idle === null);
    if (idle !== null && canCheck() && macUsedSincePhone(idle, phoneUsedAt)) {
      app.macInUse = true;
      if (paneManager.pauseFit()) {
        toast(t("Mac が使われているので、Mac の大きさに戻しました。触ると戻ります", "The Mac is in use, so the pane is back to its size. Touch to fit again"));
      }
    }
  } finally {
    checking = false;
    if (!document.hidden && !app.view?.fitIsPaused && checkTimer === undefined) schedule(nextDelayMs);
  }
}

export function shareScreenWithMac() {
  for (const type of ["pointerdown", "keydown"] as const) {
    document.addEventListener(type, phoneUsed, { capture: true, passive: true });
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopTimer();
    else if (!checking) schedule(0);
  });
  window.addEventListener("online", () => {
    if (!document.hidden && !checking) schedule(0);
  });
  schedule(PRESENCE_ACTIVE_MS);
}
