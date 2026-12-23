import {
  DATA_URL,
  app,
  blockMethod,
  errorText,
  rex,
  store,
  type PaneTarget,
} from "./app";
import {
  FILE_VIEWER_FLAVOR,
  blockDropTypes,
  blockHasMethod,
  isRemoteBlock,
  supportsFsUpload,
} from "./core/rex-capabilities";
import { FILE_NAME_HEADER, SHARE_CACHE, isSharedText } from "./core/share";
import { createTarArchive } from "./core/tar";
import { uploadBytes } from "./rex-bytes";
import {
  buildDeliverySteps,
  CAMERA_PICKER_OPTIONS,
  FILE_PICKER_OPTIONS,
  isAiTuiTool,
  isImageFile,
  PHOTO_PICKER_OPTIONS,
  readInlineText,
  type FilePickerOptions,
  type PreparedUpload,
} from "./core/upload-delivery";
import { $, h } from "./dom";
import { t } from "./i18n";
import { sink } from "./terminal-input";
import { isTouchScreen } from "./ui/layout";
import { dialog, toast, toggleMenu } from "./ui/overlay";
import { blockName, blockTool } from "./ui/status";

const PREVIEW_CHARS = 300;
const WAIT_FOR_PANE_MS = 15_000;
const PAYLOAD_TOO_LARGE = 413;

class UploadError extends Error {}

export async function upload(file: File): Promise<string> {
  const response = await fetch("./api/upload", {
    method: "POST",
    headers: { [FILE_NAME_HEADER]: encodeURIComponent(file.name || "file") },
    body: file,
  });
  if (response.status === PAYLOAD_TOO_LARGE)
    throw new UploadError(t("大きすぎます", "too large"));
  if (!response.ok) throw new UploadError(String(response.status));
  return (await response.json()).path;
}

const sendingMessage = (file: File, index: number, count: number) =>
  count > 1
    ? t(
        `送信中 ${index + 1}/${count}: ${file.name}`,
        `Sending ${index + 1}/${count}: ${file.name}`,
      )
    : t(`送信中: ${file.name}`, `Sending ${file.name}`);

function uploadResultMessage(total: number, inlineCount: number): string {
  if (inlineCount === total) {
    return total > 1
      ? t(
          `${total} 個のファイルの中身を貼り付けました`,
          `Pasted ${total} files`,
        )
      : t("ファイルの中身を貼り付けました", "Pasted the file contents");
  }
  if (inlineCount === 0) {
    return total > 1
      ? t(
          `${total} 個のファイルを送り、パスを貼り付けました`,
          `Sent ${total} files and pasted their paths`,
        )
      : t(
          "ファイルを送り、パスを貼り付けました",
          "Sent the file and pasted its path",
        );
  }
  return t(`${total} 個のファイルを貼り付けました`, `Pasted ${total} files`);
}

async function uploadFilesToFsBrowser(target: PaneTarget, files: File[]) {
  const entries = await Promise.all(
    files.map(async (file) => ({
      name: file.name || "file",
      bytes: new Uint8Array(await file.arrayBuffer()),
      mtimeMs: file.lastModified || Date.now(),
    })),
  );
  const archive = createTarArchive(entries);
  const totalContentBytes = entries.reduce(
    (sum, entry) => sum + entry.bytes.byteLength,
    0,
  );
  const ref = `upload:${crypto.randomUUID()}`;
  toast(
    files.length > 1
      ? t(
          `${files.length} 個のファイルをアップロード中…`,
          `Uploading ${files.length} files…`,
        )
      : t(`アップロード中: ${files[0]!.name}`, `Uploading ${files[0]!.name}`),
  );
  try {
    const meta = (await blockMethod(target, "upload_begin", {
      ref,
      path: "",
      roots: entries.length,
      entries: entries.length,
      size: totalContentBytes,
    })) as { ticket?: string; path?: string };
    if (!meta?.ticket) throw new UploadError("missing upload ticket");
    await uploadBytes(DATA_URL, meta.ticket, archive);
    toast(
      meta.path
        ? t(`保存しました: ${meta.path}`, `Saved to ${meta.path}`)
        : t("アップロードしました", "Uploaded"),
    );
  } catch (error) {
    toast(
      t(
        `送れませんでした: ${errorText(error)}`,
        `Couldn't send (${errorText(error)})`,
      ),
    );
  }
}

