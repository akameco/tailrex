import { store } from "../app";
import { headline } from "../core/headline";
import {
  blockDisplayTitle,
  hostLabelForBlock,
  isStandardTerminalBlock,
} from "../core/rex-capabilities";
import { applySeenMark, marksOf, seenMapOf } from "../core/seen-done";
import { blockName as nameOf, windowName as windowNameOf } from "../core/names";
import { worstDotStatus } from "../core/status-dot";
import {
  detectTool,
  processFallbackLabel,
  type ToolId,
} from "../core/tool-icon";
import { cx, h } from "../dom";
import { t } from "../i18n";
import { select } from "../navigation";
import { readJson, storageKey, writeJson } from "../settings";
import {
  orderedBlocks,
  worstStatus,
  type ProgramStatus,
  type SessionEntry,
  type WindowView,
} from "../store";

const titleOf = (blockId: string) => store.titles.get(blockId);

export function blockName(blockId: string, fallback?: string) {
  const block = store.findBlock(blockId)?.block;
  const catalogTitle =
    block && !isStandardTerminalBlock(block)
      ? blockDisplayTitle(block, store.catalog)
      : undefined;
  return nameOf(titleOf, blockId, fallback ?? catalogTitle);
}

export function blockHostLabel(blockId: string): string | null {
  const block = store.findBlock(blockId)?.block;
  return hostLabelForBlock(block, store.hosts, store.serverHostId);
}

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null;
let seenDone = seenMapOf(readJson("seenDone", isObject));

export const isSeenDone = (blockId: string, status: ProgramStatus) =>
  status.status === "done" &&
  seenDone.get(blockId) === (status.updatedAt ?? "");

export function statusOf(blockId: string) {
  const status = store.status.get(blockId);
  return status && !isSeenDone(blockId, status) ? status : undefined;
}

function saveSeenDone() {
  const merged = seenMapOf(readJson("seenDone", isObject));
  for (const mark of marksOf(seenDone)) applySeenMark(merged, mark);
  seenDone = merged;
  writeJson("seenDone", Object.fromEntries(seenDone));
}

export function markDoneSeen(blockId: string): boolean {
  const status = store.status.get(blockId);
  if (!status || status.status !== "done" || isSeenDone(blockId, status))
    return false;
  if (!applySeenMark(seenDone, { blockId, updatedAt: status.updatedAt ?? "" }))
    return false;
  saveSeenDone();
  return true;
}

export function syncSeenAcrossTabs(onChange: () => void) {
  window.addEventListener("storage", (event) => {
    if (event.key !== storageKey("seenDone")) return;
    const stored = seenMapOf(readJson("seenDone", isObject));
    const changed =
      marksOf(stored).filter((mark) => applySeenMark(seenDone, mark)).length >
      0;
    if (changed) onChange();
  });
}

export const windowStatus = (window: WindowView) =>
  worstStatus(orderedBlocks(window).map((b) => statusOf(b.block_id)));

export const windowDotStatus = (window: WindowView) =>
  worstDotStatus(orderedBlocks(window).map((b) => statusOf(b.block_id)));

export const windowIsWorking = (window: WindowView) =>
  orderedBlocks(window).some((b) => statusOf(b.block_id)?.status === "working");

const TOOL_STATUS_RANK: Partial<Record<string, number>> = {
  blocked: 4,
  error: 3,
  working: 2,
  done: 1,
};

export const blockTool = (blockId: string): ToolId => {
  const block = store.findBlock(blockId)?.block;
  return detectTool({
    app: store.apps.get(blockId),
    process: store.processes.get(blockId),
    title: store.titles.get(blockId),
    hasActiveStatus: store.status.has(blockId),
    creatorName: block?.creator_name,
    flavor: block?.flavor,
  });
};

export function windowTool(window: WindowView): ToolId {
  const blocks = orderedBlocks(window);
  if (blocks.length === 0) return "shell";
  let best =
    blocks.find((b) => b.block_id === window.focused_block_id) ?? blocks[0]!;
  let bestRank = TOOL_STATUS_RANK[statusOf(best.block_id)?.status ?? ""] ?? 0;
  for (const block of blocks) {
    const rank = TOOL_STATUS_RANK[statusOf(block.block_id)?.status ?? ""] ?? 0;
    if (rank > bestRank) {
      best = block;
      bestRank = rank;
    }
  }
  return blockTool(best.block_id);
}

export function sessionTool(session: SessionEntry): ToolId {
  const windows = session.view?.windows ?? [];
  if (windows.length === 0) return "shell";
  let best =
    windows.find((w) => w.window_id === session.view?.active_window_id) ??
    windows[0]!;
  let bestRank = TOOL_STATUS_RANK[windowStatus(best)?.status ?? ""] ?? 0;
  for (const window of windows) {
    const rank = TOOL_STATUS_RANK[windowStatus(window)?.status ?? ""] ?? 0;
    if (rank > bestRank) {
      best = window;
      bestRank = rank;
    }
  }
  return windowTool(best);
}

export function windowName(window: WindowView, index: number) {
  const blocks = orderedBlocks(window);
  const shown =
    blocks.find((b) => b.block_id === window.focused_block_id) ?? blocks[0];
  const nonTerminalFallback =
    shown && !isStandardTerminalBlock(shown)
      ? blockDisplayTitle(shown, store.catalog)
      : undefined;
  const smartFallback = shown
    ? (nonTerminalFallback ??
      processFallbackLabel(
        store.processes.get(shown.block_id),
        blockTool(shown.block_id),
      ))
    : undefined;
  return windowNameOf(
    window,
    smartFallback ?? t(`タブ ${index + 1}`, `Tab ${index + 1}`),
    titleOf,
  );
}

export function workingDots() {
  return h(
    "span",
    { className: "working-dots", "aria-hidden": "true" },
    h("span"),
    h("span"),
    h("span"),
  );
}

const BLOCKED_ON: Record<string, string> = {
  permission: t("許可待ち", "Needs permission"),
  question: t("質問", "Question"),
  auth: t("認証待ち", "Needs sign-in"),
};

function headlineText(status: ProgramStatus) {
  const head =
    status.status === "blocked"
      ? (BLOCKED_ON[status.kind ?? ""] ?? t("入力待ち", "Waiting"))
      : status.status === "error"
        ? t("エラー", "Error")
        : t("完了", "Done");
  return status.msg ? `${head}: ${status.msg}` : head;
}

export function windowHeadline(
  window: WindowView,
): { text: string; status: string; blockId: string } | null {
  const panes = orderedBlocks(window).map((block) => ({
    pane: { window, block },
    status: statusOf(block.block_id),
  }));
  const news = headline(panes);
  if (!news) return null;
  return {
    text: headlineText(news.status),
    status: news.status.status,
    blockId: news.pane.block.block_id,
  };
}

export function statusLine(session: SessionEntry, windows: WindowView[]) {
  const panes = windows.flatMap((window) =>
    orderedBlocks(window).map((block) => ({
      pane: { window, block },
      status: statusOf(block.block_id),
    })),
  );
  const news = headline(panes);
  if (!news) return null;
  const text = headlineText(news.status);
  const { window, block } = news.pane;
  return h(
    "button",
    {
      className: cx("status-line", `status-${news.status.status}`),
      title: text,
      onclick: () =>
        select(session.session_id, window.window_id, block.block_id, {
          focusOnMac: true,
        }),
    },
    text,
  );
}
