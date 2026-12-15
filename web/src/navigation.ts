import { DATA_URL, app, render, rex, store, vtModule, type PaneTarget } from "./app";
import { $, h } from "./dom";
import { t } from "./i18n";
import { readJson, settings, writeJson } from "./settings";
import { orderedBlocks, windowBlocks, type SessionView, type WindowView } from "./store";
import { TerminalView } from "./terminal-view";
import { clearSelection } from "./ui/selection";
import { closeSidebarOnMobile } from "./ui/layout";
import { renderStatus } from "./ui/topbar";

const isPaneTarget = (value: unknown): value is PaneTarget =>
  typeof value === "object" && value !== null && typeof (value as PaneTarget).sessionId === "string";

export const expanded = new Set<string>(readJson("expanded", (v): v is string[] => Array.isArray(v)) ?? []);

export function saveNavigation() {
  if (app.current) writeJson("current", app.current);
  writeJson("expanded", [...expanded]);
}

export function toggleExpanded(sessionId: string) {
  if (!expanded.delete(sessionId)) expanded.add(sessionId);
  saveNavigation();
  render();
}

export function startFromNotificationLink() {
  const query = new URLSearchParams(location.search);
  const sessionId = query.get("s");
  if (!sessionId) return;
  writeJson("current", { sessionId, windowId: query.get("w") ?? "", blockId: query.get("b") ?? "" });
  history.replaceState(history.state, "", location.pathname);
}

const pickWindow = (view: SessionView, windowId?: string) =>
  view.windows.find((w) => w.window_id === windowId) ?? view.windows.find((w) => w.window_id === view.active_window_id) ?? view.windows[0];

function pickBlock(window: WindowView, blockId?: string) {
  const blocks = orderedBlocks(window);
  return blocks.find((b) => b.block_id === blockId) ?? blocks.find((b) => b.block_id === window.focused_block_id) ?? blocks[0];
}

export function select(sessionId: string, windowId?: string, blockId?: string, { focusOnMac = false } = {}) {
  const view = store.session(sessionId)?.view;
  if (!view) return;
  const window = pickWindow(view, windowId);
  if (!window) {
    app.current = null;
    void showTerminal();
    return render();
  }
  const block = pickBlock(window, blockId);
  if (!block) return;
  const changed = app.current?.blockId !== block.block_id;
  app.current = { sessionId, windowId: window.window_id, blockId: block.block_id };
  saveNavigation();
  if (changed) void showTerminal();
  if (focusOnMac && settings.followFocus) rex.call("session.focus_block", { session_id: sessionId, block_id: block.block_id }).catch(() => {});
  closeSidebarOnMobile();
  render();
}

async function showTerminal() {
  clearSelection();
  $("#scroll-bottom").hidden = true;
  app.view?.dispose();
  app.view = null;
  const box = $("#term-box");
  const target = app.current;
  app.terminalStatus = "ready";
  renderStatus();
  if (!target) return box.replaceChildren(h("div", { className: "empty" }, t("セッションを選んでください", "Choose a session")));
  const module = await vtModule;
  if (app.current !== target) return;
  const view = new TerminalView({
    rex,
    sessionId: target.sessionId,
    blockId: target.blockId,
    container: box,
    module,
    dataUrl: DATA_URL,
    fontSize: settings.fontSize,
    fit: settings.fit,
    onStatus: (status) => {
      app.terminalStatus = status;
      renderStatus();
    },
    onAtBottom: (atBottom) => {
      $("#scroll-bottom").hidden = atBottom;
    },
    onExit: () => {},
  });
  view.setReflow(settings.reflow);
  if (app.macInUse) view.pauseFit();
  view.focused = document.activeElement === $("#ime");
  app.view = view;
}

export function reconcile() {
  const { current } = app;
  if (!current) {
    const saved = readJson("current", isPaneTarget);
    const session = (saved && store.session(saved.sessionId)) || store.sessions[0];
    if (session?.view) select(session.session_id, saved?.windowId, saved?.blockId);
    return;
  }
  const session = store.session(current.sessionId);
  if (!session) {
    app.current = null;
    const next = store.sessions.find((s) => s.view);
    if (next) select(next.session_id);
    else void showTerminal();
    return;
  }
  if (!session.view) return;
  const window = session.view.windows.find((w) => w.window_id === current.windowId);
  if (!window) return select(session.session_id);
  if (!windowBlocks(window).some((b) => b.block_id === current.blockId)) select(session.session_id, window.window_id);
}