async function uploadFilesToViewer(target: PaneTarget, files: File[]) {
  const file = files[0]!;
  toast(sendingMessage(file, 0, 1));
  try {
    const path = await upload(file);
    await blockMethod(target, "drop", {
      items: [
        {
          kind: "file",
          name: file.name || "file",
          ...(file.type && { mime: file.type.split(";")[0]!.trim() }),
          size: file.size,
          path,
        },
      ],
    });
    toast(
      t(
        `ビューアーに表示しました: ${file.name}`,
        `Opened in viewer: ${file.name}`,
      ),
    );
  } catch (error) {
    toast(
      t(
        `送れませんでした: ${file.name}（${errorText(error)}）`,
        `Couldn't send ${file.name} (${errorText(error)})`,
      ),
    );
  }
}

async function uploadFilesToRemoteTerminal(target: PaneTarget, files: File[]) {
  const batch = files.length > 1 ? crypto.randomUUID() : undefined;
  for (const [index, file] of files.entries()) {
    toast(sendingMessage(file, index, files.length));
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const ref = `upload:${crypto.randomUUID()}`;
      const meta = (await blockMethod(target, "upload_begin", {
        ref,
        name: file.name || "file",
        size: bytes.byteLength,
        ...(batch && { batch, index, count: files.length }),
      })) as { ticket?: string };
      if (!meta?.ticket) throw new UploadError("missing upload ticket");
      await uploadBytes(DATA_URL, meta.ticket, bytes);
    } catch (error) {
      toast(
        t(
          `送れませんでした: ${file.name}（${errorText(error)}）`,
          `Couldn't send ${file.name} (${errorText(error)})`,
        ),
      );
      return;
    }
  }
  toast(
    files.length > 1
      ? t(
          `${files.length} 個のファイルを送り、パスを貼り付けました`,
          `Sent ${files.length} files and pasted their paths`,
        )
      : t(
          "ファイルを送り、パスを貼り付けました",
          "Sent the file and pasted its path",
        ),
  );
}

export async function uploadFiles(files: File[]) {
  const target = app.current;
  if (!target || !files.length) return;
  const block = store.findBlock(target.blockId)?.block;
  if (supportsFsUpload(block, store.catalog)) {
    await uploadFilesToFsBrowser(target, files);
    return;
  }
  if (
    block?.flavor === FILE_VIEWER_FLAVOR &&
    !isRemoteBlock(block, store.serverHostId) &&
    blockDropTypes(block, store.catalog).includes("file")
  ) {
    await uploadFilesToViewer(target, files);
    return;
  }
  if (
    isRemoteBlock(block, store.serverHostId) &&
    blockHasMethod(block, "upload_begin", store.catalog)
  ) {
    await uploadFilesToRemoteTerminal(target, files);
    return;
  }
  const tool = blockTool(target.blockId);
  const aiTui = isAiTuiTool(tool);
  const items: PreparedUpload[] = [];
  let inlineCount = 0;
  for (const [index, file] of files.entries()) {
    if (aiTui) {
      const inlineText = await readInlineText(file);
      if (inlineText !== null) {
        items.push({ kind: "inline-text", text: inlineText });
        inlineCount++;
        continue;
      }
    }
    toast(sendingMessage(file, index, files.length));
    try {
      const path = await upload(file);
      items.push({
        kind: aiTui && isImageFile(file) ? "image-path" : "file-path",
        path,
      });
    } catch (error) {
      return toast(
        t(
          `送れませんでした: ${file.name}（${errorText(error)}）`,
          `Couldn't send ${file.name} (${errorText(error)})`,
        ),
      );
    }
  }
  for (const step of buildDeliverySteps(tool, items)) {
    if (step.kind === "paste") sink.paste(step.text);
    else sink.text(step.text);
  }
  toast(uploadResultMessage(items.length, inlineCount));
}

let activePicker: { input: HTMLInputElement; ac: AbortController } | null =
  null;

