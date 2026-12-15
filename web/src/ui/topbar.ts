import { clearScreen, closePane, newWindow, reloadApp, splitPane } from "../actions";
import { app, rex, store } from "../app";
import { $, cx, h } from "../dom";
import { t } from "../i18n";
import { select } from "../navigation";
import { orderedBlocks, type SessionEntry, type WindowView } from "../store";
import { menu } from "./overlay";
import { blockName, statusDot, statusOf, windowName, windowStatus } from "./status";
import { copyScreen, openTextView } from "./textview";

function renderTitle(session: SessionEntry | undefined, window: WindowView | undefined, windowIndex: number) {
  $("#title").replaceChildren(
    h("span", { className: "title-session" }, session?.label ?? "Rex"),
    ...(window ? [h("span", { className: "title-sep" }, " / "), h("span", { className: "title-window" }, windowName(window, windowIndex))] : []),
  );
}

function renderTabs(session: SessionEntry | undefined) {
  const tabs = $("#tabs");
  tabs.hidden = !session?.view;
  if (!session?.view) return;
  tabs.replaceChildren(
    ...session.view.windows.map((window, i) =>
      h(
        "button",
        {
          className: cx("tab", window.window_id === app.current?.windowId && "current"),
          onclick: () => select(session.session_id, window.window_id, undefined, { focusOnMac: true }),
        },
        statusDot(windowStatus(window)),
        windowName(window, i),
      ),
    ),
    h("button", { className: "tab tab-add", "aria-label": t("新しいタブ", "New tab"), onclick: () => newWindow(session) }, "＋"),
  );
}

function renderPanes(session: SessionEntry | undefined, window: WindowView | undefined) {
  const panes = $("#panes");
  const blocks = window ? orderedBlocks(window) : [];
  panes.hidden = blocks.length < 2;
  if (!session || !window || panes.hidden) return;
  panes.replaceChildren(
    ...blocks.map((block, i) =>
      h(
        "button",
        {
          className: cx("pane", block.block_id === app.current?.blockId && "current"),
          onclick: () => select(session.session_id, window.window_id, block.block_id, { focusOnMac: true }),
        },
        statusDot(statusOf(block.block_id)),
        `${i + 1}: ${blockName(block.block_id, block.label)}`,
      ),
    ),
  );
}

export function renderTopbar() {
  const session = app.current ? store.session(app.current.sessionId) : undefined;
  const windows = session?.view?.windows ?? [];
  const windowIndex = windows.findIndex((w) => w.window_id === app.current?.windowId);
  const window = windows[windowIndex];
  renderTitle(session, window, windowIndex);
  renderTabs(session);
  renderPanes(session, window);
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
  banner.textContent = terminalBanner();
  banner.hidden = !banner.textContent;
}

export function setUpPaneMenu() {
  $("#pane-menu").addEventListener("click", (e) =>
    menu(e.currentTarget as HTMLElement, [
      { label: t("右に分割", "Split right"), run: () => splitPane("horizontal") },
      { label: t("下に分割", "Split down"), run: () => splitPane("vertical") },
      { label: t("テキストを選択…", "Select text…"), run: openTextView },
      { label: t("画面のテキストをコピー", "Copy screen text"), run: copyScreen },
      { label: t("画面をクリア", "Clear screen"), run: clearScreen },
      { label: t("再読み込み", "Reload"), run: reloadApp },
      null,
      { label: t("ペインを閉じる", "Close pane"), run: closePane, danger: true },
    ]),
  );
}
