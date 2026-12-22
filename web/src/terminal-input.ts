import { app, rex, type PaneTarget } from "./app";
import { computeCompositionLayout } from "./core/composition";
import { fontFamilyFor } from "./core/fonts";
import { InputQueue, type PendingInput } from "./core/input-queue";
import { $ } from "./dom";
import { InputController, type InputSink, type KeySpec } from "./input";
import { settings } from "./settings";
import { isTouchScreen } from "./ui/layout";
import { clearSelection } from "./ui/selection";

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

export const imeField = () => $<HTMLTextAreaElement>("#ime");

export const input = new InputController(imeField(), sink);

function resetCompositionStyles(preview: HTMLElement) {
  preview.classList.remove("is-inline");
  preview.style.left = "";
  preview.style.top = "";
  preview.style.maxWidth = "";
  preview.style.minHeight = "";
  preview.style.fontSize = "";
  preview.style.lineHeight = "";
  preview.style.fontFamily = "";
  preview.style.backgroundColor = "";
  preview.style.color = "";
}

function syncImePosition() {
  const field = imeField();
  const cursor = isTouchScreen()
    ? null
    : (app.view?.cursorClientRect() ?? null);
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
  const preview = $("#composition");
  if (!text) {
    preview.textContent = "";
    preview.hidden = true;
    resetCompositionStyles(preview);
    return;
  }
  preview.textContent = text;
  const wrapRect = $("#term-wrap").getBoundingClientRect();
  const dock = $("#bottom-dock");
  const bottomClearance = dock.hidden ? 0 : dock.offsetHeight || 38;
  const cursorRect = app.view?.cursorClientRect() ?? null;
  const layout = computeCompositionLayout({
    touchScreen: isTouchScreen(),
    cursor: cursorRect
      ? {
          left: cursorRect.left - wrapRect.left,
          top: cursorRect.top - wrapRect.top,
          height: cursorRect.height,
          fontSize: cursorRect.fontSize,
          bg: cursorRect.bg,
          fg: cursorRect.fg,
        }
      : null,
    wrapWidth: wrapRect.width,
    wrapHeight: wrapRect.height,
    bottomClearance,
  });
  if (layout.mode === "inline") {
    preview.classList.add("is-inline");
    preview.style.left = `${layout.left}px`;
    preview.style.top = `${layout.top}px`;
    preview.style.maxWidth = `${layout.maxWidth}px`;
    preview.style.minHeight = `${layout.minHeight}px`;
    preview.style.fontSize = `${layout.fontSize}px`;
    preview.style.lineHeight = `${layout.minHeight}px`;
    preview.style.fontFamily = fontFamilyFor(settings.font);
    preview.style.backgroundColor = layout.bg;
    preview.style.color = layout.fg;
  } else {
    resetCompositionStyles(preview);
  }
  preview.hidden = false;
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
