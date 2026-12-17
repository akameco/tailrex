import { app, blockMethod, errorText, type PaneTarget } from "../app";
import { findMatches, wrapIndex } from "../core/search";
import { readNewestText } from "../core/tail";
import { buildLinkSegments, type ExtractedLink } from "../core/url";
import { $, h } from "../dom";
import { t } from "../i18n";
import { settings } from "../settings";
import { imeField } from "../terminal-input";
import { openFilePreview } from "./fileview";
import { copyOrShow } from "./overlay";

const SEARCH_DEBOUNCE_MS = 200;
const TRAILING_NEWLINES = /\n+$/;

const textView = () => $<HTMLDialogElement>("#textview");
const body = () => $("#textview-body");
const searchField = () => $<HTMLInputElement>("#textview-search");
const counter = () => $("#textview-count");

let fullText = "";
let marks: HTMLElement[] = [];
let currentMark = -1;
let loadGeneration = 0;

async function loadText(target: PaneTarget) {
  try {
    const { text, cut } = await readNewestText((method, args) => blockMethod(target, method, args));
    return (cut ? t("…（古い部分は省略）\n", "… (older output left out)\n") : "") + text.replace(TRAILING_NEWLINES, "");
  } catch (error) {
    return t(`読み込めませんでした: ${errorText(error)}`, `Couldn't load: ${errorText(error)}`);
  }
}

export async function openTextView() {
  const target = app.current;
  if (!target) return;
  const generation = ++loadGeneration;
  body().textContent = t("読み込み中…", "Loading…");
  body().style.fontSize = `${settings.fontSize}px`;
  searchField().value = "";
  counter().textContent = "";
  textView().showModal();
  imeField().blur();
  const loaded = await loadText(target);
  if (generation !== loadGeneration || !textView().open) return;
  fullText = loaded;
  renderBody();
  body().scrollTop = body().scrollHeight;
}

function linkKey(link: ExtractedLink | null): string {
  if (!link) return "";
  return link.kind === "url" ? `u:${link.url}` : `f:${link.path}:${link.line ?? ""}:${link.column ?? ""}`;
}

function createLinkElement(link: ExtractedLink): HTMLAnchorElement {
  if (link.kind === "url") {
    return h("a", { className: "term-link", href: link.url, target: "_blank", rel: "noopener noreferrer" });
  }
  return h("a", {
    className: "term-link term-file-link",
    href: "#",
    role: "button",
    onclick: (e: Event) => {
      e.preventDefault();
      void openFilePreview(link.path, { line: link.line });
    },
  });
}

function renderBody(query = "") {
  const matches = findMatches(fullText, query);
  const segments = buildLinkSegments(fullText, matches);
  marks = [];
  currentMark = -1;
  const nodes: (Node | string)[] = [];
  let activeLink: HTMLAnchorElement | null = null;
  let activeKey = "";
  for (const segment of segments) {
    const key = linkKey(segment.link);
    if (key !== activeKey) {
      if (activeLink) nodes.push(activeLink);
      activeKey = key;
      activeLink = segment.link ? createLinkElement(segment.link) : null;
    }
    let node: Node | string = segment.text;
    if (segment.marked) {
      const mark = h("mark", {}, segment.text);
      marks.push(mark);
      node = mark;
    }
    if (activeLink) activeLink.append(node);
    else nodes.push(node);
  }
  if (activeLink) nodes.push(activeLink);
  body().replaceChildren(...nodes);
  if (query) goToMark(marks.length - 1);
  else counter().textContent = "";
}

function goToMark(index: number) {
  if (!marks.length) {
    counter().textContent = t("0 件", "No matches");
    return;
  }
  marks[currentMark]?.classList.remove("current");
  currentMark = wrapIndex(index, marks.length);
  const mark = marks[currentMark]!;
  mark.classList.add("current");
  mark.scrollIntoView({ block: "center" });
  counter().textContent = `${currentMark + 1}/${marks.length}`;
}

async function copyFromTextView() {
  const selected = getSelection()?.toString() ?? "";
  const text = selected || body().textContent || "";
  if (!text) return;
  await copyOrShow(text, {
    copied: selected ? t("選択部分をコピーしました", "Copied the selection") : t("すべてコピーしました", "Copied all"),
    title: t("テキスト", "Text"),
  });
}

export async function copyScreen() {
  const target = app.current;
  if (!target) return;
  const { content } = await blockMethod(target, "format", { format: "text", unwrap: true });
  const text = String(content ?? "").replace(TRAILING_NEWLINES, "");
  await copyOrShow(text, { copied: t("コピーしました", "Copied"), title: t("画面のテキスト", "Screen text") });
}

export function setUpTextView() {
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  searchField().addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => renderBody(searchField().value), SEARCH_DEBOUNCE_MS);
  });
  searchField().addEventListener("keydown", (e) => {
    if (e.key === "Escape") textView().close();
    else if (e.key === "Enter") goToMark(currentMark + (e.shiftKey ? 1 : -1));
    else return;
    e.preventDefault();
  });
  $("#textview-prev").addEventListener("click", () => goToMark(currentMark - 1));
  $("#textview-next").addEventListener("click", () => goToMark(currentMark + 1));
  $("#textview-copy").addEventListener("click", () => void copyFromTextView());
  for (const button of textView().querySelectorAll("button")) button.addEventListener("pointerdown", (e) => e.preventDefault());
  textView().addEventListener("close", () => getSelection()?.removeAllRanges());
}