export function pickFiles({
  accept,
  capture,
  multiple = true,
}: FilePickerOptions = {}) {
  if (activePicker) {
    activePicker.ac.abort();
    activePicker.input.remove();
    activePicker = null;
  }
  const picker = Object.assign(document.createElement("input"), {
    type: "file",
    multiple,
  });
  if (accept) picker.accept = accept;
  if (capture) picker.setAttribute("capture", capture);
  Object.assign(picker.style, {
    position: "fixed",
    left: "-9999px",
    top: "0",
    width: "1px",
    height: "1px",
    opacity: "0",
    pointerEvents: "none",
  });
  const ac = new AbortController();
  const cleanup = () => {
    ac.abort();
    picker.remove();
    if (activePicker?.input === picker) activePicker = null;
  };
  picker.addEventListener(
    "change",
    () => {
      const files = [...(picker.files ?? [])];
      cleanup();
      void uploadFiles(files);
    },
    { signal: ac.signal },
  );
  picker.addEventListener("cancel", cleanup, { signal: ac.signal });
  document.body.append(picker);
  activePicker = { input: picker, ac };
  picker.click();
}

export async function pasteClipboard() {
  const text = await navigator.clipboard?.readText?.().catch(() => undefined);
  if (text === "") {
    toast(t("クリップボードが空です", "Clipboard is empty"));
    return;
  }
  if (text !== undefined) {
    sink.paste(text);
    toast(t("貼り付けました", "Pasted"));
    return;
  }
  const manual = await dialog({
    title: t("貼り付け", "Paste"),
    message: t(
      "クリップボードを読めませんでした。ここに貼り付けてください。",
      "Couldn't read the clipboard. Paste here instead.",
    ),
    value: "",
    ok: t("送る", "Send"),
  });
  if (manual) {
    sink.paste(manual);
    toast(t("貼り付けました", "Pasted"));
  }
}

const SVG_NS = "http://www.w3.org/2000/svg";

