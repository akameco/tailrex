import { app, errorText, rex, setRender, store } from "./app";
import { localizeDocument, t } from "./i18n";
import {
  applyFont,
  paneManager,
  reconcile,
  redrawWithLoadedFonts,
  startFromNotificationLink,
} from "./navigation";
import { downloadIconFontOnFirstUse } from "./fonts";
import { setUpServiceWorker } from "./notifications";
import { settings } from "./settings";
import { shareScreenWithMac } from "./presence";
import { loadTheme, onThemeChange } from "./theme";
import { receiveShare } from "./uploads";
import { setUpEmbedding } from "./embed";
import { watchForUpdates } from "./updates";
import { offerInstallOnFirstVisit } from "./install-prompt";
import { newSession } from "./actions";
import { setUpGestures } from "./ui/gestures";
import { renderKeybar, renderContextKeybar, setUpKeybar } from "./ui/keybar";
import {
  followVisualViewport,
  isMobileSidebarOpen,
  onSidebarOpen,
  setUpSidebar,
} from "./ui/layout";
import { setUpListSwipeBack } from "./ui/list-swipe";
import { hidePaneMinimap } from "./ui/pane-minimap";
import { toast } from "./ui/overlay";
import { setUpSelection } from "./ui/selection";
import { renderSettings, setUpSettings } from "./ui/settings-panel";
import { renderSidebar, setUpSidebarView } from "./ui/sidebar";
import { markDoneSeen, syncSeenAcrossTabs } from "./ui/status";
import { setUpFileView } from "./ui/fileview";
import { renderStatus, renderTopbar, setUpPaneMenu } from "./ui/topbar";
import { $ } from "./dom";

const HEARTBEAT_MS = 30_000;
const INTERACTION_PROBE_QUIET_MS = 5000;

let renderScheduled = false;

function renderAll() {
  renderScheduled = false;
  if (app.current && !isMobileSidebarOpen() && !document.hidden)
    markDoneSeen(app.current.blockId);
  renderSidebar();
  renderTopbar();
  renderStatus();
  renderSettings();
  renderContextKeybar();
}

function scheduleRender() {
  if (renderScheduled) return;
  renderScheduled = true;
  queueMicrotask(() => {
    if (renderScheduled) renderAll();
  });
}

function stayConnected() {
  rex.onState(async (state, resumed) => {
    renderStatus();
    if (state !== "open") return;
    void loadTheme();
    try {
      await store.load();
      reconcile();
      paneManager.poke(resumed);
    } catch (error) {
      toast(
        t(
          `読み込みに失敗しました: ${errorText(error)}`,
          `Loading failed: ${errorText(error)}`,
        ),
      );
    }
  });
  store.subscribe(() => {
    reconcile();
    scheduleRender();
  });
  rex.onStall(() => paneManager.restartStreams());
  const reconnectOrProbe = () => {
    rex.poke();
    rex.probe();
  };
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  const stopHeartbeat = () => {
    clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
  };
  const startHeartbeat = () => {
    if (document.hidden || heartbeatTimer !== undefined) return;
    heartbeatTimer = setInterval(() => {
      if (!document.hidden && navigator.onLine !== false)
        rex.probe({ quietForMs: HEARTBEAT_MS });
    }, HEARTBEAT_MS);
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopHeartbeat();
    paneManager.onVisibility(document.hidden);
    if (!document.hidden) {
      renderAll();
      reconnectOrProbe();
      startHeartbeat();
      void loadTheme();
    }
  });
  addEventListener("online", reconnectOrProbe);
  for (const type of ["pointerdown", "keydown"] as const) {
    document.addEventListener(
      type,
      () => {
        if (!document.hidden && navigator.onLine !== false)
          rex.probe({ quietForMs: INTERACTION_PROBE_QUIET_MS });
      },
      { capture: true, passive: true },
    );
  }
  startHeartbeat();
}

localizeDocument();
startFromNotificationLink();
void applyFont(settings.font);
downloadIconFontOnFirstUse(redrawWithLoadedFonts);
setRender(renderAll);
onThemeChange((theme) => paneManager.refreshTheme(theme));
void loadTheme();

setUpSidebar();
setUpSidebarView();
setUpListSwipeBack();
onSidebarOpen(() => hidePaneMinimap());
$("#new-session").addEventListener("click", () => void newSession());
$("#scroll-bottom").addEventListener("click", () => app.view?.scrollToBottom());
setUpPaneMenu();
setUpSettings();
setUpSelection();
setUpFileView();
setUpGestures();
followVisualViewport();
shareScreenWithMac();
watchForUpdates();
offerInstallOnFirstVisit();
setUpServiceWorker();
stayConnected();
syncSeenAcrossTabs(renderAll);

setUpKeybar();
renderKeybar();
renderAll();
void receiveShare();
void setUpEmbedding();
rex.connect().catch(renderStatus);
