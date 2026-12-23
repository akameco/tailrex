import { tryCapturePointer, tryReleasePointer, tryVibrate } from "../dom.ts";
import {
  clearScreen,
  closePane,
  newWindow,
  reloadApp,
  splitPane,
} from "../actions";
import { app, rex, store } from "../app";
import { summarizeOtherAttention, type AttentionPane } from "../core/attention";
import {
  computeSheetPosition,
  computeVerticalScrollTop,
  pickPaneStackTools,
  pickTabStackTools,
} from "../core/dock";
import { computeContainerScrollLeft } from "../core/pill-scroll";
import { blockHasMethod, hasExtendedBlocks } from "../core/rex-capabilities";
import { dotStatusOf, worstDotStatus } from "../core/status-dot";
import { TOOL_META, type ToolId } from "../core/tool-icon";
import { $, h } from "../dom";
import { t } from "../i18n";
import { lastBlockForWindow, select } from "../navigation";
import type { SwipeProgress } from "../pane-manager";
import { formatPortPrimaryLabel } from "../core/ports";
import {
  getSessionPorts,
  openAllPortsMenu,
  openPreviewMenu,
  setPreviewConfigListener,
  syncPreviewConfig,
} from "../preview";
import {
  orderedBlocks,
  type ProgramStatus,
  type SessionEntry,
  type WindowView,
} from "../store";
import { renderAttachSheet, setUpAttachSheet } from "../uploads";
import { onViewportChange } from "./layout";
import { hasBlockActionsForCurrent, renderBlockActions } from "./block-actions";
import { openBlockPicker } from "./block-picker";
import { closeMenu, isMenuOpenFrom, toggleMenu } from "./overlay";
import { renderSnippetsSheet, setUpSnippetsSheet } from "./snippets";
import { syncPaneMinimapIfVisible } from "./pane-minimap";
import {
  blockHostLabel,
  blockName,
  blockTool,
  statusOf,
  windowDotStatus,
  windowHeadline,
  windowIsWorking,
  windowName,
  windowTool,
  workingDots,
} from "./status";
import { toolBadge, toolIcon } from "./tool-icons";

let renderedTitleKey = "";

function renderTitle(
  session: SessionEntry | undefined,
  window: WindowView | undefined,
  windowIndex: number,
) {
  const sessionName = session?.label ?? "Tailrex";
  if (!window) {
    const key = `${sessionName}\0`;
    if (key === renderedTitleKey) return;
    renderedTitleKey = key;
    $("#title").replaceChildren(
      h("span", { className: "title-primary" }, sessionName),
    );
    return;
  }
  const activeTool = app.current?.blockId
    ? blockTool(app.current.blockId)
    : windowTool(window);
  const hostLabel = app.current?.blockId
    ? blockHostLabel(app.current.blockId)
    : null;
  const title = windowName(window, windowIndex);
  const key = `${sessionName}\0${window.window_id}\0${title}\0${activeTool}\0${hostLabel ?? ""}`;
  if (key === renderedTitleKey) return;
  renderedTitleKey = key;
  $("#title").replaceChildren(
    h(
      "span",
      { className: "title-heading" },
      toolIcon(activeTool),
      h("span", { className: "title-primary" }, title),
      hostLabel && h("span", { className: "host-badge" }, `@${hostLabel}`),
    ),
    h("span", { className: "title-sep" }, " / "),
    h("span", { className: "title-secondary" }, sessionName),
  );
}

let renderedTabKey = "";
let renderedPaneKey = "";
let swipePillCache: {
  key: string;
  fromLeft: number;
  fromWidth: number;
  toLeft: number;
  toWidth: number;
} | null = null;
let nextAttentionTarget: AttentionPane | null = null;
const badgeKey = (tool: string, status: ProgramStatus | null | undefined) =>
  `${tool}:${status?.status ?? ""}`;

const SVG_NS = "http://www.w3.org/2000/svg";

function checkSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("class", "tab-sheet-check");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M5.5 12.5 10 17l8.5-9.5");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2.2");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

export function closeDockPopovers() {
  for (const id of [
    "#tab-popover",
    "#action-dial",
    "#attach-popover",
    "#snippets-popover",
    "#block-picker-popover",
    "#block-actions-popover",
    "#settings-popover",
    "#menu",
  ]) {
    const el = document.querySelector<HTMLElement>(id);
    if (el?.matches(":popover-open")) el.hidePopover();
  }
}

