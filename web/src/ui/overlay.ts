import { $, cx, h } from "../dom";
import { errorText } from "../app";
import { t } from "../i18n";

type DialogOptions = {
  title: string;
  message?: string;
  value?: string;
  ok?: string;
  danger?: boolean;
};

const CANCELLED = "";
const CONFIRMED = "ok";

export function dialog(options: DialogOptions): Promise<string | null> {
  const root = $<HTMLDialogElement>("#dialog");
  const field =
    options.value === undefined
      ? null
      : h("input", { className: "field", name: "value", value: options.value });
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
        h(
          "button",
          { formnovalidate: true, value: CANCELLED, className: "btn" },
          t("キャンセル", "Cancel"),
        ),
        h(
          "button",
          {
            value: CONFIRMED,
            className: cx("btn", options.danger ? "btn-danger" : "btn-primary"),
          },
          options.ok ?? "OK",
        ),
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
      "form",
      { method: "dialog", className: "dialog-card" },
      h("h2", {}, title),
      area,
      h(
        "div",
        { className: "dialog-actions" },
        h(
          "button",
          { value: CANCELLED, className: "btn btn-primary" },
          t("閉じる", "Close"),
        ),
      ),
    ),
  );
  root.showModal();
  area.select();
}

export type MenuItem =
  { label: string; run: () => unknown; danger?: boolean } | null | false;

/** A button that survives re-rendering passes a stable key instead of itself. */
export type MenuOwner = HTMLElement | string;

let menuOwner: MenuOwner | undefined;
let ownerOfMenuOpenAtPress: MenuOwner | undefined;
let menuGeneration = 0;

const menuIsOpen = () => $("#menu").matches(":popover-open");

export const isMenuOpenFrom = (owner: MenuOwner) =>
  menuIsOpen() && menuOwner === owner;

export function closeMenu() {
  if (menuIsOpen()) $("#menu").hidePopover();
}

document.addEventListener(
  "pointerdown",
  () => {
    ownerOfMenuOpenAtPress = menuIsOpen() ? menuOwner : undefined;
  },
  { capture: true },
);

export function toggleMenu(
  anchor: HTMLElement,
  items: MenuItem[],
  owner: MenuOwner = anchor,
) {
  const wasOpenHere =
    ownerOfMenuOpenAtPress === owner || (menuIsOpen() && menuOwner === owner);
  ownerOfMenuOpenAtPress = undefined;
  if (wasOpenHere) closeMenu();
  else menu(anchor, items, owner);
}

export function menu(
  anchor: HTMLElement,
  items: MenuItem[],
  owner: MenuOwner = anchor,
) {
  const root = $("#menu");
  const generation = ++menuGeneration;
  closeMenu();
  menuOwner = owner;
  root.replaceChildren(
    ...items
      .filter((item) => item !== false)
      .map((item) =>
        item
          ? h(
              "button",
              {
                className: cx("menu-item", item.danger && "danger"),
                role: "menuitem",
                onpointerdown: (e: Event) => e.preventDefault(),
                onclick: () => {
                  void item.run();
                  if (
                    menuGeneration === generation &&
                    root.matches(":popover-open")
                  )
                    root.hidePopover();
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
    toast(
      t(
        `${what}に失敗しました: ${errorText(error)}`,
        `${what} failed: ${errorText(error)}`,
      ),
    );
  }
}

function legacyCopy(text: string): boolean {
  const host = document.querySelector("dialog[open]") ?? document.body;
  const area = Object.assign(document.createElement("textarea"), {
    value: text,
    readOnly: true,
  });
  Object.assign(area.style, {
    position: "fixed",
    left: "-9999px",
    top: "0",
    opacity: "0",
  });
  host.append(area);
  area.focus();
  area.select();
  area.setSelectionRange(0, text.length);
  let copied: boolean;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  } finally {
    area.remove();
  }
  return copied;
}

export async function writeClipboard(text: string): Promise<boolean> {
  const written = await navigator.clipboard?.writeText?.(text).then(
    () => true,
    () => false,
  );
  return written || legacyCopy(text);
}

export async function copyOrShow(
  text: string,
  { copied, title }: { copied: string; title: string },
) {
  if (await writeClipboard(text)) toast(copied);
  else showTextDialog(title, text);
}
