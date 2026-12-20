import { installGuideFor, type InstallGuide } from "./core/install-guide";
import { $ } from "./dom";
import { t } from "./i18n";
import { storageKey } from "./settings";
import { isTouchScreen } from "./ui/layout";

type BeforeInstallPromptEvent = Event & {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

const OFFERED_KEY = storageKey("installOffered");

const runsAsInstalledApp = () =>
  matchMedia("(display-mode: standalone)").matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

function stepsFor(guide: Exclude<InstallGuide, "none">) {
  return guide === "ios"
    ? t(
        "Safari の共有ボタンから「ホーム画面に追加」を選ぶと、アプリのように全画面で開けます。入力待ちの通知も、ホーム画面から開いたときに受け取れます。",
        "Tap Safari's Share button and choose “Add to Home Screen” to open Tailrex full screen like an app. Notifications for waiting panes also need it on the Home Screen.",
      )
    : t(
        "ブラウザのメニューから「ホーム画面に追加」か「アプリをインストール」を選ぶと、アプリのように全画面で開けます。",
        "Choose “Add to Home screen” or “Install app” from the browser menu to open Tailrex full screen like an app.",
      );
}

export function offerInstallOnFirstVisit() {
  const guide = installGuideFor({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    touchScreen: isTouchScreen(),
    installed: runsAsInstalledApp(),
    embedded: window.top !== window,
    alreadyOffered: localStorage.getItem(OFFERED_KEY) !== null,
  });
  if (guide === "none") return;

  const sheet = $("#install-sheet");
  const installButton = $<HTMLButtonElement>("#install-now");
  let browserPrompt: BeforeInstallPromptEvent | null = null;

  addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    browserPrompt = e as BeforeInstallPromptEvent;
    installButton.hidden = false;
  });
  addEventListener("appinstalled", () => sheet.hidePopover());
  installButton.addEventListener("click", async () => {
    if (!browserPrompt) return;
    await browserPrompt.prompt();
    await browserPrompt.userChoice;
    browserPrompt = null;
    sheet.hidePopover();
  });

  $("#install-steps").textContent = stepsFor(guide);
  localStorage.setItem(OFFERED_KEY, new Date().toISOString());
  sheet.showPopover();
}
