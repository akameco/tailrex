// The UI speaks Japanese to Japanese browsers and English to everyone else.
// Override with localStorage "rex-web.lang" = "ja" | "en".
const pref = typeof localStorage !== "undefined" ? localStorage.getItem("rex-web.lang") : null;
export const lang: "ja" | "en" =
  pref === "ja" || pref === "en" ? pref : (navigator.languages?.[0] ?? navigator.language ?? "").toLowerCase().startsWith("ja") ? "ja" : "en";

export const t = (ja: string, en: string) => (lang === "ja" ? ja : en);

// index.html is written in Japanese; elements carry their English in
// data-en (text), data-en-label (aria-label and title) and
// data-en-placeholder.
export function localizeDocument(root: ParentNode = document) {
  document.documentElement.lang = lang;
  if (lang === "ja") return;
  for (const el of root.querySelectorAll<HTMLElement>("[data-en]")) el.textContent = el.dataset.en!;
  for (const el of root.querySelectorAll<HTMLElement>("[data-en-label]")) {
    el.setAttribute("aria-label", el.dataset.enLabel!);
    if (el.title) el.title = el.dataset.enLabel!;
  }
  for (const el of root.querySelectorAll<HTMLInputElement>("[data-en-placeholder]")) el.placeholder = el.dataset.enPlaceholder!;
}