/**
 * Sheets and the menu opened from the trigger's dial are anchored to the
 * trigger, so a press there closes them instead of reopening the dial.
 */
function closeSheetsOnSecondPress(trigger: HTMLElement, sheets: HTMLElement[]) {
  const sheetIsOpen = () =>
    isMenuOpenFrom(trigger) ||
    sheets.some((sheet) => sheet.matches(":popover-open"));
  let sheetWasOpenAtPress = false;
  trigger.addEventListener("pointerdown", () => {
    sheetWasOpenAtPress = sheetIsOpen();
  });
  trigger.addEventListener("click", (e) => {
    const sheetWasOpen = sheetWasOpenAtPress || sheetIsOpen();
    sheetWasOpenAtPress = false;
    if (!sheetWasOpen) return;
    e.preventDefault();
    closeMenu();
    for (const sheet of sheets)
      if (sheet.matches(":popover-open")) sheet.hidePopover();
  });
}

export function positionDockPopover(
  popover: HTMLElement,
  anchor: HTMLElement,
  align: "left" | "right",
  preferredMaxWidth: number,
  bounds: HTMLElement = $("#main"),
) {
  const pos = computeSheetPosition({
    anchorRect: anchor.getBoundingClientRect(),
    boundsRect: bounds.getBoundingClientRect(),
    align,
    preferredMaxWidth,
    margin: 8,
  });
  popover.style.left = `${pos.left}px`;
  popover.style.top = `${pos.top}px`;
  popover.style.maxWidth = `${pos.maxWidth}px`;
  popover.style.setProperty("--sheet-max-h", `${pos.maxHeight}px`);
}

function scrollActiveTabIntoView(list: HTMLElement, activeIndex: number) {
  const activeBtn = list.children[activeIndex] as HTMLElement | undefined;
  if (!activeBtn || list.scrollHeight <= list.clientHeight) return;
  const nextTop = computeVerticalScrollTop({
    itemTop: activeBtn.offsetTop,
    itemHeight: activeBtn.offsetHeight,
    containerScrollTop: list.scrollTop,
    containerClientHeight: list.clientHeight,
    containerScrollHeight: list.scrollHeight,
    padding: 6,
  });
  if (nextTop !== list.scrollTop) list.scrollTop = nextTop;
}

function syncPillIndicator(
  buttonsHost: HTMLElement,
  indicator: HTMLElement,
  activeIndex: number,
) {
  const activeBtn = buttonsHost.children[activeIndex] as
    HTMLElement | undefined;
  if (!activeBtn) {
    indicator.style.width = "0px";
    indicator.style.transform = "translateX(0px)";
    return;
  }
  const apply = () => {
    const width = activeBtn.offsetWidth;
    if (!width) return;
    const left = activeBtn.offsetLeft;
    const scroller = buttonsHost.parentElement;
    let nextScrollLeft: number | null = null;
    if (scroller && scroller.scrollWidth > scroller.clientWidth) {
      const padding = buttonsHost.offsetLeft;
      const computed = computeContainerScrollLeft({
        itemLeft: padding + left,
        itemWidth: width,
        containerScrollLeft: scroller.scrollLeft,
        containerClientWidth: scroller.clientWidth,
        containerScrollWidth: scroller.scrollWidth,
        padding,
      });
      if (computed !== scroller.scrollLeft) nextScrollLeft = computed;
    }
    indicator.style.width = `${width}px`;
    indicator.style.transform = `translateX(${left}px)`;
    if (scroller && nextScrollLeft !== null)
      scroller.scrollLeft = nextScrollLeft;
  };
  if (activeBtn.offsetWidth > 0) apply();
  else requestAnimationFrame(apply);
}

