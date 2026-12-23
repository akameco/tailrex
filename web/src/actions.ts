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
import { FS_BROWSER_FLAVOR, blockHasMethod } from "./core/rex-capabilities";
import { lastTabPane, paneWorkingDirectory } from "./core/working-directory";
import { t } from "./i18n";
import { expandSession, paneManager, select } from "./navigation";
import type { SessionEntry, WindowView } from "./store";
import { attempt, dialog } from "./ui/overlay";

const SHELL_LAYOUT = { block: { flavor: SHELL_FLAVOR } };

export type OpenBlockPlacement = "horizontal" | "vertical" | "window";

export type OpenBlockInput = {
  flavor: string;
  placement: OpenBlockPlacement;
  options?: Record<string, unknown>;
  host?: string;
  label?: string;
  sessionId?: string;
};

export type OpenItemSpec = {
  kind: "file" | "directory";
  path: string;
  name?: string;
  mime?: string;
  size?: number;
};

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
  const block = store.findBlock(target.blockId)?.block;
  if (!blockHasMethod(block, "process", store.catalog)) return undefined;
  const process = (await blockMethod(target, "process").catch(
    () => null,
  )) as BlockProcess | null;
  return paneWorkingDirectory(process);
}

export async function openBlock(input: OpenBlockInput) {
  const target = app.current;
  const sessionId = input.sessionId ?? target?.sessionId;
  if (!sessionId) return;
  await attempt(t("ブロックの作成", "Opening block"), async () => {
    const options: Record<string, unknown> = { ...(input.options ?? {}) };
    if (
      (input.flavor === SHELL_FLAVOR || input.flavor === FS_BROWSER_FLAVOR) &&
      target &&
      !options.cwd &&
      !options.working_dir &&
      !input.host
    ) {
      const cwd = await workingDirectoryOf(target);
      if (cwd) {
        if (input.flavor === FS_BROWSER_FLAVOR) options.working_dir = cwd;
        else options.cwd = cwd;
      }
    }
    const blockSpec: Record<string, unknown> = { flavor: input.flavor };
    if (Object.keys(options).length > 0) blockSpec.options = options;
    if (input.label?.trim()) blockSpec.label = input.label.trim();
    if (input.host) blockSpec.host = input.host;
    const layout = { block: blockSpec };

    if (
      input.placement === "window" ||
      !target ||
      target.sessionId !== sessionId
    ) {
      const { window_id } = await rex.call<WindowCreated>(
        "session.new_window",
        {
          session_id: sessionId,
          layout,
        },
      );
      await store.refreshSession(sessionId);
      expandSession(sessionId);
      select(sessionId, window_id, undefined, { focusOnMac: true });
      return;
    }

    const created = await rex.call<BlocksCreated>("session.new_split", {
      session_id: sessionId,
      anchor_id: target.blockId,
      direction: input.placement,
      side: "after",
      layout,
      focus: true,
    });
    await store.refreshSession(sessionId);
    select(
      sessionId,
      target.windowId,
      created.block_ids?.[0] ?? created.block_id,
      { focusOnMac: true },
    );
  });
}

export async function openItemsInRex(
  target: PaneTarget,
  items: readonly OpenItemSpec[],
  options: { withFlavor?: string; direction?: "horizontal" | "vertical" } = {},
): Promise<string | null> {
  let createdBlockId: string | null = null;
  await attempt(t("Rex ペインで開く", "Opening in Rex pane"), async () => {
    const result = await rex.call<{ block_id?: string; block_ids?: string[] }>(
      "session.open_items",
      {
        session_id: target.sessionId,
        opener: target.blockId,
        items,
        ...(options.withFlavor && { with: options.withFlavor }),
        ...(options.direction && { direction: options.direction }),
      },
    );
    createdBlockId = result.block_id ?? result.block_ids?.[0] ?? null;
    await store.refreshSession(target.sessionId);
    if (createdBlockId) {
      select(target.sessionId, target.windowId, createdBlockId, {
        focusOnMac: true,
      });
    }
  });
  return createdBlockId;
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
