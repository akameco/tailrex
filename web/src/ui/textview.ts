import { app, blockMethod, errorText, type PaneTarget } from "../app";
import { findMatches, splitByMatches, wrapIndex } from "../core/search";
import { readNewestText } from "../core/tail";
import { $, h } from "../dom";
import { t } from "../i18n";
import { settings } from "../settings";
import { imeField } from "../terminal-input";
import { copyOrShow, toast } from "./overlay";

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
  body().textContent = fullText;
  marks = [];
  body().scrollTop = body().scrollHeight;
}

function highlight(query: string) {
  const matches = findMatches(fullText, query);
  const { plain, marked } = splitByMatches(fullText, matches);
  marks = marked.map((text) => h("mark", {}, text));
  currentMark = -1;
  body().replaceChildren(...plain.flatMap((text, i) => (marks[i] ? [text, marks[i]] : [text])));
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
  try {
    await navigator.clipboard.writeText(selected || body().textContent || "");
    toast(selected ? t("選択部分をコピーしました", "Copied the selection") : t("すべてコピーしました", "Copied all"));
  } catch {
    toast(t("コピーできませんでした", "Couldn't copy"));
  }
}

export async function copyScreen() {
  const target = app.current;
  if (!target) return;
  const { content } = await blockMethod(target, "format", { format: "text" });
  await copyOrShow(String(content ?? ""), { copied: t("コピーしました", "Copied"), title: t("画面のテキスト", "Screen text") });
}

export function setUpTextView() {
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  searchField().addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => highlight(searchField().value), SEARCH_DEBOUNCE_MS);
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
