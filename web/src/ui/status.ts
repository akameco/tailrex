import { store } from "../app";
import { headline } from "../core/headline";
import { blockName as nameOf, windowName as windowNameOf } from "../core/names";
import { cx, h } from "../dom";
import { t } from "../i18n";
import { select } from "../navigation";
import { orderedBlocks, worstStatus, type ProgramStatus, type SessionEntry, type WindowView } from "../store";

const titleOf = (blockId: string) => store.titles.get(blockId);

export const blockName = (blockId: string, fallback?: string) => nameOf(titleOf, blockId, fallback);

export const windowName = (window: WindowView, index: number) => windowNameOf(window, t(`タブ ${index + 1}`, `Tab ${index + 1}`), titleOf);

export const statusOf = (blockId: string) => store.status.get(blockId);

export const windowStatus = (window: WindowView) => worstStatus(orderedBlocks(window).map((b) => statusOf(b.block_id)));

export function statusDot(status: ProgramStatus | null | undefined) {
  if (!status) return h("span", { className: "dot" });
  return h("span", { className: `dot dot-${status.status}`, title: [status.app, status.status, status.msg].filter(Boolean).join(" · ") });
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

export function statusLine(session: SessionEntry, windows: WindowView[]) {
  const panes = windows.flatMap((window) => orderedBlocks(window).map((block) => ({ pane: { window, block }, status: statusOf(block.block_id) })));
  const news = headline(panes);
  if (!news) return null;
  const text = headlineText(news.status);
  const { window, block } = news.pane;
  return h(
    "button",
    {
      className: cx("status-line", `status-${news.status.status}`),
      title: text,
      onclick: () => select(session.session_id, window.window_id, block.block_id, { focusOnMac: true }),
    },
    text,
  );
}
