import { app, errorText, rex } from "./app";
import { FILE_NAME_HEADER, SHARE_CACHE, isSharedText } from "./core/share";
import { pastedPaths } from "./core/shell";
import { t } from "./i18n";
import { sink } from "./terminal-input";
import { dialog, toast } from "./ui/overlay";
import { blockName } from "./ui/status";

const PREVIEW_CHARS = 300;
const WAIT_FOR_PANE_MS = 15_000;
const PAYLOAD_TOO_LARGE = 413;
const POLL_MS = 200;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class UploadError extends Error {}

export async function upload(file: File): Promise<string> {
  const response = await fetch("./api/upload", { method: "POST", headers: { [FILE_NAME_HEADER]: encodeURIComponent(file.name || "file") }, body: file });
  if (response.status === PAYLOAD_TOO_LARGE) throw new UploadError(t("大きすぎます", "too large"));
  if (!response.ok) throw new UploadError(String(response.status));
  return (await response.json()).path;
}

const sendingMessage = (file: File, index: number, count: number) =>
  count > 1 ? t(`送信中 ${index + 1}/${count}: ${file.name}`, `Sending ${index + 1}/${count}: ${file.name}`) : t(`送信中: ${file.name}`, `Sending ${file.name}`);

export async function uploadFiles(files: File[]) {
  if (!app.current || !files.length) return;
  const paths: string[] = [];
  for (const [index, file] of files.entries()) {
    toast(sendingMessage(file, index, files.length));
    try {
      paths.push(await upload(file));
    } catch (error) {
      return toast(t(`送れませんでした: ${file.name}（${errorText(error)}）`, `Couldn't send ${file.name} (${errorText(error)})`));
    }
  }
  sink.paste(pastedPaths(paths));
  toast(paths.length > 1 ? t(`${paths.length} 個のファイルを送り、パスを貼り付けました`, `Sent ${paths.length} files and pasted their paths`) : t("ファイルを送り、パスを貼り付けました", "Sent the file and pasted its path"));
}

export function pickFiles() {
  const picker = Object.assign(document.createElement("input"), { type: "file", multiple: true });
  picker.addEventListener("change", () => void uploadFiles([...(picker.files ?? [])]));
  picker.click();
}

async function readShared(cache: Cache, requests: readonly Request[]) {
  const files: File[] = [];
  let text = "";
  for (const request of requests) {
    const response = await cache.match(request);
    if (!response) continue;
    if (isSharedText(request.url)) {
      text = await response.text();
      continue;
    }
    const name = decodeURIComponent(response.headers.get(FILE_NAME_HEADER) ?? "file");
    files.push(new File([await response.blob()], name, { type: response.headers.get("content-type") ?? "" }));
  }
  return { files, text };
}

async function paneIsReady() {
  const deadline = Date.now() + WAIT_FOR_PANE_MS;
  while ((!app.current || rex.state !== "open") && Date.now() < deadline) await sleep(POLL_MS);
  return app.current;
}

const preview = (files: File[], text: string) =>
  [...files.map((file) => `📎 ${file.name}`), ...(text ? [text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text] : [])].join("\n");

export async function receiveShare() {
  if (!new URLSearchParams(location.search).has("share")) return;
  history.replaceState(history.state, "", location.pathname);
  const target = await paneIsReady();
  const cache = await caches.open(SHARE_CACHE);
  const requests = await cache.keys();
  const { files, text } = await readShared(cache, requests);
  if (!files.length && !text) return;
  if (!target) return toast(t("共有を受け取るペインがありません", "No pane to send it to"));
  const where = blockName(target.blockId);
  const confirmed = await dialog({ title: t(`「${where}」に送りますか？`, `Send to “${where}”?`), message: preview(files, text), ok: t("送る", "Send") });
  await Promise.all(requests.map((request) => cache.delete(request)));
  if (confirmed === null) return;
  if (files.length) await uploadFiles(files);
  if (text) sink.paste(text);
}
