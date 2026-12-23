import { openItemsInRex } from "../actions";
import { app, blockMethod, rex, store } from "../app";
import type { BlockMethodSpec } from "../core/model";
import {
  collectBlockActions,
  extractSimpleSchemaFields,
  isStandardTerminalBlock,
  supportsFsSelected,
  supportsOpenItems,
  type CallableBlockMethod,
  type ResolvedBlockAction,
} from "../core/rex-capabilities";
import { getSelectedFsItem } from "../downloads";
import { $, h } from "../dom";
import { t } from "../i18n";
import { openFilePreview } from "./fileview";
import { attempt, copyOrShow, toast } from "./overlay";
import { schemaDialog } from "./schema-dialog";

const popover = () => $("#block-actions-popover");

function closeActionsPopover() {
  const el = popover();
  if (el.matches(":popover-open")) el.hidePopover();
}

export function hasBlockActionsForCurrent(): boolean {
  const target = app.current;
  if (!target) return false;
  const block = store.findBlock(target.blockId)?.block;
  if (!block) return false;
  if (!isStandardTerminalBlock(block)) return true;
  return false;
}

async function runDeclaredAction(item: ResolvedBlockAction) {
  const target = app.current;
  if (!target) return;
  closeActionsPopover();
  await attempt(item.action.title, () =>
    rex.call("client.action", {
      action: item.fullActionName,
      origin: "palette",
      session_id: target.sessionId,
      block_id: target.blockId,
    }),
  );
}

async function runCallableMethod(method: CallableBlockMethod) {
  const target = app.current;
  if (!target) return;
  closeActionsPopover();
  const fields = extractSimpleSchemaFields(method.inputSchema);
  let args: Record<string, unknown> = {};
  if (fields.length > 0) {
    const values = await schemaDialog({
      title: method.name,
      message: method.description,
      fields,
      ok: t("実行", "Run"),
    });
    if (values === null) return;
    args = values;
  }
  await attempt(method.name, () => blockMethod(target, method.name, args));
}

async function previewSelectedFsItem() {
  const target = app.current;
  if (!target) return;
  closeActionsPopover();
  await attempt(t("選択中の項目", "Selected item"), async () => {
    const item = await getSelectedFsItem(target);
    if (!item) {
      toast(t("項目が選択されていません", "Nothing selected"));
      return;
    }
    if (item.kind === "directory") {
      if (supportsOpenItems(rex.negotiatedApiRevision, store.catalog)) {
        await openItemsInRex(target, [{ kind: "directory", path: item.path }]);
      } else {
        toast(
          t("ディレクトリはプレビューできません", "Cannot preview a directory"),
        );
      }
      return;
    }
    await openFilePreview(item.path, { source: "fs" });
  });
}

async function copySelectedFsPath() {
  const target = app.current;
  if (!target) return;
  closeActionsPopover();
  await attempt(t("パスをコピー", "Copy path"), async () => {
    const item = await getSelectedFsItem(target);
    if (!item) {
      toast(t("項目が選択されていません", "Nothing selected"));
      return;
    }
    await copyOrShow(item.path, {
      copied: t("パスをコピーしました", "Copied the path"),
      title: t("パス", "Path"),
    });
  });
}

async function openSelectedFsItemInRex() {
  const target = app.current;
  if (!target) return;
  closeActionsPopover();
  await attempt(t("選択中の項目", "Selected item"), async () => {
    const item = await getSelectedFsItem(target);
    if (!item) {
      toast(t("項目が選択されていません", "Nothing selected"));
      return;
    }
    await openItemsInRex(target, [
      {
        kind: item.kind === "directory" ? "directory" : "file",
        path: item.path,
        name: item.name,
        ...(item.mime && { mime: item.mime }),
        ...(typeof item.size === "number" && { size: item.size }),
      },
    ]);
  });
}

export async function renderBlockActions() {
  const target = app.current;
  const list = $("#block-actions-list");
  if (!target) {
    list.replaceChildren();
    return;
  }
  const block = store.findBlock(target.blockId)?.block;
  if (!block) {
    list.replaceChildren();
    return;
  }

  const described = (await rex
    .call<{ api?: { methods?: Record<string, BlockMethodSpec> } }>(
      "session.describe_block",
      { session_id: target.sessionId, block_id: target.blockId },
    )
    .catch(() => null)) as {
    api?: { methods?: Record<string, BlockMethodSpec> };
  } | null;

  const nodes: Node[] = [];
  if (supportsFsSelected(block, store.catalog)) {
    nodes.push(
      h(
        "button",
        {
          type: "button",
          className: "block-sheet-item",
          onclick: () => void previewSelectedFsItem(),
        },
        h(
          "span",
          { className: "block-sheet-meta" },
          h(
            "span",
            { className: "block-sheet-title" },
            t("選択ファイルをプレビュー", "Preview selected file"),
          ),
          h(
            "span",
            { className: "block-sheet-desc" },
            t(
              "この画面のビューアーで開く・保存・共有",
              "View, save, or share on this device",
            ),
          ),
        ),
      ),
      h(
        "button",
        {
          type: "button",
          className: "block-sheet-item",
          onclick: () => void copySelectedFsPath(),
        },
        h(
          "span",
          { className: "block-sheet-meta" },
          h(
            "span",
            { className: "block-sheet-title" },
            t("選択パスをコピー", "Copy selected path"),
          ),
        ),
      ),
    );
    if (supportsOpenItems(rex.negotiatedApiRevision, store.catalog)) {
      nodes.push(
        h(
          "button",
          {
            type: "button",
            className: "block-sheet-item",
            onclick: () => void openSelectedFsItemInRex(),
          },
          h(
            "span",
            { className: "block-sheet-meta" },
            h(
              "span",
              { className: "block-sheet-title" },
              t("隣のペインで開く", "Open in adjacent pane"),
            ),
          ),
        ),
      );
    }
  }

  const { actions, methods } = collectBlockActions(
    block,
    store.catalog,
    described?.api?.methods,
  );
  for (const item of actions) {
    nodes.push(
      h(
        "button",
        {
          type: "button",
          className: "block-sheet-item",
          onclick: () => void runDeclaredAction(item),
        },
        h(
          "span",
          { className: "block-sheet-meta" },
          h("span", { className: "block-sheet-title" }, item.action.title),
          item.action.description &&
            h(
              "span",
              { className: "block-sheet-desc" },
              item.action.description,
            ),
        ),
      ),
    );
  }
  for (const method of methods) {
    nodes.push(
      h(
        "button",
        {
          type: "button",
          className: "block-sheet-item",
          onclick: () => void runCallableMethod(method),
        },
        h(
          "span",
          { className: "block-sheet-meta" },
          h("span", { className: "block-sheet-title" }, method.name),
          method.description &&
            h("span", { className: "block-sheet-desc" }, method.description),
        ),
      ),
    );
  }

  if (nodes.length === 0) {
    list.replaceChildren(
      h(
        "div",
        { className: "snippets-empty" },
        t("このブロック専用の操作はありません", "No actions for this block"),
      ),
    );
    return;
  }
  list.replaceChildren(...nodes);
}

export { previewSelectedFsItem };
