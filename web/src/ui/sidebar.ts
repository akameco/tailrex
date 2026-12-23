import {
  closeSession,
  closeWindow,
  moveSession,
  newWindowInLastTabDirectory,
  renameSession,
  renameWindow,
} from "../actions";
import { app, rex, store } from "../app";
import { filterSessions } from "../core/sidebar-filter";
import { hasExtendedBlocks } from "../core/rex-capabilities";
import { worstDotStatus } from "../core/status-dot";
import { TOOL_META } from "../core/tool-icon";
import { $, cx, h } from "../dom";
import { t } from "../i18n";
import { isSessionExpanded, select, toggleExpanded } from "../navigation";
import { orderedBlocks, type SessionEntry, type WindowView } from "../store";
import { saveSettings, settings } from "../settings";
import { openBlockPicker } from "./block-picker";
import { isSidebarVisible, onSidebarOpen } from "./layout";
import { type MenuItem, toggleMenu } from "./overlay";
import { renderStatusList } from "./status-list";
import {
  blockHostLabel,
  blockTool,
  statusLine,
  statusOf,
  windowDotStatus,
  windowHeadline,
  windowIsWorking,
  windowName,
  windowTool,
  workingDots,
} from "./status";
import { toolBadge } from "./tool-icons";

let searchQuery = "";
let sidebarDirty = false;
const reducedMotionQuery = matchMedia("(prefers-reduced-motion: reduce)");

const TAP_SLOP_PX = 12;
const TAP_MAX_MS = 500;
const NATIVE_CLICK_WAIT_MS = 80;
const DUPLICATE_CLICK_MS = 400;
const SCROLL_QUIET_MS = 300;

// Android の Chrome は、はじくスワイプで一覧を開いた直後のタップに click を出さない。
// pointerup まで届いて click が来なかったタップは、ここで click を補う。
function clickWhenBrowserDropsTap() {
  const list = $("#session-list");
  let press: { id: number; x: number; y: number; at: number } | null = null;
  let pending: ReturnType<typeof setTimeout> | undefined;
  let scrolledAt = -Infinity;
  let suppliedAt = -Infinity;
  let supplying = false;

  list.addEventListener(
    "scroll",
    () => {
      scrolledAt = performance.now();
      press = null;
    },
    { passive: true },
  );
  list.addEventListener(
    "pointerdown",
    (e) => {
      clearTimeout(pending);
      press = null;
      if (e.pointerType !== "touch" || !e.isPrimary) return;
      if (performance.now() - scrolledAt < SCROLL_QUIET_MS) return;
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp };
    },
    { passive: true },
  );
  list.addEventListener("pointercancel", () => {
    press = null;
  });
  list.addEventListener("pointerup", (e) => {
    const pressed = press;
    press = null;
    if (!pressed || pressed.id !== e.pointerId) return;
    if (e.timeStamp - pressed.at > TAP_MAX_MS) return;
    if (Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > TAP_SLOP_PX)
      return;
    const { clientX, clientY } = e;
    pending = setTimeout(() => {
      const button = document
        .elementFromPoint(clientX, clientY)
        ?.closest("button");
      if (!button || !list.contains(button)) return;
      suppliedAt = performance.now();
      supplying = true;
      try {
        button.click();
      } finally {
        supplying = false;
      }
    }, NATIVE_CLICK_WAIT_MS);
  });
  list.addEventListener(
    "click",
    (e) => {
      clearTimeout(pending);
      if (supplying || performance.now() - suppliedAt > DUPLICATE_CLICK_MS)
        return;
      e.stopPropagation();
      e.preventDefault();
    },
    { capture: true },
  );
}

function chevronSvg() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M4 6l4 4 4-4");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.8");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

const menuButton = (
  className: string,
  label: string,
  menuKey: string,
  items: () => MenuItem[],
) =>
  h(
    "button",
    {
      className,
      "aria-label": label,
      onclick: (e: Event) =>
        toggleMenu(e.currentTarget as HTMLElement, items(), menuKey),
    },
    "⋯",
  );

function sessionHeader(session: SessionEntry, index: number, open: boolean) {
  const windows = session.view?.windows ?? [];
  const isFirst = index === 0;
  const isLast = index === store.sessions.length - 1;
  const dot = !open
    ? worstDotStatus(
        windows.flatMap((w) =>
          orderedBlocks(w).map((b) => statusOf(b.block_id)),
        ),
      )
    : null;
  const working = !open && !dot && windows.some(windowIsWorking);
  return h(
    "div",
    { className: "session-header" },
    h(
      "button",
      {
        className: "session-twisty",
        "aria-expanded": String(open),
        "aria-label": open ? t("たたむ", "Collapse") : t("開く", "Expand"),
        onclick: () => toggleExpanded(session.session_id),
      },
      chevronSvg(),
    ),
    h(
      "h3",
      { className: "session-title", title: session.label },
      session.label,
    ),
    !open &&
      session.view &&
      h(
        "span",
        { className: "session-collapsed-count" },
        String(windows.length),
      ),
    dot &&
      h("span", {
        className: `dot dot-${dot.status}`,
        "aria-hidden": "true",
      }),
    working && workingDots(),
    h(
      "span",
      { className: "session-actions" },
      h(
        "button",
        {
          className: "session-action-btn",
          "aria-label": t("新しいタブ", "New tab"),
          title: t("新しいタブ", "New tab"),
          onclick: () => void newWindowInLastTabDirectory(session),
        },
        "＋",
      ),
      menuButton(
        "session-action-btn",
        t("セッションのメニュー", "Session menu"),
        `session:${session.session_id}`,
        () => [
          {
            label: t("新しいタブ", "New tab"),
            run: () => newWindowInLastTabDirectory(session),
          },
          hasExtendedBlocks(store.catalog) && {
            label: t("ブロックを開く…", "Open block…"),
            run: () =>
              openBlockPicker($("#open-settings"), {
                sessionId: session.session_id,
              }),
          },
          {
            label: t("名前を変更", "Rename"),
            run: () => renameSession(session),
          },
          !isFirst && {
            label: t("上へ移動", "Move up"),
            run: () => moveSession(session, -1),
          },
          !isLast && {
            label: t("下へ移動", "Move down"),
            run: () => moveSession(session, 1),
          },
          null,
          {
            label: t("セッションを閉じる", "Close session"),
            run: () => closeSession(session),
            danger: true,
          },
        ],
      ),
    ),
  );
}

