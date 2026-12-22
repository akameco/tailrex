import {
  DEFAULT_THEME,
  isSameTheme,
  normalizeTheme,
  type TerminalTheme,
} from "./core/theme";
import { readJson, writeJson } from "./settings";

const THEME_LOAD_TIMEOUT_MS = 500;
const THEME_FETCH_TIMEOUT_MS = 5_000;

let serverTheme: TerminalTheme | null = null;
let learnedTheme: TerminalTheme | null = readJson(
  "theme",
  (v): v is TerminalTheme => normalizeTheme(v) !== null,
);
if (learnedTheme) learnedTheme = normalizeTheme(learnedTheme);

let activeLoad: Promise<TerminalTheme> | null = null;
let initialLoad: Promise<void> | null = null;
const listeners = new Set<(theme: TerminalTheme) => void>();

export function getPreferredTheme(): TerminalTheme {
  return serverTheme ?? learnedTheme ?? DEFAULT_THEME;
}

export function onThemeChange(
  listener: (theme: TerminalTheme) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notifyListeners(theme: TerminalTheme) {
  for (const listener of listeners) listener(theme);
}

export function rememberLiveTheme(theme: TerminalTheme) {
  const normalized = normalizeTheme(theme);
  if (!normalized) return;
  const prevPreferred = getPreferredTheme();
  if (!isSameTheme(learnedTheme, normalized)) {
    learnedTheme = normalized;
    if (typeof globalThis.localStorage !== "undefined") {
      writeJson("theme", normalized);
    }
  }
  if (serverTheme !== null && !isSameTheme(serverTheme, normalized)) {
    serverTheme = normalized;
  }
  if (!isSameTheme(prevPreferred, normalized)) {
    notifyListeners(normalized);
  }
}

async function refreshServerTheme(): Promise<void> {
  const response = await fetch("./api/theme", {
    cache: "no-store",
    signal: AbortSignal.timeout(THEME_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) return;
  const data = (await response.json()) as { theme?: unknown };
  const next = normalizeTheme(data?.theme);
  if (next && !isSameTheme(serverTheme, next)) {
    serverTheme = next;
    notifyListeners(next);
  }
}

export function loadTheme(): Promise<TerminalTheme> {
  if (activeLoad) return activeLoad;
  const run = (async () => {
    await refreshServerTheme().catch(() => {});
    return getPreferredTheme();
  })().finally(() => {
    if (activeLoad === run) activeLoad = null;
  });
  activeLoad = run;
  initialLoad ??= run.then(() => {});
  return run;
}

export async function whenThemeLoaded(): Promise<void> {
  const pending = initialLoad ?? loadTheme().then(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      pending,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, THEME_LOAD_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
