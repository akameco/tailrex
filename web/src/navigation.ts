import {
  DATA_URL,
  app,
  render,
  rex,
  store,
  vtModule,
  type PaneTarget,
} from "./app";
import { pickBlockId } from "./core/dock";
import { resolvePendingFsOpen } from "./core/fs-open-focus";
import {
  MAX_CACHED_PANES,
  MOBILE_MAX_CACHED_PANES,
  computeTransitionDirection,
  type TransitionDirection,
} from "./core/pane-transition";
import { fontFamilyFor } from "./core/fonts";
import {
  hostLabelForBlock,
  supportsPluginRestart,
} from "./core/rex-capabilities";
import { $ } from "./dom";
import { fontReadySoon, loadFont } from "./fonts";
import { t } from "./i18n";
import { PaneManager } from "./pane-manager";
import { readJson, settings, writeJson } from "./settings";
import {
  orderedBlocks,
  windowBlocks,
  type SessionView,
  type WindowView,
} from "./store";
import { TerminalView } from "./terminal-view";
import { getPreferredTheme, rememberLiveTheme, whenThemeLoaded } from "./theme";
import { stopScrollMomentum } from "./ui/gestures";
import {
  canSwipeToMobileList,
  closeSidebarOnMobile,
  finishSidebarSwipe,
  isMobileSidebarOpen,
  isTouchScreen,
  prepareSidebarForSwipe,
  setSidebarSwipeProgress,
} from "./ui/layout";
import { attempt, toast } from "./ui/overlay";
import { clearSelection, copyFromApp } from "./ui/selection";
import {
  flashPaneMinimap,
  hidePaneMinimap,
  updatePaneMinimapSwipe,
} from "./ui/pane-minimap";
import { markDoneSeen } from "./ui/status";
import {
  closeDockPopovers,
  renderStatus,
  setPanePillSwipeProgress,
  setScrollBottomVisible,
} from "./ui/topbar";

const isPaneTarget = (value: unknown): value is PaneTarget =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as PaneTarget).sessionId === "string";

const isStringRecord = (value: unknown): value is Record<string, string> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((v) => typeof v === "string");

export const collapsed = new Set<string>(
  readJson("collapsed", (v): v is string[] => Array.isArray(v)) ?? [],
);
const lastBlockByWindow = new Map<string, string>(
  Object.entries(readJson("lastBlockByWindow", isStringRecord) ?? {}),
);

export const lastBlockForWindow = (windowId: string): string | undefined =>
  lastBlockByWindow.get(windowId);

export const isSessionExpanded = (sessionId: string) =>
  !collapsed.has(sessionId);

export function expandSession(sessionId: string) {
  collapsed.delete(sessionId);
}

export function saveNavigation() {
  if (app.current) writeJson("current", app.current);
  writeJson("collapsed", [...collapsed]);
  writeJson("lastBlockByWindow", Object.fromEntries(lastBlockByWindow));
}

export function toggleExpanded(sessionId: string) {
  if (!collapsed.delete(sessionId)) collapsed.add(sessionId);
  saveNavigation();
  render();
}

export function startFromNotificationLink() {
  const query = new URLSearchParams(location.search);
  const sessionId = query.get("s");
  if (!sessionId) return;
  writeJson("current", {
    sessionId,
    windowId: query.get("w") ?? "",
    blockId: query.get("b") ?? "",
  });
  history.replaceState(history.state, "", location.pathname);
}

const pickWindow = (view: SessionView, windowId?: string) =>
  view.windows.find((w) => w.window_id === windowId) ??
  view.windows.find((w) => w.window_id === view.active_window_id) ??
  view.windows[0];

function pickBlock(window: WindowView, blockId?: string) {
  const blocks = orderedBlocks(window);
  const chosenId = pickBlockId({
    blockIds: blocks.map((b) => b.block_id),
    explicitBlockId: blockId,
    currentBlockId:
      app.current?.windowId === window.window_id
        ? app.current.blockId
        : undefined,
    rememberedBlockId: lastBlockByWindow.get(window.window_id),
    focusedBlockId: window.focused_block_id,
  });
  return blocks.find((b) => b.block_id === chosenId) ?? blocks[0];
}