function windowRow(session: SessionEntry, window: WindowView, index: number) {
  const blocks = orderedBlocks(window);
  const paneCount = blocks.length;
  const dotStatus = windowDotStatus(window);
  const working = windowIsWorking(window);
  const news = windowHeadline(window);
  const urgentBlockId =
    news && (news.status === "blocked" || news.status === "error")
      ? news.blockId
      : undefined;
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
      {
        className: "window-main",
        onclick: () =>
          select(session.session_id, window.window_id, urgentBlockId, {
            focusOnMac: true,
          }),
      },
      toolBadge(windowTool(window), dotStatus),
      h(
        "span",
        { className: "window-meta" },
        h(
          "span",
          { className: "window-title-row" },
          h("span", { className: "window-title" }, windowName(window, index)),
          (() => {
            const shown =
              blocks.find((b) => b.block_id === window.focused_block_id) ??
              blocks[0];
            const hostLabel = shown ? blockHostLabel(shown.block_id) : null;
            return hostLabel
              ? h("span", { className: "host-badge" }, `@${hostLabel}`)
              : null;
          })(),
          paneCount > 1 &&
            h("span", { className: "window-pane-count" }, String(paneCount)),
        ),
        news &&
          h(
            "span",
            {
              className: cx("window-sub", `status-${news.status}`),
              title: news.text,
            },
            news.text,
          ),
      ),
      working && workingDots(),
    ),
    menuButton(
      "window-more",
      t("タブのメニュー", "Tab menu"),
      `window:${session.session_id}:${window.window_id}`,
      () => [
        {
          label: t("名前を変更", "Rename"),
          run: () => renameWindow(session, window),
        },
        null,
        {
          label: t("タブを閉じる", "Close tab"),
          run: () => closeWindow(session, window),
          danger: true,
        },
      ],
    ),
    h("span", { className: "row-chevron", "aria-hidden": "true" }, "›"),
  );
}

function sessionItem(
  session: SessionEntry,
  index: number,
  windows: WindowView[],
  forceOpen: boolean,
) {
  const open =
    forceOpen ||
    isSessionExpanded(session.session_id) ||
    app.current?.sessionId === session.session_id;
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
        ...(windows.length
          ? windows.map((window, i) => windowRow(session, window, i))
          : [
              !searchQuery.trim() &&
                h(
                  "button",
                  {
                    className: "window-add",
                    onclick: () => newWindowInLastTabDirectory(session),
                  },
                  t("＋ 新しいタブ", "＋ New tab"),
                ),
            ]),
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
      return [
        TOOL_META[toolId].label,
        toolId,
        store.apps.get(id),
        fg?.name,
        fg?.argv0,
      ];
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
  const dot = worstDotStatus(
    store.sessions.flatMap((s) =>
      (s.view?.windows ?? []).flatMap((w) =>
        orderedBlocks(w).map((b) => statusOf(b.block_id)),
      ),
    ),
  );
  const attentionEl = $("#attention-dot");
  if (!settings.statusList && dot) {
    attentionEl.className = `attention-dot dot dot-${dot.status} visible`;
  } else {
    attentionEl.classList.remove("visible");
  }
  $("#sidebar-view").ariaPressed = String(settings.statusList);
  if (settings.statusList) renderStatusList(searchQuery);
  else renderSessionTree();
}

function animateListSwitch() {
  if (reducedMotionQuery.matches) return;
  const list = $("#session-list");
  list.animate?.(
    [
      { opacity: 0.25, transform: "translateY(4px)" },
      { opacity: 1, transform: "translateY(0)" },
    ],
    { duration: 160, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
  );
}

function setSearchOpen(open: boolean) {
  const bar = $("#sidebar-search-bar");
  const input = $<HTMLInputElement>("#sidebar-search");
  const button = $("#sidebar-search-btn");
  bar.classList.toggle("is-open", open);
  bar.setAttribute("aria-hidden", String(!open));
  bar.inert = !open;
  button.ariaPressed = String(open);
  if (open) {
    input.focus();
  } else {
    input.blur();
    searchQuery = "";
    input.value = "";
    renderSidebar();
  }
}

export function setUpSidebarView() {
  clickWhenBrowserDropsTap();
  $("#sidebar-view").addEventListener("click", () => {
    settings.statusList = !settings.statusList;
    saveSettings();
    renderSidebar();
    animateListSwitch();
  });
  $("#sidebar-search-btn").addEventListener("click", () =>
    setSearchOpen(!$("#sidebar-search-bar").classList.contains("is-open")),
  );
  $("#sidebar-search-clear").addEventListener("click", () =>
    setSearchOpen(false),
  );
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
  setInterval(() => {
    if (!settings.statusList || document.hidden) return;
    if (!isSidebarVisible()) {
      sidebarDirty = true;
      return;
    }
    renderStatusList(searchQuery);
  }, REFRESH_TIMES_MS);
  onSidebarOpen(() => {
    if (sidebarDirty) renderSidebar();
  });
}
