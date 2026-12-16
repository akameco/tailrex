import { app } from "./app";
import { macUsedSincePhone } from "./core/presence";
import { t } from "./i18n";
import { paneManager } from "./navigation";
import { settings } from "./settings";
import { toast } from "./ui/overlay";

const CHECK_EVERY_MS = 2500;
let phoneUsedAt = Date.now();

function phoneUsed() {
  phoneUsedAt = Date.now();
  app.macInUse = false;
  if (paneManager.resumeFit()) toast(t("この画面の大きさに戻しました", "Fitted to this screen again"));
}

async function macIdleSeconds(): Promise<number | null> {
  const { idle } = await fetch("./api/mac-idle", { cache: "no-store" }).then((response) => response.json());
  return typeof idle === "number" ? idle : null;
}

async function yieldIfMacInUse() {
  const { view } = app;
  if (!settings.yieldToMac || !view?.fit || view.fitIsPaused || document.hidden) return;
  const idle = await macIdleSeconds().catch(() => null);
  if (idle === null || !macUsedSincePhone(idle, phoneUsedAt)) return;
  app.macInUse = true;
  if (paneManager.pauseFit())
    toast(t("Mac が使われているので、Mac の大きさに戻しました。触ると戻ります", "The Mac is in use, so the pane is back to its size. Touch to fit again"));
}

export function shareScreenWithMac() {
  for (const type of ["pointerdown", "keydown"] as const) document.addEventListener(type, phoneUsed, { capture: true, passive: true });
  setInterval(() => void yieldIfMacInUse(), CHECK_EVERY_MS);
}
