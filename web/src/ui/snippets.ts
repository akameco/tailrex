import { $, cx, h } from "../dom";
import { t } from "../i18n";
import { isStringArray, readJson, writeJson } from "../settings";
import { pressKey, sink } from "../terminal-input";
import { dialog, toast } from "./overlay";

const DEFAULT_SNIPPETS = ["/clear", "/compact", "yes", "continue", "git status"];
const ENTER_CODEPOINT = 13;

let editMode = false;

const loadSnippets = () => readJson("snippets", isStringArray) ?? [...DEFAULT_SNIPPETS];
const saveSnippets = (snippets: string[]) => writeJson("snippets", snippets);

function sendSnippet(text: string) {
  sink.text(text);
  pressKey("enter", "", ENTER_CODEPOINT);
}

function closeSnippetsPopover() {
  const popover = $("#snippets-popover");
  if (popover.matches(":popover-open")) popover.hidePopover();
}

async function addSnippet(): Promise<boolean> {
  const text = await dialog({
    title: t("よく使う入力を追加", "Add a snippet"),
    message: t("タップすると、この文字と Enter を送ります。", "A tap sends this text and Enter."),
    value: "",
    ok: t("追加", "Add"),
  });
  const trimmed = text?.trim();
  if (!trimmed) return false;
  saveSnippets([...loadSnippets(), trimmed]);
  return true;
}

export function renderSnippetsSheet(resetEdit = false) {
  if (resetEdit) editMode = false;
  const snippets = loadSnippets();
  if (snippets.length === 0) editMode = false;

  const editBtn = $<HTMLButtonElement>("#snippets-edit-btn");
  editBtn.hidden = snippets.length === 0;
  editBtn.setAttribute("aria-pressed", String(editMode));
  editBtn.textContent = editMode ? t("完了", "Done") : t("編集", "Edit");

  const list = $("#snippets-list");
  if (snippets.length === 0) {
    list.replaceChildren(h("div", { className: "snippets-empty" }, t("よく使うコマンドを追加できます", "Add frequently used commands")));
    return;
  }

  list.replaceChildren(
    ...snippets.map((text, index) => {
      const isSlash = text.startsWith("/");
      const prefix = h("span", { className: cx("snippet-prefix", isSlash && "is-slash"), "aria-hidden": "true" }, isSlash ? "/" : "›");
      const labelText = isSlash ? text.slice(1) : text;
      const body = h("span", { className: "snippet-text", title: text }, prefix, h("span", { className: "snippet-label" }, labelText));

      if (editMode) {
        return h(
          "div",
          { className: "snippet-row is-editing" },
          body,
          h(
            "button",
            {
              type: "button",
              className: "snippet-remove-btn",
              "aria-label": t(`削除: ${text}`, `Remove: ${text}`),
              onpointerdown: (e: Event) => e.preventDefault(),
              onclick: () => {
                saveSnippets(snippets.toSpliced(index, 1));
                renderSnippetsSheet();
              },
            },
            "✕",
          ),
        );
      }

      return h(
        "button",
        {
          type: "button",
          className: "snippet-row snippet-item",
          onpointerdown: (e: Event) => e.preventDefault(),
          onclick: () => {
            sendSnippet(text);
            try {
              navigator.vibrate?.(8);
            } catch {}
            closeSnippetsPopover();
          },
        },
        body,
        h("span", { className: "snippet-enter", "aria-hidden": "true" }, "↵"),
      );
    }),
  );
}

export function setUpSnippetsSheet() {
  const editBtn = $("#snippets-edit-btn");
  const addBtn = $("#snippets-add-btn");
  editBtn.addEventListener("pointerdown", (e) => e.preventDefault());
  addBtn.addEventListener("pointerdown", (e) => e.preventDefault());
  editBtn.addEventListener("click", () => {
    editMode = !editMode;
    renderSnippetsSheet();
  });
  addBtn.addEventListener("click", () => {
    closeSnippetsPopover();
    void addSnippet().then((added) => {
      if (added) toast(t("追加しました", "Added"));
    });
  });
}

export function openSnippets() {
  renderSnippetsSheet(true);
  $("#snippets-popover").showPopover({ source: $("#dock-snippets") });
}