export function setPanePillSwipeProgress(state: SwipeProgress | null) {
  const buttonsHost = $("#pane-pill-buttons");
  const indicator = $("#pane-pill-indicator");
  if (!state) {
    swipePillCache = null;
    indicator.classList.remove("is-dragging");
    const activeIndex = [...buttonsHost.children].findIndex((el) =>
      el.classList.contains("current"),
    );
    syncPillIndicator(buttonsHost, indicator, Math.max(0, activeIndex));
    return;
  }
  const cacheKey = `${renderedPaneKey}:${state.fromBlockId}:${state.toBlockId ?? ""}`;
  let metrics = swipePillCache;
  if (!metrics || metrics.key !== cacheKey) {
    const children = [...buttonsHost.children] as HTMLElement[];
    const fromBtn = children.find(
      (el) => el.dataset.blockId === state.fromBlockId,
    );
    if (!fromBtn || !fromBtn.offsetWidth) return;
    const toBtn = state.toBlockId
      ? children.find((el) => el.dataset.blockId === state.toBlockId)
      : undefined;
    metrics = {
      key: cacheKey,
      fromLeft: fromBtn.offsetLeft,
      fromWidth: fromBtn.offsetWidth,
      toLeft: toBtn ? toBtn.offsetLeft : fromBtn.offsetLeft,
      toWidth: toBtn ? toBtn.offsetWidth : fromBtn.offsetWidth,
    };
    swipePillCache = metrics;
  }
  indicator.classList.add("is-dragging");
  indicator.style.width = `${metrics.fromWidth + (metrics.toWidth - metrics.fromWidth) * state.progress}px`;
  indicator.style.transform = `translateX(${metrics.fromLeft + (metrics.toLeft - metrics.fromLeft) * state.progress}px)`;
}

function windowStackTools(win: WindowView): ToolId[] {
  const blocks = orderedBlocks(win);
  if (blocks.length === 0) return [windowTool(win)];
  const frontBlockId =
    win.window_id === app.current?.windowId
      ? app.current.blockId
      : (lastBlockForWindow(win.window_id) ?? win.focused_block_id);
  return pickPaneStackTools(
    blocks.map((b) => ({ blockId: b.block_id, tool: blockTool(b.block_id) })),
    frontBlockId,
    3,
  );
}

function tabRowBadge(
  tools: readonly ToolId[],
  status: ProgramStatus | null | undefined,
): HTMLElement {
  const dotStatus = dotStatusOf(status);
  return h(
    "span",
    { className: "tab-row-stack", "aria-hidden": "true" },
    ...tools.map((tool, i) =>
      h(
        "span",
        { className: "tab-stack-item" },
        toolIcon(tool),
        i === 0 &&
          dotStatus &&
          h("span", {
            className: `tool-status dot dot-${dotStatus.status}`,
            "aria-hidden": "true",
          }),
      ),
    ),
  );
}

