type Lang = "ja" | "en";

const isLang = (value: unknown): value is Lang => value === "ja" || value === "en";

function chosenLang(): Lang {
  const override = globalThis.localStorage?.getItem("rex-web.lang");
  if (isLang(override)) return override;
  const browser = (navigator.languages?.[0] ?? navigator.language ?? "").toLowerCase();
  return browser.startsWith("ja") ? "ja" : "en";
}

export const lang = chosenLang();

export const t = (ja: string, en: string) => (lang === "ja" ? ja : en);

export function localizeDocument(root: ParentNode = document) {
  document.documentElement.lang = lang;
  if (lang === "ja") return;
  for (const el of root.querySelectorAll<HTMLElement>("[data-en]")) el.textContent = el.dataset.en!;
  for (const el of root.querySelectorAll<HTMLElement>("[data-en-label]")) {
    el.ariaLabel = el.dataset.enLabel!;
    if (el.title) el.title = el.dataset.enLabel!;
  }
  for (const el of root.querySelectorAll<HTMLInputElement>("[data-en-placeholder]")) el.placeholder = el.dataset.enPlaceholder!;
}
