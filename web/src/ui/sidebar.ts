import { closeSession, closeWindow, moveSession, newWindow, renameSession, renameWindow } from "../actions";
import { app, rex, store } from "../app";
import { filterSessions, hasAttentionStatus } from "../core/sidebar-filter";
import { TOOL_META } from "../core/tool-icon";
import { $, cx, h } from "../dom";
import { t } from "../i18n";
import { expanded, select, toggleExpanded } from "../navigation";
import { orderedBlocks, worstStatus, type SessionEntry, type WindowView } from "../store";
import { saveSettings, settings } from "../settings";
import { isSidebarVisible, onSidebarOpen } from "./layout";
import { menu } from "./overlay";
import { renderStatusList } from "./status-list";
import { blockTool, sessionTool, statusLine, statusOf, windowName, windowStatus, windowTool } from "./status";
import { toolBadge } from "./tool-icons";

let searchQuery = "";
let sidebarDirty = false;

const moreButton = (label: string, items: () => Parameters<typeof menu>[1]) =>
  h("button", { className: "more", "aria-label": label, onclick: (e: Event) => menu(e.currentTarget as HTMLElement, items()) }, "⋯");

function sessionHeader(session: SessionEntry, index: number, open: boolean) {
  const windows = session.view?.windows ?? [];
  const isFirst = index === 0;
  const isLast = index === store.sessions.length - 1;
  return h(
    "div",
    { className: cx("session-row", app.current?.sessionId === session.session_id && "current") },
    h(
      "button",
      { className: "twisty", "aria-expanded": String(open), "aria-label": open ? t("たたむ", "Collapse") : t("開く", "Expand"), onclick: () => toggleExpanded(session.session_id) },
      open ? "▾" : "▸",
    ),
    h(
      "button",
      { className: "session-name", onclick: () => select(session.session_id) },
      toolBadge(sessionTool(session), worstStatus(windows.map(windowStatus))),
      h("span", { className: "label" }, session.label),
      h("span", { className: "count" }, session.view ? String(windows.length) : "…"),
    ),
    h(
      "button",
      { className: "more session-add-tab", "aria-label": t("新しいタブ", "New tab"), title: t("新しいタブ", "New tab"), onclick: () => void newWindow(session) },
      "＋",
    ),
    moreButton(t("セッションのメニュー", "Session menu"), () => [
      { label: t("新しいタブ", "New tab"), run: () => newWindow(session) },
      { label: t("名前を変更", "Rename"), run: () => renameSession(session) },
      !isFirst && { label: t("上へ移動", "Move up"), run: () => moveSession(session, -1) },
      !isLast && { label: t("下へ移動", "Move down"), run: () => moveSession(session, 1) },
      null,
      { label: t("セッションを閉じる", "Close session"), run: () => closeSession(session), danger: true },
    ]),
  );
}

function windowRow(session: SessionEntry, window: WindowView, index: number) {
  const paneCount = orderedBlocks(window).length;
  return h(
    "div",
    {
      className: cx(
        "window-row",
        app.current?.windowId === window.window_id && "current",
        session.view?.active_window_id === window.window_id && "active",
      ),
    },
    h(
      "button",
      { className: "window-name", onclick: () => select(session.session_id, window.window_id, undefined, { focusOnMac: true }) },
      toolBadge(windowTool(window), windowStatus(window)),
      h("span", { className: "label" }, windowName(window, index)),
      paneCount > 1 && h("span", { className: "count" }, t(`${paneCount} ペイン`, `${paneCount} panes`)),
    ),
    moreButton(t("タブのメニュー", "Tab menu"), () => [
      { label: t("名前を変更", "Rename"), run: () => renameWindow(session, window) },
      null,
      { label: t("タブを閉じる", "Close tab"), run: () => closeWindow(session, window), danger: true },
    ]),
    h("span", { className: "row-chevron", "aria-hidden": "true" }, "›"),
    statusLine(session, [window]),
  );
}

function sessionItem(session: SessionEntry, index: number, windows: WindowView[], forceOpen: boolean) {
  const open = forceOpen || expanded.has(session.session_id) || app.current?.sessionId === session.session_id;
  return h(
    "div",
    { className: "session" },
    sessionHeader(session, index, open),
    !open && statusLine(session, windows),
    open &&
      session.view &&
      h(
        "div",
        { className: "windows windows-card" },
        ...windows.map((window, i) => windowRow(session, window, i)),
        !searchQuery.trim() && h("button", { className: "window-add", onclick: () => newWindow(session) }, t("＋ 新しいタブ", "＋ New tab")),
      ),
  );
}

const REFRESH_TIMES_MS = 30_000;

function renderSessionTree() {
  const filtered = filterSessions(
    store.sessions,
    searchQuery,
    (id) => store.titles.get(id),
    statusOf,
    (id) => {
      const toolId = blockTool(id);
      const fg = store.processes.get(id)?.foreground;
      return [TOOL_META[toolId].label, toolId, store.apps.get(id), fg?.name, fg?.argv0];
    },
  );
  const items = filtered.map(({ session, windows }, index) =>
    sessionItem(session, index, windows, Boolean(searchQuery.trim())),
  );
  const emptyText = searchQuery.trim()
    ? t("一致するセッションがありません", "No matching sessions")
    : rex.state === "open"
      ? t("セッションがありません", "No sessions")
      : t("接続中…", "Connecting…");
  const empty = h("div", { className: "empty-list" }, emptyText);
  $("#session-list").replaceChildren(...(items.length ? items : [empty]));
}

export function renderSidebar() {
  if (!isSidebarVisible()) {
    sidebarDirty = true;
    return;
  }
  sidebarDirty = false;
  const attention = hasAttentionStatus(store.status.values());
  $("#attention-dot").classList.toggle("visible", !settings.statusList && attention);
  $("#sidebar-view").ariaPressed = String(settings.statusList);
  if (settings.statusList) renderStatusList(searchQuery);
  else renderSessionTree();
}

function setSearchOpen(open: boolean) {
  const bar = $("#sidebar-search-bar");
  const input = $<HTMLInputElement>("#sidebar-search");
  const button = $("#sidebar-search-btn");
  bar.hidden = !open;
  button.ariaPressed = String(open);
  if (open) {
    input.focus();
  } else {
    searchQuery = "";
    input.value = "";
    renderSidebar();
  }
}

export function setUpSidebarView() {
  $("#sidebar-view").addEventListener("click", () => {
    settings.statusList = !settings.statusList;
    saveSettings();
    renderSidebar();
  });
  $("#sidebar-search-btn").addEventListener("click", () => setSearchOpen($("#sidebar-search-bar").hidden === true));
  $("#sidebar-search-clear").addEventListener("click", () => setSearchOpen(false));
  const searchInput = $<HTMLInputElement>("#sidebar-search");
  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value;
    renderSidebar();
  });
  searchInput.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    setSearchOpen(false);
  });
  setInterval(() => settings.statusList && !document.hidden && renderStatusList(searchQuery), REFRESH_TIMES_MS);
  onSidebarOpen(() => {
    if (sidebarDirty) renderSidebar();
  });
}