function renderTabSheet(session: SessionEntry) {
  const windows = session.view?.windows ?? [];
  const listHost = $("#tab-pill-buttons");
  const maxStack = Math.min(
    3,
    Math.max(1, ...windows.map((w) => Math.max(1, orderedBlocks(w).length))),
  );
  listHost.dataset.maxStack = String(maxStack);
  const key = `${session.session_id}:${windows.map((w) => w.window_id).join(",")}`;
  if (key !== renderedTabKey) {
    renderedTabKey = key;
    listHost.replaceChildren(
      ...windows.map((win, i) => {
        const label = windowName(win, i);
        const tool = windowTool(win);
        const dotStatus = windowDotStatus(win);
        const working = windowIsWorking(win);
        const stackTools = windowStackTools(win);
        const paneCount = orderedBlocks(win).length;
        const news = windowHeadline(win);
        return h(
          "button",
          {
            type: "button",
            role: "option",
            className: "tab-sheet-item",
            title: `${label} · ${TOOL_META[tool].label}`,
            "aria-label": label,
            "data-badge-key": badgeKey(stackTools.join(","), dotStatus),
            onpointerdown: (e: Event) => e.preventDefault(),
            onclick: () => {
              select(session.session_id, win.window_id, undefined, {
                focusOnMac: true,
              });
              closeDockPopovers();
            },
          },
          tabRowBadge(stackTools, dotStatus),
          h(
            "span",
            { className: "tab-sheet-meta" },
            h(
              "span",
              { className: "tab-sheet-title-row" },
              h("span", { className: "tab-sheet-title" }, label),
              paneCount > 1 &&
                h("span", { className: "tab-sheet-panes" }, String(paneCount)),
            ),
            news &&
              h(
                "span",
                { className: `tab-sheet-sub status-${news.status}` },
                news.text,
              ),
          ),
          working && workingDots(),
          checkSvg(),
        );
      }),
    );
  } else {
    for (const [i, win] of windows.entries()) {
      const btn = listHost.children[i] as HTMLButtonElement | undefined;
      if (!btn) continue;
      const label = windowName(win, i);
      const tool = windowTool(win);
      const dotStatus = windowDotStatus(win);
      const working = windowIsWorking(win);
      const stackTools = windowStackTools(win);
      const bKey = badgeKey(stackTools.join(","), dotStatus);
      const title = `${label} · ${TOOL_META[tool].label}`;
      if (btn.title !== title) btn.title = title;
      if (btn.ariaLabel !== label) btn.ariaLabel = label;
      if (btn.dataset.badgeKey !== bKey) {
        btn.dataset.badgeKey = bKey;
        btn.firstElementChild?.replaceWith(tabRowBadge(stackTools, dotStatus));
      }
      const meta = btn.querySelector<HTMLElement>(".tab-sheet-meta");
      if (meta) {
        const titleRow = meta.firstElementChild;
        if (titleRow) {
          const titleEl = titleRow.firstElementChild;
          if (titleEl && titleEl.textContent !== label)
            titleEl.textContent = label;
          const paneCount = orderedBlocks(win).length;
          const existingCount = titleRow.querySelector(".tab-sheet-panes");
          if (paneCount > 1) {
            if (existingCount) {
              if (existingCount.textContent !== String(paneCount))
                existingCount.textContent = String(paneCount);
            } else {
              titleRow.append(
                h("span", { className: "tab-sheet-panes" }, String(paneCount)),
              );
            }
          } else {
            existingCount?.remove();
          }
        }
        const news = windowHeadline(win);
        const existingSub = meta.querySelector(".tab-sheet-sub");
        if (news) {
          const nextCls = `tab-sheet-sub status-${news.status}`;
          if (existingSub) {
            if (existingSub.className !== nextCls)
              existingSub.className = nextCls;
            if (existingSub.textContent !== news.text)
              existingSub.textContent = news.text;
          } else {
            meta.append(h("span", { className: nextCls }, news.text));
          }
        } else {
          existingSub?.remove();
        }
      }
      const checkEl = btn.querySelector(".tab-sheet-check");
      const existingWorking = btn.querySelector(".working-dots");
      if (working) {
        if (!existingWorking) {
          if (checkEl) checkEl.before(workingDots());
          else btn.append(workingDots());
        }
      } else {
        existingWorking?.remove();
      }
    }
  }
  const activeIndex = Math.max(
    0,
    windows.findIndex((w) => w.window_id === app.current?.windowId),
  );
  for (const [i, btn] of [...listHost.children].entries()) {
    const isCurrent = i === activeIndex;
    btn.classList.toggle("current", isCurrent);
    btn.setAttribute("aria-selected", String(isCurrent));
    if (isCurrent) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  }
  if ($("#tab-popover").matches(":popover-open")) {
    scrollActiveTabIntoView(listHost, activeIndex);
  }
}