function tileSvg(
  nodes: readonly {
    tag: "rect" | "circle" | "path";
    attrs: Record<string, string>;
  }[],
): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "20");
  svg.setAttribute("height", "20");
  svg.setAttribute("aria-hidden", "true");
  for (const spec of nodes) {
    const el = document.createElementNS(SVG_NS, spec.tag);
    for (const [k, v] of Object.entries(spec.attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}

function closeAttachPopover() {
  const popover = $("#attach-popover");
  if (popover.matches(":popover-open")) popover.hidePopover();
}

export function renderAttachSheet() {
  const grid = $("#attach-sheet-grid");
  const tiles: {
    label: string;
    tone: string;
    icon: SVGSVGElement;
    run: () => void;
  }[] = [
    {
      label: t("写真・画像", "Photos"),
      tone: "photos",
      icon: tileSvg([
        {
          tag: "rect",
          attrs: {
            x: "3.5",
            y: "4.5",
            width: "17",
            height: "15",
            rx: "3",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.8",
          },
        },
        {
          tag: "circle",
          attrs: { cx: "8.5", cy: "9.5", r: "1.4", fill: "currentColor" },
        },
        {
          tag: "path",
          attrs: {
            d: "m20.5 15.5-4.3-4.3a1.5 1.5 0 0 0-2.1 0L7.5 17.8",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.8",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          },
        },
      ]),
      run: () => pickFiles(PHOTO_PICKER_OPTIONS),
    },
  ];
  if (isTouchScreen()) {
    tiles.push({
      label: t("写真を撮る", "Camera"),
      tone: "camera",
      icon: tileSvg([
        {
          tag: "path",
          attrs: {
            d: "M4.5 8.5A2.5 2.5 0 0 1 7 6h1.6l1.3-1.8a1 1 0 0 1 .8-.4h2.6a1 1 0 0 1 .8.4L15.4 6H17a2.5 2.5 0 0 1 2.5 2.5v8.5A2.5 2.5 0 0 1 17 19.5H7A2.5 2.5 0 0 1 4.5 17V8.5Z",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.8",
            "stroke-linejoin": "round",
          },
        },
        {
          tag: "circle",
          attrs: {
            cx: "12",
            cy: "12.5",
            r: "3.2",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.8",
          },
        },
      ]),
      run: () => pickFiles(CAMERA_PICKER_OPTIONS),
    });
  }
  tiles.push({
    label: t("ファイル", "Files"),
    tone: "files",
    icon: tileSvg([
      {
        tag: "path",
        attrs: {
          d: "M3.5 7.5A2.5 2.5 0 0 1 6 5h3.8l1.8 2H18a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5v-9Z",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.8",
          "stroke-linejoin": "round",
        },
      },
    ]),
    run: () => pickFiles(FILE_PICKER_OPTIONS),
  });

  grid.dataset.cols = String(tiles.length);
  grid.replaceChildren(
    ...tiles.map((tile) =>
      h(
        "button",
        {
          type: "button",
          className: `attach-tile attach-tile-${tile.tone}`,
          onpointerdown: (e: Event) => e.preventDefault(),
          onclick: () => {
            closeAttachPopover();
            tile.run();
          },
        },
        h("span", { className: "attach-tile-icon" }, tile.icon),
        h("span", { className: "attach-tile-label" }, tile.label),
      ),
    ),
  );
}

export function setUpAttachSheet() {
  const pasteBtn = $("#attach-paste-btn");
  pasteBtn.addEventListener("pointerdown", (e) => e.preventDefault());
  pasteBtn.addEventListener("click", () => {
    closeAttachPopover();
    void pasteClipboard();
  });
}

export function openAttachMenu(anchor: HTMLElement) {
  toggleMenu(anchor, [
    {
      label: t("写真・画像", "Photos"),
      run: () => pickFiles(PHOTO_PICKER_OPTIONS),
    },
    isTouchScreen() && {
      label: t("写真を撮る", "Take photo"),
      run: () => pickFiles(CAMERA_PICKER_OPTIONS),
    },
    {
      label: t("ファイル", "Files"),
      run: () => pickFiles(FILE_PICKER_OPTIONS),
    },
    null,
    {
      label: t("クリップボードを貼り付け", "Paste clipboard"),
      run: pasteClipboard,
    },
  ]);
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
    const name = decodeURIComponent(
      response.headers.get(FILE_NAME_HEADER) ?? "file",
    );
    files.push(
      new File([await response.blob()], name, {
        type: response.headers.get("content-type") ?? "",
      }),
    );
  }
  return { files, text };
}

function paneIsReady(): Promise<PaneTarget | null> {
  if (app.current && rex.state === "open") return Promise.resolve(app.current);
  const { promise, resolve } = Promise.withResolvers<PaneTarget | null>();
  let settled = false;
  let unsubState = () => {};
  let unsubStore = () => {};
  const finish = (target: PaneTarget | null) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    unsubState();
    unsubStore();
    resolve(target);
  };
  const timer = setTimeout(() => finish(app.current), WAIT_FOR_PANE_MS);
  const check = () => {
    if (app.current && rex.state === "open") finish(app.current);
  };
  unsubState = rex.onState(check);
  unsubStore = store.subscribe(check);
  check();
  return promise;
}

const preview = (files: File[], text: string) =>
  [
    ...files.map((file) => `📎 ${file.name}`),
    ...(text
      ? [
          text.length > PREVIEW_CHARS
            ? `${text.slice(0, PREVIEW_CHARS)}…`
            : text,
        ]
      : []),
  ].join("\n");

export async function receiveShare() {
  if (!new URLSearchParams(location.search).has("share")) return;
  history.replaceState(history.state, "", location.pathname);
  const target = await paneIsReady();
  const cache = await caches.open(SHARE_CACHE);
  const requests = await cache.keys();
  const { files, text } = await readShared(cache, requests);
  if (!files.length && !text) return;
  if (!target)
    return toast(
      t("共有を受け取るペインがありません", "No pane to send it to"),
    );
  const where = blockName(target.blockId);
  const confirmed = await dialog({
    title: t(`「${where}」に送りますか？`, `Send to “${where}”?`),
    message: preview(files, text),
    ok: t("送る", "Send"),
  });
  await Promise.all(requests.map((request) => cache.delete(request)));
  if (confirmed === null) return;
  if (files.length) await uploadFiles(files);
  if (text) {
    const block = store.findBlock(target.blockId)?.block;
    if (
      block?.flavor === FILE_VIEWER_FLAVOR &&
      blockDropTypes(block, store.catalog).includes("text/plain")
    ) {
      const encoded = Uint8Array.from(
        new TextEncoder().encode(text),
      ).toBase64();
      await blockMethod(target, "drop", {
        items: [{ kind: "data", mime: "text/plain", data: encoded }],
      }).catch(() => sink.paste(text));
    } else {
      sink.paste(text);
    }
  }
}
