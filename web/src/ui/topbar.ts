import { clearScreen, closePane, newWindow, reloadApp, splitPane } from "../actions";
import { app, rex, store } from "../app";
import { summarizeOtherAttention, type AttentionPane } from "../core/attention";
import { computeContainerScrollLeft } from "../core/pill-scroll";
import { TOOL_META } from "../core/tool-icon";
import { $, h } from "../dom";
import { t } from "../i18n";
import { select } from "../navigation";
import type { SwipeProgress } from "../pane-manager";
import { openAllPortsMenu, openPreviewMenu, getSessionPorts } from "../preview";
import { orderedBlocks, worstStatus, type ProgramStatus, type SessionEntry, type WindowView } from "../store";
import { openAttachMenu } from "../uploads";
import { onViewportChange } from "./layout";
import { menu } from "./overlay";
import { openSnippets } from "./snippets";
import { syncPaneMinimapIfVisible } from "./pane-minimap";
import { blockName, blockTool, statusOf, windowName, windowStatus, windowTool } from "./status";
import { copyScreen, openTextView } from "./textview";
import { toolBadge, toolIcon } from "./tool-icons";

function renderTitle(session: SessionEntry | undefined, window: WindowView | undefined, windowIndex: number) {
  const sessionName = session?.label ?? "Rex";
  if (!window) {
    $("#title").replaceChildren(h("span", { className: "title-primary" }, sessionName));
    return;
  }
  const activeTool = app.current?.blockId ? blockTool(app.current.blockId) : windowTool(window);
  $("#title").replaceChildren(
    h(
      "span",
      { className: "title-heading" },
      toolIcon(activeTool),
      h("span", { className: "title-primary" }, windowName(window, windowIndex)),
    ),
    h("span", { className: "title-sep" }, " / "),
    h("span", { className: "title-secondary" }, sessionName),
  );
}

let renderedTabKey = "";
let renderedPaneKey = "";
let nextAttentionTarget: AttentionPane | null = null;
const badgeKey = (tool: string, status: ProgramStatus | null | undefined) => `${tool}:${status?.status ?? ""}`;

function closeTabPopover() {
  const popover = $("#tab-popover");
  if (popover.matches(":popover-open")) popover.hidePopover();
}

function positionTabPopover() {
  const popover = $("#tab-popover");
  const mainRect = $("#main").getBoundingClientRect();
  const dockRect = $("#bottom-dock").getBoundingClientRect();
  popover.style.top = `${Math.round(dockRect.top - 8)}px`;
  popover.style.left = `${Math.round(mainRect.left + mainRect.width / 2)}px`;
  popover.style.maxWidth = `${Math.max(200, Math.round(mainRect.width - 20))}px`;
}

function syncPillIndicator(buttonsHost: HTMLElement, indicator: HTMLElement, activeIndex: number) {
  const activeBtn = buttonsHost.children[activeIndex] as HTMLElement | undefined;
  if (!activeBtn) {
    indicator.style.width = "0px";
    indicator.style.transform = "translateX(0px)";
    return;
  }
  const apply = () => {
    const width = activeBtn.offsetWidth;
    if (!width) return;
    indicator.style.width = `${width}px`;
    indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
    const scroller = buttonsHost.parentElement;
    if (scroller && scroller.scrollWidth > scroller.clientWidth) {
      const padding = buttonsHost.offsetLeft;
      const nextScrollLeft = computeContainerScrollLeft({
        itemLeft: padding + activeBtn.offsetLeft,
        itemWidth: activeBtn.offsetWidth,
        containerScrollLeft: scroller.scrollLeft,
        containerClientWidth: scroller.clientWidth,
        containerScrollWidth: scroller.scrollWidth,
        padding,
      });
      if (nextScrollLeft !== scroller.scrollLeft) scroller.scrollLeft = nextScrollLeft;
    }
  };
  if (activeBtn.offsetWidth > 0) apply();
  else requestAnimationFrame(apply);
}

