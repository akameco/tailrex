type Lang = "ja" | "en";
export type LanguageSetting = "auto" | Lang;

const LANG_KEY = "tailrex.lang";
const isLang = (value: unknown): value is Lang =>
  value === "ja" || value === "en";

export function languageSetting(): LanguageSetting {
  const override = globalThis.localStorage?.getItem(LANG_KEY);
  return isLang(override) ? override : "auto";
}

export function setLanguageSetting(value: LanguageSetting) {
  if (value === "auto") globalThis.localStorage?.removeItem(LANG_KEY);
  else globalThis.localStorage?.setItem(LANG_KEY, value);
}

function chosenLang(): Lang {
  const override = languageSetting();
  if (override !== "auto") return override;
  const browser = (
    navigator.languages?.[0] ??
    navigator.language ??
    ""
  ).toLowerCase();
  return browser.startsWith("ja") ? "ja" : "en";
}

export const lang = chosenLang();

export const t = (ja: string, en: string) => (lang === "ja" ? ja : en);

export function localizeDocument(root: ParentNode = document) {
  document.documentElement.lang = lang;
  if (lang === "ja") return;
  for (const el of root.querySelectorAll<HTMLElement>("[data-en]"))
    el.textContent = el.dataset.en!;
  for (const el of root.querySelectorAll<HTMLElement>("[data-en-label]")) {
    el.ariaLabel = el.dataset.enLabel!;
    if (el.title) el.title = el.dataset.enLabel!;
  }
  for (const el of root.querySelectorAll<HTMLInputElement>(
    "[data-en-placeholder]",
  ))
    el.placeholder = el.dataset.enPlaceholder!;
}
