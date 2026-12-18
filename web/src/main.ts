import { app, errorText, rex, setRender, store } from "./app";
import { localizeDocument, t } from "./i18n";
import { applyFont, paneManager, previewLastScreen, reconcile, rememberScreen, startFromNotificationLink } from "./navigation";
import { setUpServiceWorker } from "./notifications";
import { settings } from "./settings";
import { shareScreenWithMac } from "./presence";
import { loadTheme, onThemeChange } from "./theme";
import { receiveShare } from "./uploads";
import { setUpEmbedding } from "./embed";
import { watchForUpdates } from "./updates";
import { newSession } from "./actions";
import { setUpGestures } from "./ui/gestures";
import { renderKeybar, setUpKeybar } from "./ui/keybar";
import { followVisualViewport, onSidebarOpen, setUpSidebar } from "./ui/layout";
import { hidePaneMinimap } from "./ui/pane-minimap";
import { toast } from "./ui/overlay";
import { setUpSelection } from "./ui/selection";
import { renderSettings, setUpSettings } from "./ui/settings-panel";
import { renderSidebar, setUpSidebarView } from "./ui/sidebar";
import { setUpFileView } from "./ui/fileview";
import { renderStatus, renderTopbar, setUpPaneMenu } from "./ui/topbar";
import { $ } from "./dom";

const HEARTBEAT_MS = 5000;

function renderAll() {
  renderSidebar();
  renderTopbar();
  renderStatus();
  renderSettings();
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
      toast(t(`読み込みに失敗しました: ${errorText(error)}`, `Loading failed: ${errorText(error)}`));
    }
  });
  store.subscribe(() => {
    reconcile();
    renderAll();
  });
  rex.onStall(() => paneManager.restartStreams());
  const reconnectOrProbe = () => {
    rex.poke();
    rex.probe();
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) rememberScreen();
    paneManager.onVisibility(document.hidden);
    if (!document.hidden) {
      reconnectOrProbe();
      void loadTheme();
    }
  });
  addEventListener("online", reconnectOrProbe);
  setInterval(() => document.hidden || rex.probe({ quietForMs: HEARTBEAT_MS }), HEARTBEAT_MS);
}

localizeDocument();
startFromNotificationLink();
previewLastScreen();
void applyFont(settings.font);
setRender(renderAll);
onThemeChange((theme) => paneManager.refreshTheme(theme));
void loadTheme();

setUpSidebar();
setUpSidebarView();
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
setUpServiceWorker();
stayConnected();

setUpKeybar();
renderKeybar();
renderAll();
void receiveShare();
void setUpEmbedding();
rex.connect().catch(renderStatus);