export function setPanePillSwipeProgress(state: SwipeProgress | null) {
  const buttonsHost = $("#pane-pill-buttons");
  const indicator = $("#pane-pill-indicator");
  if (!state) {
    indicator.classList.remove("is-dragging");
    const activeIndex = [...buttonsHost.children].findIndex((el) => el.classList.contains("current"));
    syncPillIndicator(buttonsHost, indicator, Math.max(0, activeIndex));
    return;
  }
  const children = [...buttonsHost.children] as HTMLElement[];
  const fromBtn = children.find((el) => el.dataset.blockId === state.fromBlockId);
  if (!fromBtn || !fromBtn.offsetWidth) return;
  const toBtn = state.toBlockId ? children.find((el) => el.dataset.blockId === state.toBlockId) : undefined;
  const fromLeft = fromBtn.offsetLeft;
  const fromWidth = fromBtn.offsetWidth;
  const toLeft = toBtn ? toBtn.offsetLeft : fromLeft;
  const toWidth = toBtn ? toBtn.offsetWidth : fromWidth;
  indicator.classList.add("is-dragging");
  indicator.style.width = `${fromWidth + (toWidth - fromWidth) * state.progress}px`;
  indicator.style.transform = `translateX(${fromLeft + (toLeft - fromLeft) * state.progress}px)`;
}

function renderTabPill(session: SessionEntry) {
  const windows = session.view?.windows ?? [];
  const buttonsHost = $("#tab-pill-buttons");
  const key = `${session.session_id}:${windows.map((w) => w.window_id).join(",")}`;
  if (key !== renderedTabKey) {
    renderedTabKey = key;
    buttonsHost.replaceChildren(
      ...windows.map((win, i) => {
        const label = windowName(win, i);
        const tool = windowTool(win);
        const status = windowStatus(win);
        return h(
          "button",
          {
            className: "dock-tab-btn",
            title: `${label} · ${TOOL_META[tool].label}`,
            "aria-label": label,
            "data-badge-key": badgeKey(tool, status),
            onclick: () => {
              select(session.session_id, win.window_id, undefined, { focusOnMac: true });
              closeTabPopover();
            },
          },
          toolBadge(tool, status),
          h("span", { className: "dock-tab-label" }, label),
        );
      }),
    );
  } else {
    for (const [i, win] of windows.entries()) {
      const btn = buttonsHost.children[i] as HTMLButtonElement | undefined;
      if (!btn) continue;
      const label = windowName(win, i);
      const tool = windowTool(win);
      const status = windowStatus(win);
      const key = badgeKey(tool, status);
      const title = `${label} · ${TOOL_META[tool].label}`;
      if (btn.title !== title) btn.title = title;
      if (btn.ariaLabel !== label) btn.ariaLabel = label;
      if (btn.dataset.badgeKey !== key) {
        btn.dataset.badgeKey = key;
        btn.firstElementChild?.replaceWith(toolBadge(tool, status));
      }
      const textEl = btn.lastElementChild;
      if (textEl && textEl.textContent !== label) textEl.textContent = label;
    }
  }
  const activeIndex = Math.max(0, windows.findIndex((w) => w.window_id === app.current?.windowId));
  for (const [i, btn] of [...buttonsHost.children].entries()) {
    const isCurrent = i === activeIndex;
    btn.classList.toggle("current", isCurrent);
    if (isCurrent) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  }
  if ($("#tab-popover").matches(":popover-open")) {
    syncPillIndicator(buttonsHost, $("#tab-pill-indicator"), activeIndex);
  }
}

