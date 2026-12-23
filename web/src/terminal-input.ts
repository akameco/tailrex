import { app, rex, store, type PaneTarget } from "./app";
import { createPendingFsOpen, isFsOpenTrigger } from "./core/fs-open-focus";
import { InputQueue, type PendingInput } from "./core/input-queue";
import {
  FS_BROWSER_FLAVOR,
  supportsTerminalInput,
} from "./core/rex-capabilities";
import { $ } from "./dom";
import { InputController, type InputSink, type KeySpec } from "./input";
import type { TerminalView } from "./terminal-view";
import { isTouchScreen } from "./ui/layout";
import { clearSelection } from "./ui/selection";

const ENTER_CODEPOINT = 13;

function deliver(input: PendingInput, { sessionId, blockId }: PaneTarget) {
  const pane = { session_id: sessionId, block_id: blockId };
  switch (input.kind) {
    case "text":
      return rex.call("block.method", {
        ...pane,
        method: "write",
        args: { data: input.text },
      });
    case "key":
      return rex.call("client.key", {
        ...pane,
        key: {
          ...input.key,
          consumed_mods: "",
          composing: false,
          action: "press",
        },
      });
    case "paste":
      return rex.call("block.event", {
        ...pane,
        event: { type: "paste", payload: { text: input.text } },
      });
  }
}

const queue = new InputQueue(deliver, () => app.current);

function enqueue(input: PendingInput) {
  if (!app.current) return;
  if (isFsOpenTrigger(input)) {
    const found = store.findBlock(app.current.blockId);
    if (found?.block.flavor === FS_BROWSER_FLAVOR) {
      app.pendingFsOpen = createPendingFsOpen({
        sessionId: app.current.sessionId,
        windowId: app.current.windowId,
        openerBlockId: app.current.blockId,
        window: found.window,
        now: Date.now(),
      });
    }
  }
  clearSelection();
  if (app.view && !app.view.atBottom) app.view.scrollToBottom();
  queue.push(input);
}

export const sink: InputSink = {
  text: (text) => enqueue({ kind: "text", text }),
  key: (key) => enqueue({ kind: "key", key }),
  paste: (text) => enqueue({ kind: "paste", text }),
};

export function sendMouseReport(text: string) {
  if (app.current) queue.push({ kind: "text", text });
}

export const pressKey = (key: string, mods = "", codepoint = 0) =>
  sink.key({
    key,
    mods,
    text: "",
    unshifted_codepoint: codepoint,
  } satisfies KeySpec);

export function submitText(text: string) {
  const target = app.current;
  if (!target) return;
  const block = store.findBlock(target.blockId)?.block;
  if (supportsTerminalInput(block, store.catalog)) {
    clearSelection();
    if (app.view && !app.view.atBottom) app.view.scrollToBottom();
    void rex
      .call("block.method", {
        session_id: target.sessionId,
        block_id: target.blockId,
        method: "input",
        args: { parts: [{ paste: text }, { key: "enter" }] },
      })
      .catch(() => {});
    return;
  }
  sink.text(text);
  pressKey("enter", "", ENTER_CODEPOINT);
}

export const imeField = () => $<HTMLTextAreaElement>("#ime");

export const input = new InputController(imeField(), sink);

let compositionView: TerminalView | null = null;

function syncImePosition() {
  const field = imeField();
  const cursor = isTouchScreen()
    ? null
    : (app.view?.compositionClientRect() ?? null);
  if (!cursor) {
    field.style.left = "";
    field.style.top = "";
    field.style.bottom = "";
    field.style.height = "";
    return;
  }
  const mainRect = $("#main").getBoundingClientRect();
  field.style.left = `${Math.max(0, Math.round(cursor.left - mainRect.left))}px`;
  field.style.top = `${Math.max(0, Math.round(cursor.top - mainRect.top))}px`;
  field.style.bottom = "auto";
  field.style.height = `${Math.max(1, Math.ceil(cursor.height))}px`;
}

function renderComposition(text: string | null) {
  const view = app.view;
  if (compositionView && compositionView !== view) {
    compositionView.setComposition(null);
    compositionView = null;
  }
  const preview = $("#composition");
  if (!text) {
    view?.setComposition(null);
    compositionView = null;
    preview.textContent = "";
    preview.hidden = true;
    return;
  }
  const inlineDrawn = view ? view.setComposition(text) : false;
  compositionView = inlineDrawn ? view : null;
  preview.textContent = inlineDrawn ? "" : text;
  preview.hidden = inlineDrawn;
  syncImePosition();
}

input.onComposition = renderComposition;

imeField().addEventListener("focus", () => {
  if (app.view) app.view.focused = true;
  syncImePosition();
});
imeField().addEventListener(
  "blur",
  () => app.view && (app.view.focused = false),
);
