import {
  SHELL_FLAVOR,
  app,
  blockMethod,
  rex,
  store,
  type PaneTarget,
} from "./app";
import type { BlocksCreated, SessionCreated, WindowCreated } from "./rex";
import type { BlockProcess } from "./core/model";
import { lastTabPane, paneWorkingDirectory } from "./core/working-directory";
import { t } from "./i18n";
import { expandSession, paneManager, select } from "./navigation";
import type { SessionEntry, WindowView } from "./store";
import { attempt, dialog } from "./ui/overlay";

const SHELL_LAYOUT = { block: { flavor: SHELL_FLAVOR } };

async function askName(title: string, current: string) {
  const name = (
    await dialog({ title, value: current, ok: t("変更", "Rename") })
  )?.trim();
  return name || null;
}

const confirmClose = (title: string, message: string) =>
  dialog({ title, message, ok: t("閉じる", "Close"), danger: true }).then(
    Boolean,
  );

export async function newSession() {
  await attempt(t("セッションの作成", "Creating the session"), async () => {
    const { session_id } = await rex.call<SessionCreated>("session.create", {
      initial_windows: [{ layout: SHELL_LAYOUT }],
    });
    expandSession(session_id);
    await store.load();
    select(session_id);
  });
}

export async function renameSession(session: SessionEntry) {
  const label = await askName(
    t("セッションの名前を変更", "Rename session"),
    session.label,
  );
  if (label)
    await attempt(t("名前の変更", "Renaming"), () =>
      rex.call("session.set_label", { session_id: session.session_id, label }),
    );
}

export async function closeSession(session: SessionEntry) {
  const confirmed = await confirmClose(
    t(`「${session.label}」を閉じますか？`, `Close “${session.label}”?`),
    t(
      "セッションの中のプログラムはすべて終了します。",
      "Every program in the session will be ended.",
    ),
  );
  if (confirmed)
    await attempt(t("セッションを閉じる", "Closing the session"), () =>
      rex.call("session.destroy", { session_id: session.session_id }),
    );
}

export async function moveSession(session: SessionEntry, step: -1 | 1) {
  const index = store.sessions.findIndex(
    (s) => s.session_id === session.session_id,
  );
  const destination = index + step;
  if (destination < 0 || destination >= store.sessions.length) return;
  const insertBefore =
    store.sessions[step === -1 ? destination : destination + 1];
  await attempt(t("並べ替え", "Reordering"), () =>
    rex.call("session.move", {
      session_id: session.session_id,
      ...(insertBefore && { before_session_id: insertBefore.session_id }),
    }),
  );
}

function shellLayoutIn(cwd: string | undefined) {
  return cwd
    ? { block: { flavor: SHELL_FLAVOR, options: { cwd } } }
    : SHELL_LAYOUT;
}

async function workingDirectoryOf(target: PaneTarget | undefined) {
  if (!target) return undefined;
  const process = (await blockMethod(target, "process").catch(
    () => null,
  )) as BlockProcess | null;
  return paneWorkingDirectory(process);
}

export function newWindow(session: SessionEntry) {
  return openWindow(session, undefined);
}

export async function newWindowInLastTabDirectory(session: SessionEntry) {
  const pane = lastTabPane(session.view);
  const cwd = await workingDirectoryOf(
    pane && { sessionId: session.session_id, ...pane },
  );
  await openWindow(session, cwd);
}

async function openWindow(session: SessionEntry, cwd: string | undefined) {
  await attempt(t("タブの作成", "Creating the tab"), async () => {
    const { window_id } = await rex.call<WindowCreated>("session.new_window", {
      session_id: session.session_id,
      layout: shellLayoutIn(cwd),
    });
    await store.refreshSession(session.session_id);
    expandSession(session.session_id);
    select(session.session_id, window_id, undefined, { focusOnMac: true });
  });
}

export async function renameWindow(session: SessionEntry, window: WindowView) {
  const label = await askName(
    t("タブの名前を変更", "Rename tab"),
    window.label ?? "",
  );
  if (label)
    await attempt(t("名前の変更", "Renaming"), () =>
      rex.call("session.set_window_label", {
        session_id: session.session_id,
        window_id: window.window_id,
        label,
      }),
    );
}

export async function closeWindow(session: SessionEntry, window: WindowView) {
  const confirmed = await confirmClose(
    t(
      `タブ「${window.label ?? ""}」を閉じますか？`,
      `Close tab “${window.label ?? ""}”?`,
    ),
    t(
      "タブの中のプログラムは終了します。",
      "The programs in the tab will be ended.",
    ),
  );
  if (confirmed)
    await attempt(t("タブを閉じる", "Closing the tab"), () =>
      rex.call("session.close_window", {
        session_id: session.session_id,
        window_id: window.window_id,
      }),
    );
}

export async function splitPane(direction: "horizontal" | "vertical") {
  const target = app.current;
  if (!target) return;
  await attempt(t("ペインの分割", "Splitting the pane"), async () => {
    const cwd = await workingDirectoryOf(target);
    const created = await rex.call<BlocksCreated>("session.new_split", {
      session_id: target.sessionId,
      anchor_id: target.blockId,
      direction,
      side: "after",
      layout: shellLayoutIn(cwd),
      focus: true,
    });
    await store.refreshSession(target.sessionId);
    select(
      target.sessionId,
      target.windowId,
      created.block_ids?.[0] ?? created.block_id,
    );
  });
}

export async function closePane() {
  const target = app.current;
  if (!target) return;
  const confirmed = await confirmClose(
    t("このペインを閉じますか？", "Close this pane?"),
    t("ペインのプログラムは終了します。", "The pane's program will be ended."),
  );
  if (confirmed) {
    await attempt(t("ペインを閉じる", "Closing the pane"), async () => {
      await rex.call("block.close", {
        session_id: target.sessionId,
        block_id: target.blockId,
      });
      paneManager.evictBlock(target.sessionId, target.blockId);
    });
  }
}

export async function clearScreen() {
  if (app.current) await blockMethod(app.current, "clear");
}

export function reloadApp() {
  paneManager.disposeAll();
  location.reload();
}