function renderBottomDock(session: SessionEntry | undefined, window: WindowView | undefined) {
  const dock = $("#bottom-dock");
  const tabTrigger = $<HTMLButtonElement>("#tab-trigger");
  tabTrigger.disabled = !session?.view;
  dock.hidden = !session?.view;
  if (!session?.view || dock.hidden) {
    renderedPaneKey = "";
    return;
  }
  const windows = session.view.windows;
  const activeTabIndex = Math.max(0, windows.findIndex((w) => w.window_id === app.current?.windowId));
  $("#tab-trigger-count").textContent = windows.length > 1 ? `${activeTabIndex + 1}/${windows.length}` : String(windows.length);
  const otherStatus = worstStatus(windows.filter((w) => w.window_id !== app.current?.windowId).map(windowStatus));
  const triggerDot = $("#tab-trigger-dot");
  triggerDot.hidden = !otherStatus;
  if (otherStatus) triggerDot.className = `tab-trigger-dot dot dot-${otherStatus.status}`;

  renderPreviewButton();

  const paneControls = $("#pane-controls");
  const blocks = window ? orderedBlocks(window) : [];
  const hasMultiplePanes = Boolean(window && blocks.length >= 2);
  paneControls.hidden = !hasMultiplePanes;
  if (!window || !hasMultiplePanes) {
    renderedPaneKey = "";
    return;
  }
  const buttonsHost = $("#pane-pill-buttons");
  const key = `${session.session_id}:${window.window_id}:${blocks.map((b) => b.block_id).join(",")}`;
  if (key !== renderedPaneKey) {
    renderedPaneKey = key;
    buttonsHost.replaceChildren(
      ...blocks.map((block, i) => {
        const tool = blockTool(block.block_id);
        const status = statusOf(block.block_id);
        const label = `${i + 1}: ${blockName(block.block_id, block.label)}`;
        return h(
          "button",
          {
            className: "dock-pane-btn",
            "aria-label": label,
            title: `${label} · ${TOOL_META[tool].label}`,
            "data-block-id": block.block_id,
            "data-badge-key": badgeKey(tool, status),
            onclick: () => select(session.session_id, window.window_id, block.block_id, { focusOnMac: true }),
          },
          toolBadge(tool, status),
        );
      }),
    );
  } else {
    for (const [i, block] of blocks.entries()) {
      const btn = buttonsHost.children[i] as HTMLButtonElement | undefined;
      if (!btn) continue;
      const tool = blockTool(block.block_id);
      const status = statusOf(block.block_id);
      const key = badgeKey(tool, status);
      const label = `${i + 1}: ${blockName(block.block_id, block.label)}`;
      const title = `${label} · ${TOOL_META[tool].label}`;
      if (btn.ariaLabel !== label) btn.ariaLabel = label;
      if (btn.title !== title) btn.title = title;
      if (btn.dataset.badgeKey !== key) {
        btn.dataset.badgeKey = key;
        btn.firstElementChild?.replaceWith(toolBadge(tool, status));
      }
    }
  }
  const activeIndex = Math.max(0, blocks.findIndex((b) => b.block_id === app.current?.blockId));
  for (const [i, btn] of [...buttonsHost.children].entries()) {
    const isCurrent = i === activeIndex;
    btn.classList.toggle("current", isCurrent);
    if (isCurrent) btn.setAttribute("aria-current", "true");
    else btn.removeAttribute("aria-current");
  }
  syncPillIndicator(buttonsHost, $("#pane-pill-indicator"), activeIndex);
}

function renderPreviewButton() {
  const btn = $<HTMLButtonElement>("#dock-preview");
  const countBadge = $("#dock-preview-count");
  const { visible } = getSessionPorts();
  btn.hidden = visible.length === 0;
  if (visible.length === 0) {
    countBadge.hidden = true;
    return;
  }
  const first = visible[0]!;
  const extra = visible.length > 1 ? ` +${visible.length - 1}` : "";
  $("#dock-preview-label").textContent = `:${first.port}${extra}`;
  countBadge.hidden = visible.length <= 1;
  if (visible.length > 1) countBadge.textContent = String(visible.length);
  const title =
    visible.length === 1
      ? t(
          `開発サーバーを開く (:${first.port}${first.processName ? ` · ${first.processName}` : ""})`,
          `Open dev server (:${first.port}${first.processName ? ` · ${first.processName}` : ""})`,
        )
      : t(`開発サーバーを開く (${visible.length}件)`, `Open dev server (${visible.length})`);
  btn.title = title;
  btn.ariaLabel = title;
}

