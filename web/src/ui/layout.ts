import { $ } from "../dom";

const narrowScreen = matchMedia("(max-width: 900px)");
const touchScreen = matchMedia("(pointer: coarse)");
const KEYBOARD_MIN_PX = 120;

export function toggleSidebar(open = !$("#app").classList.contains("sidebar-open")) {
  $("#app").classList.toggle("sidebar-open", open);
}

export function closeSidebarOnMobile() {
  if (narrowScreen.matches) toggleSidebar(false);
}

export function setUpSidebar() {
  $("#app").addEventListener("command", (e) => (e as CommandEvent).command === "--toggle-sidebar" && toggleSidebar());
  $("#scrim").addEventListener("click", () => toggleSidebar(false));
  if (!narrowScreen.matches) toggleSidebar(true);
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
  };
  viewport.addEventListener("resize", fitToViewport);
  viewport.addEventListener("scroll", fitToViewport);
  fitToViewport();
}
