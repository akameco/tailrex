import { MobileNavStack, type NavView } from "../core/nav-stack";
import {
  computeListSwipeFrame,
  PANE_TRANSITION_EASING,
  settleDurationMs,
} from "../core/pane-transition";
import { $ } from "../dom";

const narrowScreen = matchMedia("(max-width: 900px)");
const touchScreen = matchMedia("(pointer: coarse)");
const reducedMotionQuery = matchMedia("(prefers-reduced-motion: reduce)");
const KEYBOARD_MIN_PX = 120;
const isEmbedded = window.top !== window;
const viewportListeners = new Set<() => void>();
const sidebarOpenListeners = new Set<() => void>();

let sidebarSwipeSeq = 0;
let sidebarSettleAnims: Animation[] = [];
let settleTargetOpen: boolean | null = null;

export const isTouchScreen = () => touchScreen.matches;
export const isNarrowScreen = () => narrowScreen.matches;
export const isMobileSidebarOpen = () =>
  narrowScreen.matches && $("#app").classList.contains("sidebar-open");
export const isSidebarVisible = () =>
  !narrowScreen.matches || $("#app").classList.contains("sidebar-open");
export const canSwipeToMobileList = () =>
  narrowScreen.matches && !$("#app").classList.contains("sidebar-open");

export function onSidebarOpen(listener: () => void): () => void {
  sidebarOpenListeners.add(listener);
  return () => sidebarOpenListeners.delete(listener);
}

export function onViewportChange(listener: () => void): () => void {
  viewportListeners.add(listener);
  return () => viewportListeners.delete(listener);
}

function clearSidebarSwipeStyles() {
  $("#app").classList.remove("is-swiping-sidebar");
  $("#main").style.transform = "";
  $("#sidebar").style.transform = "";
  $("#scrim").style.opacity = "";
}

function cancelSidebarSettle() {
  settleTargetOpen = null;
  const anims = sidebarSettleAnims.splice(0);
  for (const anim of anims) anim.cancel();
  clearSidebarSwipeStyles();
}

function applySidebarState(open: boolean) {
  if (sidebarSettleAnims.length > 0 && settleTargetOpen !== open) {
    cancelSidebarSettle();
  }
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

export function prepareSidebarForSwipe() {
  sidebarSwipeSeq++;
  cancelSidebarSettle();
  for (const listener of sidebarOpenListeners) listener();
}

export function setSidebarSwipeProgress(progress: number | null) {
  sidebarSwipeSeq++;
  cancelSidebarSettle();
  if (progress === null) {
    clearSidebarSwipeStyles();
    return;
  }
  const frame = computeListSwipeFrame(progress);
  $("#app").classList.add("is-swiping-sidebar");
  $("#main").style.transform = `translate3d(${frame.mainTranslatePct}%, 0, 0)`;
  $("#sidebar").style.transform =
    `translate3d(${frame.sidebarTranslatePct}%, 0, 0)`;
  $("#scrim").style.opacity = String(frame.scrimOpacity);
}

export function finishSidebarSwipe(listOpen: boolean, fromProgress: number) {
  const seq = ++sidebarSwipeSeq;
  cancelSidebarSettle();

  const from = computeListSwipeFrame(fromProgress);
  const to = computeListSwipeFrame(listOpen ? 1 : 0);

  if (listOpen && !isMobileSidebarOpen()) {
    $("#ime").blur();
    toggleSidebar(true);
    $("#app").classList.add("sidebar-open");
    if (narrowScreen.matches) {
      $("#sidebar").inert = false;
      $("#main").inert = true;
    }
  } else if (!listOpen && isMobileSidebarOpen()) {
    closeSidebarOnMobile();
  }

  const appEl = $("#app");
  const mainEl = $("#main");
  const sidebarEl = $("#sidebar");
  const scrimEl = $("#scrim");
  if (reducedMotionQuery.matches || typeof mainEl.animate !== "function") {
    clearSidebarSwipeStyles();
    return;
  }

  settleTargetOpen = listOpen;
  appEl.classList.add("is-swiping-sidebar");
  mainEl.style.transform = "";
  sidebarEl.style.transform = "";
  scrimEl.style.opacity = "";

  const duration = settleDurationMs(
    listOpen ? 1 - from.progress : from.progress,
  );
  const timing: KeyframeAnimationOptions = {
    duration,
    easing: PANE_TRANSITION_EASING,
    fill: "both",
  };
  const anims = [
    mainEl.animate(
      [
        { transform: `translate3d(${from.mainTranslatePct}%, 0, 0)` },
        { transform: `translate3d(${to.mainTranslatePct}%, 0, 0)` },
      ],
      timing,
    ),
    sidebarEl.animate(
      [
        { transform: `translate3d(${from.sidebarTranslatePct}%, 0, 0)` },
        { transform: `translate3d(${to.sidebarTranslatePct}%, 0, 0)` },
      ],
      timing,
    ),
    scrimEl.animate(
      [{ opacity: from.scrimOpacity }, { opacity: to.scrimOpacity }],
      timing,
    ),
  ];
  sidebarSettleAnims = anims;
  void Promise.all(anims.map((a) => a.finished.catch(() => {}))).then(() => {
    if (sidebarSettleAnims === anims) {
      sidebarSettleAnims = [];
      settleTargetOpen = null;
    }
    for (const a of anims) a.cancel();
    if (seq === sidebarSwipeSeq) clearSidebarSwipeStyles();
  });
}

const navStack = new MobileNavStack(
  isEmbedded ? null : history,
  () => narrowScreen.matches,
  (view: NavView) => applySidebarState(view === "list"),
);

export function toggleSidebar(
  open = !$("#app").classList.contains("sidebar-open"),
) {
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
  $("#app").addEventListener(
    "command",
    (e) =>
      (e as CommandEvent).command === "--toggle-sidebar" && toggleSidebar(),
  );
  $("#scrim").addEventListener("click", () => closeSidebarOnMobile());
  addEventListener("popstate", () => navStack.handlePopState());
  narrowScreen.addEventListener("change", () => {
    if (narrowScreen.matches)
      navStack.syncInitial(
        $("#app").classList.contains("sidebar-open") ? "list" : "terminal",
      );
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
  let lastWidth = -1;
  let lastHeight = -1;
  const fitToViewport = () => {
    const { width, height } = viewport;
    scrollTo(0, 0);
    if (width === lastWidth && height === lastHeight) return;
    lastWidth = width;
    lastHeight = height;
    heightWithoutKeyboard =
      width === heightWithoutKeyboard.width
        ? { width, height: Math.max(heightWithoutKeyboard.height, height) }
        : { width, height };
    document.documentElement.style.setProperty("--vvh", `${height}px`);
    for (const listener of viewportListeners) listener();
  };
  viewport.addEventListener("resize", fitToViewport);
  viewport.addEventListener("scroll", fitToViewport);
  fitToViewport();
}