let resolvedVtModule: WebAssembly.Module | null = null;
void vtModule.then((module) => {
  resolvedVtModule = module;
});

export const paneManager = new PaneManager({
  getContainer: () => $("#term-box"),
  getSessions: () => store.sessions,
  createView: (target, container, { active, onBackgroundColor }) => {
    const view = new TerminalView({
      rex,
      sessionId: target.sessionId,
      blockId: target.blockId,
      container,
      module: resolvedVtModule!,
      dataUrl: DATA_URL,
      fontSize: settings.fontSize,
      fontFamily: fontFamilyFor(settings.font),
      fit: settings.fit,
      active,
      onStatus: (status) => {
        app.terminalStatus = status;
        renderStatus();
      },
      onAtBottom: (atBottom) => {
        setScrollBottomVisible(!atBottom);
      },
      onClipboard: copyFromApp,
      onBackgroundColor,
      getTheme: getPreferredTheme,
      whenThemeReady: whenThemeLoaded,
      onServerTheme: rememberLiveTheme,
      getBottomClearance: () => {
        const dock = $("#bottom-dock");
        return dock.hidden ? 0 : dock.offsetHeight || 38;
      },
      getBlockInfo: () => store.findBlock(target.blockId)?.block,
      getCatalog: () => store.catalog,
      getHostLabel: (block) =>
        hostLabelForBlock(block, store.hosts, store.serverHostId),
      canRestartPlugin: (pluginName) =>
        supportsPluginRestart(rex.negotiatedApiRevision, store.plugins) &&
        store.plugins.some((plugin) => plugin.name === pluginName),
      onRestartPlugin: (pluginName) => {
        void attempt(t("プラグインの再起動", "Restarting plugin"), async () => {
          await rex.call("server.plugin_restart", { name: pluginName });
          toast(
            t(
              `プラグイン「${pluginName}」を再起動しています`,
              `Restarting plugin “${pluginName}”`,
            ),
          );
          void store.refreshServerStatus();
        });
      },
      onExit: () => {},
    });
    view.setReflow(settings.reflow);
    if (app.macInUse) view.pauseFit();
    view.focused = active && document.activeElement === $("#ime");
    return view;
  },
  onActiveChange: (view) => {
    app.view = view as TerminalView | null;
  },
  onStatusReset: () => {
    app.terminalStatus = "ready";
    renderStatus();
  },
  onEmpty: (el) => {
    el.textContent = t("セッションを選んでください", "Choose a session");
  },
  onSwipeCommit: (target) => {
    stopScrollMomentum();
    select(target.sessionId, target.windowId, target.blockId, {
      focusOnMac: true,
      animate: false,
      fromSwipe: true,
    });
  },
  onSwipeProgress: (state) => {
    setPanePillSwipeProgress(state);
    const current = app.current;
    const window = current
      ? store
          .session(current.sessionId)
          ?.view?.windows.find((w) => w.window_id === current.windowId)
      : undefined;
    updatePaneMinimapSwipe(window, state);
  },
  canSwipeToList: canSwipeToMobileList,
  onListSwipeStart: () => {
    closeDockPopovers();
    prepareSidebarForSwipe();
  },
  onListSwipeProgress: setSidebarSwipeProgress,
  onListSwipeEnd: finishSidebarSwipe,
  isImeFocused: () => document.activeElement === $("#ime"),
  prefersReducedMotion: () =>
    matchMedia("(prefers-reduced-motion: reduce)").matches,
  maxCached: isTouchScreen() ? MOBILE_MAX_CACHED_PANES : MAX_CACHED_PANES,
});