function renderAttentionIndicator() {
  const summary = summarizeOtherAttention(store.sessions, statusOf, app.current);
  nextAttentionTarget = summary.nextTarget;

  const menuDot = $("#menu-attention-dot");
  if (summary.otherSessionCount > 0 && summary.otherSessionWorst) {
    menuDot.hidden = false;
    menuDot.className = `menu-attention-dot dot dot-${summary.otherSessionWorst}`;
  } else {
    menuDot.hidden = true;
  }

  const jumpBtn = $<HTMLButtonElement>("#attention-jump");
  const visible = summary.total > 0 && summary.worstStatus !== null;
  jumpBtn.classList.toggle("is-visible", visible);
  jumpBtn.setAttribute("aria-hidden", String(!visible));
  jumpBtn.tabIndex = visible ? 0 : -1;
  if (!visible) return;

  $("#attention-jump-dot").className = `dot dot-${summary.worstStatus}`;
  $("#attention-jump-count").textContent = String(summary.total);
  const label = t(`入力待ちのペインへ移動（${summary.total}件）`, `Jump to waiting pane (${summary.total})`);
  jumpBtn.ariaLabel = label;
  jumpBtn.title = label;
}

export function renderTopbar() {
  const session = app.current ? store.session(app.current.sessionId) : undefined;
  const windows = session?.view?.windows ?? [];
  const windowIndex = windows.findIndex((w) => w.window_id === app.current?.windowId);
  const window = windows[windowIndex];
  renderTitle(session, window, windowIndex);
  if (!session?.view) {
    renderedTabKey = "";
    closeTabPopover();
  } else {
    renderTabPill(session);
  }
  renderBottomDock(session, window);
  syncPaneMinimapIfVisible(window, app.current?.blockId);
  renderAttentionIndicator();
}

const CONNECTION_TITLE = { open: t("接続中", "Connected"), connecting: t("接続しています", "Connecting"), closed: t("切断", "Disconnected") };
const CONNECTION_BANNER = { open: "", connecting: t("接続しています…", "Connecting…"), closed: t("切断されました。再接続します…", "Disconnected. Reconnecting…") };

function terminalBanner() {
  if (rex.state !== "open") return CONNECTION_BANNER[rex.state];
  const status = app.terminalStatus;
  if (status === "ready") return "";
  if (status === "connecting") return t("接続しています…", "Connecting…");
  if (status === "closed") return t("このペインは閉じられました", "This pane was closed");
  if (status.startsWith("reconnecting (")) {
    const detail = status.slice("reconnecting (".length, -1);
    return t(`再接続しています（${detail}）…`, `Reconnecting (${detail})…`);
  }
  if (status.startsWith("error: ")) {
    const message = status.slice("error: ".length);
    return t(`エラー: ${message}`, `Error: ${message}`);
  }
  return status;
}

export function renderStatus() {
  const dot = $("#conn");
  dot.className = `conn conn-${rex.state}`;
  dot.title = CONNECTION_TITLE[rex.state];
  const banner = $("#term-status");
  const text = terminalBanner();
  const visible = Boolean(text);
  if (visible) banner.textContent = text;
  banner.classList.toggle("is-visible", visible);
  banner.setAttribute("aria-hidden", String(!visible));
}

export function setScrollBottomVisible(visible: boolean) {
  const btn = $("#scroll-bottom");
  btn.classList.toggle("is-visible", visible);
  btn.setAttribute("aria-hidden", String(!visible));
  btn.tabIndex = visible ? 0 : -1;
}

