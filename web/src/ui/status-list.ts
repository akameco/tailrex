import { app, rex, store } from "../app";
import { isReporterRunning, type ProgramStatus } from "../core/model";
import { filterListedPanes } from "../core/sidebar-filter";
import {
  groupByStatus,
  timeAgo,
  type ListedPane,
  type ListedStatus,
} from "../core/status-list";
import { $, cx, h } from "../dom";
import { t } from "../i18n";
import { select } from "../navigation";
import { orderedBlocks } from "../store";
import { blockTool, isSeenDone, windowName, workingDots } from "./status";
import { toolBadge } from "./tool-icons";

const GROUP_TITLE: Record<ListedStatus, string> = {
  blocked: t("入力待ち", "Waiting"),
  working: t("作業中", "Working"),
  error: t("エラー", "Error"),
  done: t("完了", "Done"),
};

function runningIdleStatus(blockId: string): ProgramStatus | undefined {
  const idle = store.idle.get(blockId);
  return idle && isReporterRunning(idle, store.processes.get(blockId))
    ? idle
    : undefined;
}

function listedPanes(): ListedPane[] {
  return store.sessions.flatMap((session) =>
    (session.view?.windows ?? []).flatMap((window, windowIndex) =>
      orderedBlocks(window).flatMap((block) => {
        const status =
          store.status.get(block.block_id) ?? runningIdleStatus(block.block_id);
        if (!status) return [];
        return [
          {
            sessionId: session.session_id,
            sessionLabel: session.label,
            windowId: window.window_id,
            blockId: block.block_id,
            title:
              store.titles.get(block.block_id) ||
              windowName(window, windowIndex),
            status,
            seen:
              status.status === "idle" || isSeenDone(block.block_id, status),
          },
        ];
      }),
    ),
  );
}

function paneRow(pane: ListedPane, now: number) {
  const detail = pane.status.msg
    ? `${pane.sessionLabel} · ${pane.status.msg}`
    : pane.sessionLabel;
  return h(
    "button",
    {
      className: cx(
        "listed-pane",
        pane.blockId === app.current?.blockId && "current",
        pane.seen && "seen",
      ),
      title: [pane.title, pane.status.app, pane.status.msg]
        .filter(Boolean)
        .join(" · "),
      onclick: () =>
        select(pane.sessionId, pane.windowId, pane.blockId, {
          focusOnMac: true,
        }),
    },
    toolBadge(blockTool(pane.blockId), pane.seen ? null : pane.status),
    h("span", { className: "listed-title" }, pane.title),
    pane.status.status === "working" && workingDots(),
    h(
      "span",
      { className: "listed-time" },
      timeAgo(pane.status.updatedAt, now, t("今", "now")),
    ),
    h("span", { className: "listed-detail" }, detail),
  );
}

export function renderStatusList(query = "") {
  const now = Date.now();
  const filtered = filterListedPanes(listedPanes(), query);
  const groups = groupByStatus(filtered).map(({ status, panes }) =>
    h(
      "section",
      { className: cx("status-group", `status-group-${status}`) },
      h("h3", {}, GROUP_TITLE[status]),
      h(
        "div",
        { className: "status-card" },
        ...panes.map((pane) => paneRow(pane, now)),
      ),
    ),
  );
  const emptyText = query.trim()
    ? t("一致するペインがありません", "No matching panes")
    : rex.state === "open"
      ? t(
          "状態を知らせているプログラムはありません",
          "No program is reporting its status",
        )
      : t("接続中…", "Connecting…");
  const empty = h("div", { className: "empty-list" }, emptyText);
  $("#session-list").replaceChildren(...(groups.length ? groups : [empty]));
}
