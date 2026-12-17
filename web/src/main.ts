import { app, errorText, rex, setRender, store } from "./app";
import { localizeDocument, t } from "./i18n";
import { paneManager, reconcile, startFromNotificationLink } from "./navigation";
import { setUpServiceWorker } from "./notifications";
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
import { setUpTextView } from "./ui/textview";
import { renderStatus, renderTopbar, setUpPaneMenu } from "./ui/topbar";
import { $ } from "./dom";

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
  document.addEventListener("visibilitychange", () => {
    paneManager.onVisibility(document.hidden);
    if (!document.hidden) {
      rex.poke();
      void loadTheme();
    }
  });
  addEventListener("online", () => rex.poke());
}

localizeDocument();
startFromNotificationLink();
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
setUpTextView();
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
