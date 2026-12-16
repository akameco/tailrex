import { MobileNavStack, type NavView } from "../core/nav-stack";
import { $ } from "../dom";

const narrowScreen = matchMedia("(max-width: 900px)");
const touchScreen = matchMedia("(pointer: coarse)");
const KEYBOARD_MIN_PX = 120;
const isEmbedded = window.top !== window;
const viewportListeners = new Set<() => void>();
const sidebarOpenListeners = new Set<() => void>();

export const isTouchScreen = () => touchScreen.matches;
export const isMobileSidebarOpen = () => narrowScreen.matches && $("#app").classList.contains("sidebar-open");
export const isSidebarVisible = () => !narrowScreen.matches || $("#app").classList.contains("sidebar-open");

export function onSidebarOpen(listener: () => void): () => void {
  sidebarOpenListeners.add(listener);
  return () => sidebarOpenListeners.delete(listener);
}

export function onViewportChange(listener: () => void): () => void {
  viewportListeners.add(listener);
  return () => viewportListeners.delete(listener);
}

function applySidebarState(open: boolean) {
  $("#app").classList.toggle("sidebar-open", open);
  if (narrowScreen.matches) {
    $("#sidebar").inert = !open;
    $("#main").inert = open;
  } else {
    $("#sidebar").inert = false;
    $("#main").inert = false;
  }
  if (open) {
    for (const listener of sidebarOpenListeners) listener();
  }
}

const navStack = new MobileNavStack(
  isEmbedded ? null : history,
  () => narrowScreen.matches,
  (view: NavView) => applySidebarState(view === "list"),
);

export function toggleSidebar(open = !$("#app").classList.contains("sidebar-open")) {
  if (narrowScreen.matches) {
    if (open) navStack.openList();
    else navStack.openTerminal();
    return;
  }
  applySidebarState(open);
}

export function closeSidebarOnMobile() {
  if (narrowScreen.matches) navStack.openTerminal();
}

export function setUpSidebar() {
  $("#app").addEventListener("command", (e) => (e as CommandEvent).command === "--toggle-sidebar" && toggleSidebar());
  $("#scrim").addEventListener("click", () => closeSidebarOnMobile());
  addEventListener("popstate", () => navStack.handlePopState());
  narrowScreen.addEventListener("change", () => {
    if (narrowScreen.matches) navStack.syncInitial($("#app").classList.contains("sidebar-open") ? "list" : "terminal");
    else applySidebarState(true);
  });
  if (narrowScreen.matches) navStack.syncInitial("terminal");
  else applySidebarState(true);
}

let heightWithoutKeyboard = { width: 0, height: 0 };

export function keyboardVisible(): boolean {
  if (document.activeElement !== $("#ime")) return false;
  const viewport = visualViewport;
  if (!viewport || !touchScreen.matches) return true;
  return viewport.height < heightWithoutKeyboard.height - KEYBOARD_MIN_PX;
}

export function followVisualViewport() {
  const viewport = visualViewport;
  if (!viewport) return;
  const fitToViewport = () => {
    heightWithoutKeyboard =
      viewport.width === heightWithoutKeyboard.width
        ? { width: viewport.width, height: Math.max(heightWithoutKeyboard.height, viewport.height) }
        : { width: viewport.width, height: viewport.height };
    document.documentElement.style.setProperty("--vvh", `${viewport.height}px`);
    scrollTo(0, 0);
    for (const listener of viewportListeners) listener();
  };
  viewport.addEventListener("resize", fitToViewport);
  viewport.addEventListener("scroll", fitToViewport);
  fitToViewport();
}