export function select(
  sessionId: string,
  windowId?: string,
  blockId?: string,
  { focusOnMac = false, animate = true, fromSwipe = false } = {},
) {
  const view = store.session(sessionId)?.view;
  if (!view) return;
  const window = pickWindow(view, windowId);
  if (!window) {
    app.current = null;
    app.pendingFsOpen = null;
    hidePaneMinimap();
    void showTerminal(null, { animate: false, direction: "none" });
    return render();
  }
  const block = pickBlock(window, blockId);
  if (!block) return;
  const prev = app.current;
  const wasSidebarOpen = isMobileSidebarOpen();
  const changed =
    prev?.blockId !== block.block_id || prev?.sessionId !== sessionId;
  if (changed) app.pendingFsOpen = null;
  app.current = {
    sessionId,
    windowId: window.window_id,
    blockId: block.block_id,
  };
  lastBlockByWindow.set(window.window_id, block.block_id);
  saveNavigation();
  if (focusOnMac && !document.hidden) markDoneSeen(block.block_id);
  if (changed) {
    if (orderedBlocks(window).length < 2) hidePaneMinimap();
    else if (prev !== null) flashPaneMinimap(window, block.block_id);
  }
  if (changed && !fromSwipe) {
    const direction = computeTransitionDirection(
      prev,
      app.current,
      store.sessions,
    );
    void showTerminal(app.current, {
      animate: animate && !wasSidebarOpen,
      direction,
    });
  } else if (fromSwipe) {
    clearSelection();
  }
  if (focusOnMac && settings.followFocus)
    rex
      .call("session.focus_block", {
        session_id: sessionId,
        block_id: block.block_id,
      })
      .catch(() => {});
  closeSidebarOnMobile();
  render();
}

async function showTerminal(
  target: PaneTarget | null,
  options: { animate: boolean; direction: TransitionDirection },
) {
  stopScrollMomentum();
  clearSelection();
  setScrollBottomVisible(false);
  if (!target) {
    await paneManager.show(null, options);
    return;
  }
  await fontReadySoon(settings.font);
  if (!resolvedVtModule) resolvedVtModule = await vtModule;
  if (app.current !== target) return;
  await paneManager.show(target, options);
}

export async function applyFont(id: string) {
  await loadFont(id);
  if (settings.font === id) paneManager.setFontFamily(fontFamilyFor(id));
}

export const redrawWithLoadedFonts = () =>
  paneManager.setFontFamily(fontFamilyFor(settings.font));

export function reconcile() {
  if (!store.sessions.some((s) => s.view === null)) {
    const alive = new Set<string>();
    const aliveWindows = new Set<string>();
    for (const session of store.sessions) {
      for (const window of session.view?.windows ?? []) {
        aliveWindows.add(window.window_id);
        for (const block of windowBlocks(window)) alive.add(block.block_id);
      }
    }
    paneManager.prune(alive);
    paneManager.syncBlockStates();
    let prunedLastBlock = false;
    for (const [windowId, blockId] of lastBlockByWindow) {
      if (!aliveWindows.has(windowId) || !alive.has(blockId)) {
        lastBlockByWindow.delete(windowId);
        prunedLastBlock = true;
      }
    }
    if (prunedLastBlock)
      writeJson("lastBlockByWindow", Object.fromEntries(lastBlockByWindow));
  }
  const { current } = app;
  if (!current) {
    app.pendingFsOpen = null;
    const saved = readJson("current", isPaneTarget);
    const session =
      (saved && store.session(saved.sessionId)) || store.sessions[0];
    if (session?.view)
      select(session.session_id, saved?.windowId, saved?.blockId, {
        animate: false,
      });
    return;
  }
  const session = store.session(current.sessionId);
  if (!session) {
    app.current = null;
    app.pendingFsOpen = null;
    const next = store.sessions.find((s) => s.view);
    if (next) select(next.session_id, undefined, undefined, { animate: false });
    else void showTerminal(null, { animate: false, direction: "none" });
    return;
  }
  if (!session.view) return;
  const window = session.view.windows.find(
    (w) => w.window_id === current.windowId,
  );
  if (!window) {
    app.pendingFsOpen = null;
    return select(session.session_id, undefined, undefined, { animate: false });
  }
  if (!windowBlocks(window).some((b) => b.block_id === current.blockId)) {
    app.pendingFsOpen = null;
    return select(session.session_id, window.window_id, undefined, {
      animate: false,
    });
  }
  const { nextPending, targetBlockId } = resolvePendingFsOpen(
    app.pendingFsOpen,
    { current, window, now: Date.now() },
  );
  app.pendingFsOpen = nextPending;
  if (targetBlockId) {
    select(session.session_id, window.window_id, targetBlockId, {
      focusOnMac: true,
    });
  }
}
