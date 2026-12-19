// When a page in TAILREX_FRAME_ORIGINS frames the app (a browser extension's
// side panel), it can send the current pane text and files:
//
//   parent → app  { type: "tailrex:send", id, text, files?: File[], enter?: boolean }
//   app → parent  { type: "tailrex:sent", id, ok, error? }
//
// Files are saved on the Mac like the + key; "{{paths}}" in text becomes
// their shell-quoted paths. enter presses Enter after the text.
import { app, errorText } from "./app";
import { fillPaths, parseSend, type SendMessage } from "./core/embed-message";
import { pressKey, sink } from "./terminal-input";
import { upload } from "./uploads";

const embedded = window.top !== window;

async function deliver(message: SendMessage) {
  if (!app.current) throw new Error("no pane");
  const paths: string[] = [];
  for (const file of message.files) paths.push(await upload(file));
  sink.paste(fillPaths(message.text, paths));
  if (message.enter) pressKey("enter");
}

async function fetchFrameOrigins(): Promise<string[]> {
  const body = (await (await fetch("./api/frame-origins")).json()) as {
    origins?: string[];
  };
  return body.origins ?? [];
}

export async function setUpEmbedding() {
  if (!embedded) return;
  document.documentElement.classList.add("embedded");
  const origins = await fetchFrameOrigins().catch((): string[] => []);
  addEventListener("message", async (event) => {
    if (event.source !== window.parent || !origins.includes(event.origin))
      return;
    const message = parseSend(event.data);
    if (!message) return;
    const reply = (result: { ok: boolean; error?: string }) =>
      window.parent.postMessage(
        { type: "tailrex:sent", id: message.id, ...result },
        event.origin,
      );
    try {
      await deliver(message);
      reply({ ok: true });
    } catch (error) {
      reply({ ok: false, error: errorText(error) });
    }
  });
  for (const origin of origins)
    window.parent.postMessage({ type: "tailrex:ready" }, origin);
}
