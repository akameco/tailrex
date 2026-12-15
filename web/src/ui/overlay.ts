import { $, cx, h } from "../dom";
import { errorText } from "../app";
import { t } from "../i18n";

type DialogOptions = { title: string; message?: string; value?: string; ok?: string; danger?: boolean };

const CANCELLED = "";
const CONFIRMED = "ok";

export function dialog(options: DialogOptions): Promise<string | null> {
  const root = $<HTMLDialogElement>("#dialog");
  const field = options.value === undefined ? null : h("input", { className: "field", name: "value", value: options.value });
  const { promise, resolve } = Promise.withResolvers<string | null>();

  if (root.open) root.close();
  root.replaceChildren(
    h(
      "form",
      { method: "dialog", className: "dialog-card" },
      h("h2", {}, options.title),
      options.message ? h("p", {}, options.message) : null,
      field,
      h(
        "div",
        { className: "dialog-actions" },
        h("button", { type: "button", className: "btn", commandfor: "dialog", command: "close" }, t("キャンセル", "Cancel")),
        h("button", { value: CONFIRMED, className: cx("btn", options.danger ? "btn-danger" : "btn-primary") }, options.ok ?? "OK"),
      ),
    ),
  );
  root.returnValue = CANCELLED;
  root.addEventListener(
    "close",
    () => {
      const confirmed = root.returnValue === CONFIRMED;
      resolve(confirmed ? (field?.value ?? CONFIRMED) : null);
    },
    { once: true },
  );
  root.showModal();
  field?.select();
  return promise;
}

export function showTextDialog(title: string, text: string) {
  const root = $<HTMLDialogElement>("#dialog");
  const area = h("textarea", { className: "field copy-area", readonly: true });
  area.value = text;
  if (root.open) root.close();
  root.replaceChildren(
    h(
      "div",
      { className: "dialog-card" },
      h("h2", {}, title),
      area,
      h("div", { className: "dialog-actions" }, h("button", { className: "btn btn-primary", commandfor: "dialog", command: "close" }, t("閉じる", "Close"))),
    ),
  );
  root.showModal();
  area.select();
}

export type MenuItem = { label: string; run: () => unknown; danger?: boolean } | null | false;

let menuAnchor: HTMLElement | undefined;
let anchorOfMenuOpenAtPress: HTMLElement | undefined;

const menuIsOpen = () => $("#menu").matches(":popover-open");

document.addEventListener(
  "pointerdown",
  () => {
    anchorOfMenuOpenAtPress = menuIsOpen() ? menuAnchor : undefined;
  },
  { capture: true },
);

export function toggleMenu(anchor: HTMLElement, items: MenuItem[]) {
  const wasOpenHere = anchorOfMenuOpenAtPress === anchor || (menuIsOpen() && menuAnchor === anchor);
  anchorOfMenuOpenAtPress = undefined;
  if (!wasOpenHere) return menu(anchor, items);
  if (menuIsOpen()) $("#menu").hidePopover();
}

export function menu(anchor: HTMLElement, items: MenuItem[]) {
  const root = $("#menu");
  if (root.matches(":popover-open")) root.hidePopover();
  menuAnchor = anchor;
  root.replaceChildren(
    ...items.filter((item) => item !== false).map((item) =>
      item
        ? h(
            "button",
            {
              className: cx("menu-item", item.danger && "danger"),
              role: "menuitem",
              onclick: () => {
                root.hidePopover();
                void item.run();
              },
            },
            item.label,
          )
        : h("hr", { className: "menu-sep" }),
    ),
  );
  root.showPopover({ source: anchor });
}

const TOAST_MS = 4000;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

export function toast(message: string) {
  const el = $("#toast");
  el.textContent = message;
  if (el.matches(":popover-open")) el.hidePopover();
  el.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.hidePopover(), TOAST_MS);
}

export async function attempt(what: string, task: () => Promise<unknown>) {
  try {
    await task();
  } catch (error) {
    toast(t(`${what}に失敗しました: ${errorText(error)}`, `${what} failed: ${errorText(error)}`));
  }
}

export async function copyOrShow(text: string, { copied, title }: { copied: string; title: string }) {
  try {
    await navigator.clipboard.writeText(text);
    toast(copied);
  } catch {
    showTextDialog(title, text);
  }
}
