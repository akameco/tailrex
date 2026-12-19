import { app, rex, type PaneTarget } from "./app";
import { InputQueue, type PendingInput } from "./core/input-queue";
import { $ } from "./dom";
import { InputController, type InputSink, type KeySpec } from "./input";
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

input.onComposition = (text) => {
  const preview = $("#composition");
  preview.textContent = text ?? "";
  preview.hidden = !text;
};

imeField().addEventListener(
  "focus",
  () => app.view && (app.view.focused = true),
);
imeField().addEventListener(
  "blur",
  () => app.view && (app.view.focused = false),
);