export function setUpPaneMenu() {
  const tabTrigger = $<HTMLButtonElement>("#tab-trigger");
  const tabPopover = $("#tab-popover");
  tabPopover.addEventListener("beforetoggle", (e) => {
    if ((e as ToggleEvent).newState === "open") positionTabPopover();
  });
  tabPopover.addEventListener("toggle", (e) => {
    const isOpen = (e as ToggleEvent).newState === "open";
    tabTrigger.setAttribute("aria-expanded", String(isOpen));
    if (!isOpen) return;
    positionTabPopover();
    const session = app.current ? store.session(app.current.sessionId) : undefined;
    const windows = session?.view?.windows ?? [];
    const activeIndex = Math.max(0, windows.findIndex((w) => w.window_id === app.current?.windowId));
    syncPillIndicator($("#tab-pill-buttons"), $("#tab-pill-indicator"), activeIndex);
  });
  onViewportChange(() => {
    if (tabPopover.matches(":popover-open")) positionTabPopover();
  });
  $("#tab-add-btn").addEventListener("click", () => {
    const session = app.current ? store.session(app.current.sessionId) : undefined;
    if (session) void newWindow(session);
    closeTabPopover();
  });
  $("#pane-add-btn").addEventListener("click", () => void splitPane("horizontal"));
  const dockPreview = $("#dock-preview");
  const dockAttach = $("#dock-attach");
  const dockSnippets = $("#dock-snippets");
  dockPreview.addEventListener("pointerdown", (e) => e.preventDefault());
  dockAttach.addEventListener("pointerdown", (e) => e.preventDefault());
  dockSnippets.addEventListener("pointerdown", (e) => e.preventDefault());
  dockPreview.addEventListener("click", (e) => openPreviewMenu(e.currentTarget as HTMLElement));
  dockAttach.addEventListener("click", (e) => openAttachMenu(e.currentTarget as HTMLElement));
  dockSnippets.addEventListener("click", (e) => openSnippets(e.currentTarget as HTMLElement));
  $("#attention-jump").addEventListener("click", () => {
    if (nextAttentionTarget) {
      select(nextAttentionTarget.sessionId, nextAttentionTarget.windowId, nextAttentionTarget.blockId, { focusOnMac: true });
    }
  });

  const pillWrap = $("#pane-pill-wrap");
  let scrubPointerId: number | null = null;
  let scrubStartX = 0;
  let scrubbing = false;
  let suppressNextPillClick = false;
  const selectPaneAtClientX = (clientX: number) => {
    const session = app.current ? store.session(app.current.sessionId) : undefined;
    const window = session?.view?.windows.find((w) => w.window_id === app.current?.windowId);
    if (!session || !window) return;
    const buttons = [...$("#pane-pill-buttons").children] as HTMLElement[];
    if (!buttons.length) return;
    let best = buttons[0]!;
    let bestDist = Infinity;
    for (const btn of buttons) {
      const rect = btn.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right) {
        best = btn;
        break;
      }
      const dist = Math.abs(clientX - (rect.left + rect.right) / 2);
      if (dist < bestDist) {
        bestDist = dist;
        best = btn;
      }
    }
    const blockId = best.dataset.blockId;
    if (blockId && blockId !== app.current?.blockId) {
      select(session.session_id, window.window_id, blockId, { focusOnMac: true });
    }
  };
  pillWrap.addEventListener("pointerdown", (e) => {
    suppressNextPillClick = false;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    scrubPointerId = e.pointerId;
    scrubStartX = e.clientX;
    scrubbing = false;
  });
  pillWrap.addEventListener("pointermove", (e) => {
    if (e.pointerId !== scrubPointerId) return;
    if (!scrubbing) {
      if (Math.abs(e.clientX - scrubStartX) < 6) return;
      scrubbing = true;
      try {
        pillWrap.setPointerCapture(e.pointerId);
      } catch {}
    }
    selectPaneAtClientX(e.clientX);
  });
  const endScrub = (e: PointerEvent) => {
    if (e.pointerId !== scrubPointerId) return;
    if (scrubbing) suppressNextPillClick = true;
    scrubPointerId = null;
    scrubbing = false;
    try {
      if (pillWrap.hasPointerCapture(e.pointerId)) pillWrap.releasePointerCapture(e.pointerId);
    } catch {}
  };
  pillWrap.addEventListener("pointerup", endScrub);
  pillWrap.addEventListener("pointercancel", endScrub);
  pillWrap.addEventListener(
    "click",
    (e) => {
      if (!suppressNextPillClick) return;
      suppressNextPillClick = false;
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true },
  );

  $("#pane-menu").addEventListener("click", (e) => {
    const anchor = e.currentTarget as HTMLElement;
    menu(anchor, [
      { label: t("右に分割", "Split right"), run: () => splitPane("horizontal") },
      { label: t("下に分割", "Split down"), run: () => splitPane("vertical") },
      { label: t("開発サーバーを開く…", "Open dev server…"), run: () => openAllPortsMenu(anchor) },
      { label: t("テキストを選択…", "Select text…"), run: openTextView },
      { label: t("画面のテキストをコピー", "Copy screen text"), run: copyScreen },
      { label: t("画面をクリア", "Clear screen"), run: clearScreen },
      { label: t("再読み込み", "Reload"), run: reloadApp },
      null,
      { label: t("ペインを閉じる", "Close pane"), run: closePane, danger: true },
    ]);
  });
}