function renderBottomDock(
  session: SessionEntry | undefined,
  window: WindowView | undefined,
) {
  const dock = $("#bottom-dock");
  const tabTrigger = $<HTMLButtonElement>("#tab-trigger");
  tabTrigger.disabled = !session?.view;
  dock.hidden = !session?.view;
  if (!session?.view || dock.hidden) {
    renderedPaneKey = "";
    return;
  }
  const windows = session.view.windows;
  const activeTabIndex = Math.max(
    0,
    windows.findIndex((w) => w.window_id === app.current?.windowId),
  );
  const stackEl = $("#tab-trigger-stack");
  const stackTools = pickTabStackTools(
    windows.map((w) => {
      const preferredId =
        w.window_id === app.current?.windowId
          ? app.current.blockId
          : lastBlockForWindow(w.window_id);
      const hasPreferred = Boolean(
        preferredId && orderedBlocks(w).some((b) => b.block_id === preferredId),
      );
      return {
        windowId: w.window_id,
        tool: hasPreferred ? blockTool(preferredId!) : windowTool(w),
      };
    }),
    app.current?.windowId,
    3,
  );
  const stackKey = stackTools.join(",");
  if (stackEl.dataset.stackKey !== stackKey) {
    stackEl.dataset.stackKey = stackKey;
    stackEl.replaceChildren(
      ...stackTools.map((tool) =>
        h("span", { className: "tab-stack-item" }, toolIcon(tool)),
      ),
    );
  }
  const tabLabel =
    windows.length > 1
      ? t(
          `タブを切り替え (${activeTabIndex + 1}/${windows.length})`,
          `Switch tabs (${activeTabIndex + 1}/${windows.length})`,
        )
      : t("タブを切り替え", "Switch tabs");
  if (tabTrigger.ariaLabel !== tabLabel) tabTrigger.ariaLabel = tabLabel;
  if (tabTrigger.title !== tabLabel) tabTrigger.title = tabLabel;
  const otherStatus = worstDotStatus(
    windows
      .filter((w) => w.window_id !== app.current?.windowId)
      .flatMap((w) => orderedBlocks(w).map((b) => statusOf(b.block_id))),
  );
  const triggerDot = $("#tab-trigger-dot");
  triggerDot.hidden = !otherStatus;
  if (otherStatus)
    triggerDot.className = `tab-trigger-dot dot dot-${otherStatus.status}`;

  renderPreviewButton();
  $("#dock-new-block").hidden = !hasExtendedBlocks(store.catalog);
  $("#dock-block-actions").hidden = !hasBlockActionsForCurrent();

  const paneControls = $("#pane-controls");
  const blocks = window ? orderedBlocks(window) : [];
  const hasMultiplePanes = Boolean(window && blocks.length >= 2);
  paneControls.hidden = !hasMultiplePanes;
  if (!window || !hasMultiplePanes) {
    renderedPaneKey = "";
    swipePillCache = null;
    return;
  }
  const buttonsHost = $("#pane-pill-buttons");
  const key = `${session.session_id}:${window.window_id}:${blocks.map((b) => b.block_id).join(",")}`;
  if (key !== renderedPaneKey) {
    renderedPaneKey = key;
    buttonsHost.replaceChildren(
      ...blocks.map((block, i) => {
        const tool = blockTool(block.block_id);
        const status = dotStatusOf(statusOf(block.block_id));
        const hostLabel = blockHostLabel(block.block_id);
        const label = `${i + 1}: ${blockName(block.block_id, block.label)}`;
        const title = `${label} · ${TOOL_META[tool].label}${hostLabel ? ` · @${hostLabel}` : ""}`;
        return h(
          "button",
          {
            type: "button",
            className: "dock-pane-btn",
            "aria-label": label,
            title,
            "data-block-id": block.block_id,
            "data-badge-key": badgeKey(tool, status),
            onpointerdown: (e: Event) => e.preventDefault(),
            onclick: () =>
              select(session.session_id, window.window_id, block.block_id, {
                focusOnMac: true,
              }),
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
      const status = dotStatusOf(statusOf(block.block_id));
      const bKey = badgeKey(tool, status);
      const label = `${i + 1}: ${blockName(block.block_id, block.label)}`;
      const hostLabel = blockHostLabel(block.block_id);
      const title = `${label} · ${TOOL_META[tool].label}${hostLabel ? ` · @${hostLabel}` : ""}`;
      if (btn.ariaLabel !== label) btn.ariaLabel = label;
      if (btn.title !== title) btn.title = title;
      if (btn.dataset.badgeKey !== bKey) {
        btn.dataset.badgeKey = bKey;
        btn.firstElementChild?.replaceWith(toolBadge(tool, status));
      }
    }
  }
  const activeIndex = Math.max(
    0,
    blocks.findIndex((b) => b.block_id === app.current?.blockId),
  );
  for (const [i, btn] of [...buttonsHost.children].entries()) {
    const isCurrent = i === activeIndex;
    btn.classList.toggle("current", isCurrent);
    if (isCurrent) btn.setAttribute("aria-current", "true");
    else btn.removeAttribute("aria-current");
  }
  syncPillIndicator(buttonsHost, $("#pane-pill-indicator"), activeIndex);
}

let lastSyncedPreviewPortsKey = "";

function renderPreviewButton() {
  const btn = $<HTMLButtonElement>("#dock-preview");
  const { visible } = getSessionPorts();
  btn.hidden = visible.length === 0;
  if (visible.length === 0) {
    lastSyncedPreviewPortsKey = "";
    return;
  }
  const portsKey = visible.map((item) => item.port).join(",");
  if (portsKey !== lastSyncedPreviewPortsKey) {
    lastSyncedPreviewPortsKey = portsKey;
    void syncPreviewConfig();
  }
  const first = visible[0]!;
  const primary = formatPortPrimaryLabel(first);
  const extra = visible.length > 1 ? ` +${visible.length - 1}` : "";
  $("#dock-preview-label").textContent = `${primary}${extra}`;
  const title =
    visible.length === 1
      ? t(
          `開発サーバーを開く (${primary}${first.processName ? ` · ${first.processName}` : ""})`,
          `Open dev server (${primary}${first.processName ? ` · ${first.processName}` : ""})`,
        )
      : t(
          `開発サーバーを開く (${visible.length}件)`,
          `Open dev server (${visible.length})`,
        );
  btn.title = title;
  btn.ariaLabel = title;
}

function renderAttentionIndicator() {
  const summary = summarizeOtherAttention(
    store.sessions,
    statusOf,
    app.current,
  );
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
  const label = t(
    `入力待ちのペインへ移動（${summary.total}件）`,
    `Jump to waiting pane (${summary.total})`,
  );
  jumpBtn.ariaLabel = label;
  jumpBtn.title = label;
}

export function renderTopbar() {
  const session = app.current
    ? store.session(app.current.sessionId)
    : undefined;
  const windows = session?.view?.windows ?? [];
  const windowIndex = windows.findIndex(
    (w) => w.window_id === app.current?.windowId,
  );
  const window = windows[windowIndex];
  renderTitle(session, window, windowIndex);
  if (!session?.view) {
    renderedTabKey = "";
    closeDockPopovers();
  } else {
    renderTabSheet(session);
  }
  renderBottomDock(session, window);
  syncPaneMinimapIfVisible(window, app.current?.blockId);
  renderAttentionIndicator();
}

const CONNECTION_TITLE = {
  open: t("接続中", "Connected"),
  connecting: t("接続しています", "Connecting"),
  closed: t("切断", "Disconnected"),
};
const CONNECTION_BANNER = {
  open: "",
  connecting: t("接続しています…", "Connecting…"),
  closed: t("切断されました。再接続します…", "Disconnected. Reconnecting…"),
};

function terminalBanner() {
  if (rex.state !== "open") return CONNECTION_BANNER[rex.state];
  const status = app.terminalStatus;
  if (status === "ready") return "";
  if (status === "connecting") return t("接続しています…", "Connecting…");
  if (status === "closed")
    return t("このペインは閉じられました", "This pane was closed");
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
  setUpAttachSheet();
  setUpSnippetsSheet();

  const tabTrigger = $<HTMLButtonElement>("#tab-trigger");
  const tabPopover = $("#tab-popover");
  const actionTrigger = $<HTMLButtonElement>("#dock-action-trigger");
  const actionDial = $("#action-dial");
  const attachTrigger = $<HTMLButtonElement>("#dock-attach");
  const attachPopover = $("#attach-popover");
  const snippetsTrigger = $<HTMLButtonElement>("#dock-snippets");
  const snippetsPopover = $("#snippets-popover");
  const newBlockTrigger = $<HTMLButtonElement>("#dock-new-block");
  const blockPickerPopover = $("#block-picker-popover");
  const blockActionsTrigger = $<HTMLButtonElement>("#dock-block-actions");
  const blockActionsPopover = $("#block-actions-popover");

  tabTrigger.addEventListener("pointerdown", (e) => e.preventDefault());
  actionTrigger.addEventListener("pointerdown", (e) => e.preventDefault());
  closeSheetsOnSecondPress(actionTrigger, [attachPopover, snippetsPopover]);
  $("#tab-add-btn").addEventListener("pointerdown", (e) => e.preventDefault());
  $("#pane-add-btn").addEventListener("pointerdown", (e) => e.preventDefault());

  const positionOpenSheets = () => {
    if (tabPopover.matches(":popover-open"))
      positionDockPopover(tabPopover, tabTrigger, "left", 292);
    if (actionDial.matches(":popover-open"))
      positionDockPopover(actionDial, actionTrigger, "right", 260);
    if (attachPopover.matches(":popover-open"))
      positionDockPopover(attachPopover, actionTrigger, "right", 296);
    if (snippetsPopover.matches(":popover-open"))
      positionDockPopover(snippetsPopover, actionTrigger, "right", 296);
    if (blockPickerPopover.matches(":popover-open"))
      positionDockPopover(blockPickerPopover, actionTrigger, "right", 316);
    if (blockActionsPopover.matches(":popover-open"))
      positionDockPopover(blockActionsPopover, actionTrigger, "right", 316);
  };

  tabPopover.addEventListener("beforetoggle", (e) => {
    if ((e as ToggleEvent).newState === "open")
      positionDockPopover(tabPopover, tabTrigger, "left", 292);
  });
  tabPopover.addEventListener("toggle", (e) => {
    const isOpen = (e as ToggleEvent).newState === "open";
    tabTrigger.setAttribute("aria-expanded", String(isOpen));
    if (!isOpen) return;
    const session = app.current
      ? store.session(app.current.sessionId)
      : undefined;
    const windows = session?.view?.windows ?? [];
    const activeIndex = Math.max(
      0,
      windows.findIndex((w) => w.window_id === app.current?.windowId),
    );
    scrollActiveTabIntoView($("#tab-pill-buttons"), activeIndex);
  });

  actionDial.addEventListener("beforetoggle", (e) => {
    if ((e as ToggleEvent).newState === "open")
      positionDockPopover(actionDial, actionTrigger, "right", 260);
  });
  actionDial.addEventListener("toggle", (e) => {
    const isOpen = (e as ToggleEvent).newState === "open";
    actionTrigger.setAttribute("aria-expanded", String(isOpen));
  });

  attachPopover.addEventListener("beforetoggle", (e) => {
    if ((e as ToggleEvent).newState === "open") {
      renderAttachSheet();
      positionDockPopover(attachPopover, actionTrigger, "right", 296);
    }
  });

  snippetsPopover.addEventListener("beforetoggle", (e) => {
    if ((e as ToggleEvent).newState === "open") {
      renderSnippetsSheet(true);
      positionDockPopover(snippetsPopover, actionTrigger, "right", 296);
    }
  });
  snippetsPopover.addEventListener("toggle", (e) => {
    if ((e as ToggleEvent).newState !== "open") renderSnippetsSheet(true);
  });

  blockPickerPopover.addEventListener("beforetoggle", (e) => {
    if ((e as ToggleEvent).newState === "open") {
      positionDockPopover(blockPickerPopover, actionTrigger, "right", 316);
    }
  });
  blockActionsPopover.addEventListener("beforetoggle", (e) => {
    if ((e as ToggleEvent).newState === "open") {
      void renderBlockActions();
      positionDockPopover(blockActionsPopover, actionTrigger, "right", 316);
    }
  });

  onViewportChange(positionOpenSheets);
  $("#tab-add-btn").addEventListener("click", () => {
    const session = app.current
      ? store.session(app.current.sessionId)
      : undefined;
    if (session) void newWindow(session);
    closeDockPopovers();
  });
  const paneAddBtn = $("#pane-add-btn");
  let paneAddLongPress: ReturnType<typeof setTimeout> | undefined;
  let paneAddLongPressed = false;
  paneAddBtn.addEventListener("pointerdown", () => {
    paneAddLongPressed = false;
    clearTimeout(paneAddLongPress);
    if (!hasExtendedBlocks(store.catalog)) return;
    paneAddLongPress = setTimeout(() => {
      paneAddLongPressed = true;
      tryVibrate(10);
      openBlockPicker(actionTrigger);
    }, 450);
  });
  for (const ev of ["pointerup", "pointercancel", "pointerleave"] as const) {
    paneAddBtn.addEventListener(ev, () => clearTimeout(paneAddLongPress));
  }
  paneAddBtn.addEventListener("click", () => {
    if (paneAddLongPressed) {
      paneAddLongPressed = false;
      return;
    }
    void splitPane("horizontal");
  });
  const dockPreview = $("#dock-preview");
  setPreviewConfigListener(() => renderPreviewButton());
  dockPreview.addEventListener("pointerdown", (e) => e.preventDefault());
  attachTrigger.addEventListener("pointerdown", (e) => e.preventDefault());
  snippetsTrigger.addEventListener("pointerdown", (e) => e.preventDefault());
  newBlockTrigger.addEventListener("pointerdown", (e) => e.preventDefault());
  blockActionsTrigger.addEventListener("pointerdown", (e) =>
    e.preventDefault(),
  );
  dockPreview.addEventListener("click", () => {
    if (actionDial.matches(":popover-open")) actionDial.hidePopover();
    openPreviewMenu(actionTrigger);
  });
  attachTrigger.addEventListener("click", () => {
    if (actionDial.matches(":popover-open")) actionDial.hidePopover();
    attachPopover.showPopover({ source: actionTrigger });
  });
  snippetsTrigger.addEventListener("click", () => {
    if (actionDial.matches(":popover-open")) actionDial.hidePopover();
    snippetsPopover.showPopover({ source: actionTrigger });
  });
  newBlockTrigger.addEventListener("click", () => {
    if (actionDial.matches(":popover-open")) actionDial.hidePopover();
    openBlockPicker(actionTrigger);
  });
  blockActionsTrigger.addEventListener("click", () => {
    if (actionDial.matches(":popover-open")) actionDial.hidePopover();
    blockActionsPopover.showPopover({ source: actionTrigger });
  });
  $("#attention-jump").addEventListener("click", () => {
    if (nextAttentionTarget) {
      select(
        nextAttentionTarget.sessionId,
        nextAttentionTarget.windowId,
        nextAttentionTarget.blockId,
        {
          focusOnMac: true,
        },
      );
    }
  });

  const pillWrap = $("#pane-pill-wrap");
  let scrubPointerId: number | null = null;
  let scrubStartX = 0;
  let scrubbing = false;
  let suppressNextPillClick = false;
  let scrubTargets:
    { blockId: string; left: number; right: number; mid: number }[] | null =
    null;
  const selectPaneAtClientX = (clientX: number) => {
    const session = app.current
      ? store.session(app.current.sessionId)
      : undefined;
    const window = session?.view?.windows.find(
      (w) => w.window_id === app.current?.windowId,
    );
    if (!session || !window) return;
    if (!scrubTargets) {
      scrubTargets = (
        [...$("#pane-pill-buttons").children] as HTMLElement[]
      ).flatMap((btn) => {
        const blockId = btn.dataset.blockId;
        if (!blockId) return [];
        const rect = btn.getBoundingClientRect();
        return [
          {
            blockId,
            left: rect.left,
            right: rect.right,
            mid: (rect.left + rect.right) / 2,
          },
        ];
      });
    }
    if (!scrubTargets.length) return;
    let best = scrubTargets[0]!;
    let bestDist = Infinity;
    for (const target of scrubTargets) {
      if (clientX >= target.left && clientX <= target.right) {
        best = target;
        break;
      }
      const dist = Math.abs(clientX - target.mid);
      if (dist < bestDist) {
        bestDist = dist;
        best = target;
      }
    }
    if (best.blockId !== app.current?.blockId) {
      tryVibrate(6);
      select(session.session_id, window.window_id, best.blockId, {
        focusOnMac: true,
      });
    }
  };
  pillWrap.addEventListener("pointerdown", (e) => {
    suppressNextPillClick = false;
    scrubTargets = null;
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
      tryCapturePointer(pillWrap, e.pointerId);
    }
    selectPaneAtClientX(e.clientX);
  });
  const endScrub = (e: PointerEvent) => {
    if (e.pointerId !== scrubPointerId) return;
    if (scrubbing) suppressNextPillClick = true;
    scrubPointerId = null;
    scrubbing = false;
    scrubTargets = null;
    tryReleasePointer(pillWrap, e.pointerId);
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
    const currentBlock = app.current
      ? store.findBlock(app.current.blockId)?.block
      : undefined;
    const canClear =
      !currentBlock || blockHasMethod(currentBlock, "clear", store.catalog);
    const extended = hasExtendedBlocks(store.catalog);
    toggleMenu(anchor, [
      {
        label: t("右に分割", "Split right"),
        run: () => splitPane("horizontal"),
      },
      { label: t("下に分割", "Split down"), run: () => splitPane("vertical") },
      extended && {
        label: t("ブロックを開く…", "Open block…"),
        run: () => openBlockPicker(anchor),
      },
      hasBlockActionsForCurrent() && {
        label: t("ブロック操作…", "Block actions…"),
        run: () => {
          void renderBlockActions();
          blockActionsPopover.showPopover({ source: actionTrigger });
        },
      },
      {
        label: t("開発サーバーを開く…", "Open dev server…"),
        run: () => openAllPortsMenu(anchor),
      },
      canClear && {
        label: t("画面をクリア", "Clear screen"),
        run: clearScreen,
      },
      { label: t("再読み込み", "Reload"), run: reloadApp },
      null,
      {
        label: t("ペインを閉じる", "Close pane"),
        run: closePane,
        danger: true,
      },
    ]);
  });
}
