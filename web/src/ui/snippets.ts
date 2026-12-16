import { $ } from "../dom";
import { t } from "../i18n";
import { isStringArray, readJson, writeJson } from "../settings";
import { pressKey, sink } from "../terminal-input";
import { dialog, menu, toggleMenu } from "./overlay";

const DEFAULT_SNIPPETS = ["/clear", "/compact", "yes", "continue", "git status"];
const ENTER_CODEPOINT = 13;

const loadSnippets = () => readJson("snippets", isStringArray) ?? [...DEFAULT_SNIPPETS];
const saveSnippets = (snippets: string[]) => writeJson("snippets", snippets);

function sendSnippet(text: string) {
  sink.text(text);
  pressKey("enter", "", ENTER_CODEPOINT);
}

async function addSnippet() {
  const text = await dialog({
    title: t("よく使う入力を追加", "Add a snippet"),
    message: t("タップすると、この文字と Enter を送ります。", "A tap sends this text and Enter."),
    value: "",
    ok: t("追加", "Add"),
  });
  if (text?.trim()) saveSnippets([...loadSnippets(), text.trim()]);
}

function chooseSnippetToRemove(anchor: HTMLElement, snippets: string[]) {
  menu(
    anchor,
    snippets.map((snippet, index) => ({
      label: t(`削除: ${snippet}`, `Remove: ${snippet}`),
      danger: true,
      run: () => saveSnippets(snippets.toSpliced(index, 1)),
    })),
  );
}

export function openSnippets(anchor: HTMLElement = $("#dock-snippets")) {
  const snippets = loadSnippets();
  toggleMenu(anchor, [
    ...snippets.map((text) => ({ label: text, run: () => sendSnippet(text) })),
    null,
    { label: t("追加…", "Add…"), run: addSnippet },
    snippets.length > 0 && { label: t("削除…", "Remove…"), danger: true, run: () => chooseSnippetToRemove(anchor, snippets) },
  ]);
}
