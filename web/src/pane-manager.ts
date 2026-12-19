import type { PaneTarget } from "./app";
import type { TerminalTheme } from "./core/theme";
import {
  MAX_CACHED_PANES,
  PANE_DIM_OPACITY,
  PANE_PARALLAX_RATIO,
  PANE_TRANSITION_EASING,
  PANE_TRANSITION_MS,
  adjacentBlockId,
  decideListSwipe,
  decideSwipe,
  paneKey,
  pickWarmTargets,
  rubberBandOffset,
  selectEvictions,
  settleDurationMs,
  type TransitionDirection,
} from "./core/pane-transition";
import type { SessionEntry } from "./store";

export type SwipeProgress = {
  fromBlockId: string;
  toBlockId: string | null;
  progress: number;
};

export type PaneView = {
  readonly sessionId: string;
  readonly blockId: string;
  readonly mounted: boolean;
  focused: boolean;
  setActive(active: boolean): void;
  prepareForShow(): void;
  waitForFirstFrame(timeoutMs: number): Promise<boolean>;
  setFontSize(px: number): void;
  setFontFamily?(family: string): void;
  setReflow(on: boolean): void;
  setFit(fit: boolean): void;
  pauseFit(): boolean;
  resumeFit(): boolean;
  poke(resumed: boolean): void;
  restartStream?(): void;
  onVisibility(hidden: boolean): void;
  refreshTheme?(theme: TerminalTheme): void;
  dispose(): void;
};

export type PaneManagerOptions = {
  getContainer: () => HTMLElement;
  getSessions: () => SessionEntry[];
  createView: (
    target: PaneTarget,
    container: HTMLElement,
    hooks: {
      active: boolean;
      onBackgroundColor: (color: string) => void;
    },
  ) => PaneView;
  onActiveChange: (view: PaneView | null) => void;
  onStatusReset?: () => void;
  onEmpty?: (container: HTMLElement) => void;
  onSwipeCommit?: (target: PaneTarget) => void;
  onSwipeProgress?: (state: SwipeProgress | null) => void;
  canSwipeToList?: () => boolean;
  onListSwipeStart?: () => void;
  onListSwipeProgress?: (progress: number | null) => void;
  onListSwipeEnd?: (commit: boolean, progress: number) => void;
  isImeFocused?: () => boolean;
  prefersReducedMotion?: () => boolean;
  maxCached?: number;
  firstFrameFastWaitMs?: number;
  firstFrameWaitMs?: number;
  warmDelayMs?: number;
  warmStaggerMs?: number;
};

type PaneEntry = {
  key: string;
  target: PaneTarget;
  slot: HTMLElement;
  content: HTMLElement;
  dim: HTMLElement;
  view: PaneView;
};

type SwipeState = {
  active: PaneEntry;
  prev: PaneEntry | null;
  next: PaneEntry | null;
  width: number;
  lastDx: number;
  canList: boolean;
  listActive: boolean;
};

const DEFAULT_FAST_WAIT_MS = 120;
const DEFAULT_FIRST_FRAME_WAIT_MS = 30_000;
const DEFAULT_WARM_DELAY_MS = 120;
const DEFAULT_WARM_STAGGER_MS = 60;

export class PaneManager {
  readonly #cache = new Map<string, PaneEntry>();
  readonly #maxCached: number;
  readonly #fastWaitMs: number;
  readonly #firstFrameWaitMs: number;
  readonly #warmDelayMs: number;
  readonly #warmStaggerMs: number;
  #activeEntry: PaneEntry | null = null;
  #emptyNode: HTMLElement | null = null;
  #switchSeq = 0;
  #warmTimers: ReturnType<typeof setTimeout>[] = [];
  #activeAnimations: Animation[] = [];
  #swipe: SwipeState | null = null;

  constructor(private readonly options: PaneManagerOptions) {
    this.#maxCached = options.maxCached ?? MAX_CACHED_PANES;
    this.#fastWaitMs = options.firstFrameFastWaitMs ?? DEFAULT_FAST_WAIT_MS;
    this.#firstFrameWaitMs = options.firstFrameWaitMs ?? DEFAULT_FIRST_FRAME_WAIT_MS;
    this.#warmDelayMs = options.warmDelayMs ?? DEFAULT_WARM_DELAY_MS;
    this.#warmStaggerMs = options.warmStaggerMs ?? DEFAULT_WARM_STAGGER_MS;
  }

  get activeView(): PaneView | null {
    return this.#activeEntry?.view ?? null;
  }

  get cachedCount(): number {
    return this.#cache.size;
  }

  hasCached(sessionId: string, blockId: string): boolean {
    return this.#cache.has(paneKey(sessionId, blockId));
  }

  async show(target: PaneTarget | null, { animate, direction }: { animate: boolean; direction: TransitionDirection }): Promise<void> {
    const seq = ++this.#switchSeq;
    this.#clearWarmTimers();
    this.#cancelActiveTransition();
    this.cancelSwipe();
    this.options.onSwipeProgress?.(null);

    const container = this.options.getContainer();
    if (!target) {
      if (this.#activeEntry) {
        this.#activeEntry.view.setActive(false);
        this.#hideSlot(this.#activeEntry.slot, this.#activeEntry.dim);
        this.#activeEntry = null;
      }
      this.options.onActiveChange(null);
      this.options.onStatusReset?.();
      this.#showEmpty(container);
      return;
    }

    this.#clearEmpty();
    const key = paneKey(target.sessionId, target.blockId);
    let entry = this.#cache.get(key);
    if (!entry) {
      entry = this.#createEntry(target, false);
      const protectedKeys = new Set<string>([key]);
      if (this.#activeEntry) protectedKeys.add(this.#activeEntry.key);
      this.#evictOverflow(protectedKeys);
    } else {
      entry.target = target;
      this.#touchLru(entry);
    }

    if (!entry.view.mounted) {
      const fastReady = await entry.view.waitForFirstFrame(this.#fastWaitMs);
      if (seq !== this.#switchSeq) return;
      if (!fastReady) {
        entry.view.setActive(true);
        await entry.view.waitForFirstFrame(this.#firstFrameWaitMs);
        if (seq !== this.#switchSeq) {
          if (this.#activeEntry !== entry) entry.view.setActive(false);
          return;
        }
      }
    }

    const prevEntry = this.#activeEntry;
    entry.view.prepareForShow();

    const reducedMotion = this.options.prefersReducedMotion?.() ?? false;
    const shouldAnimate = Boolean(animate && direction !== "none" && prevEntry && prevEntry !== entry && !reducedMotion);

    if (prevEntry && prevEntry !== entry) {
      prevEntry.view.setActive(false);
    }
    entry.view.setActive(true);
    entry.view.focused = this.options.isImeFocused?.() ?? false;
    this.#activeEntry = entry;
    this.options.onActiveChange(entry.view);
    this.#touchLru(entry);
    this.#evictOverflow(this.#protectedKeysFor(target));

    if (shouldAnimate && prevEntry) {
      await this.#animateTransition(prevEntry, entry, direction, seq);
    } else {
      if (prevEntry && prevEntry !== entry) this.#hideSlot(prevEntry.slot, prevEntry.dim);
      this.#showSlot(entry.slot, entry.dim);
    }

    if (seq === this.#switchSeq) this.#scheduleWarmSiblings(target);
  }

  beginSwipe(initialDx = 0): boolean {
    if (!this.#activeEntry) return false;
    const current = this.#activeEntry.target;
    const sessions = this.options.getSessions();
    const prevId = adjacentBlockId(current, sessions, -1);
    const nextId = adjacentBlockId(current, sessions, 1);
    const canList = !prevId && Boolean(this.options.canSwipeToList?.());
    if (!prevId && !nextId && !(canList && initialDx > 0)) return false;

    this.#clearWarmTimers();
    this.#cancelActiveTransition();
    this.cancelSwipe();

    const prev = prevId ? this.#ensureEntry({ ...current, blockId: prevId }, false) : null;
    const next = nextId ? this.#ensureEntry({ ...current, blockId: nextId }, false) : null;
    prev?.view.prepareForShow();
    next?.view.prepareForShow();
    this.#touchLru(this.#activeEntry);
    this.#evictOverflow(this.#protectedKeysFor(current));

    const width = Math.max(1, this.options.getContainer().clientWidth);
    this.#swipe = { active: this.#activeEntry, prev, next, width, lastDx: 0, canList, listActive: false };
    return true;
  }

  updateSwipe(dx: number): void {
    const s = this.#swipe;
    if (!s) return;
    s.lastDx = dx;
    const w = s.width;
    if (dx > 0 && !s.prev && s.canList) {
      if (!s.listActive) {
        s.listActive = true;
        if (s.next) this.#hideSlot(s.next.slot, s.next.dim);
        this.#showSlot(s.active.slot, s.active.dim);
        this.options.onSwipeProgress?.(null);
        this.options.onListSwipeStart?.();
      }
      const p = Math.min(1, Math.max(0, dx / w));
      this.options.onListSwipeProgress?.(p);
      return;
    }
    if (dx <= 0 && s.listActive) {
      s.listActive = false;
      this.options.onListSwipeProgress?.(null);
    }
    if (dx < 0) {
      if (s.prev) this.#hideSlot(s.prev.slot, s.prev.dim);
      if (s.next) {
        const p = Math.min(1, Math.max(0, -dx / w));
        this.#positionUnderlay(s.active, -PANE_PARALLAX_RATIO * 100 * p, PANE_DIM_OPACITY * p);
        this.#positionOverlay(s.next, (1 - p) * 100);
        this.options.onSwipeProgress?.({ fromBlockId: s.active.target.blockId, toBlockId: s.next.target.blockId, progress: p });
      } else {
        this.#positionRubberBand(s.active, rubberBandOffset(dx, w));
        this.options.onSwipeProgress?.({ fromBlockId: s.active.target.blockId, toBlockId: null, progress: 0 });
      }
      return;
    }
    if (dx > 0) {
      if (s.next) this.#hideSlot(s.next.slot, s.next.dim);
      if (s.prev) {
        const p = Math.min(1, Math.max(0, dx / w));
        this.#positionUnderlay(s.prev, -PANE_PARALLAX_RATIO * 100 * (1 - p), PANE_DIM_OPACITY * (1 - p));
        this.#positionOverlay(s.active, p * 100);
        this.options.onSwipeProgress?.({ fromBlockId: s.active.target.blockId, toBlockId: s.prev.target.blockId, progress: p });
      } else {
        this.#positionRubberBand(s.active, rubberBandOffset(dx, w));
        this.options.onSwipeProgress?.({ fromBlockId: s.active.target.blockId, toBlockId: null, progress: 0 });
      }
      return;
    }
    if (s.prev) this.#hideSlot(s.prev.slot, s.prev.dim);
    if (s.next) this.#hideSlot(s.next.slot, s.next.dim);
    this.#showSlot(s.active.slot, s.active.dim);
    this.options.onSwipeProgress?.({ fromBlockId: s.active.target.blockId, toBlockId: null, progress: 0 });
  }

  endSwipe(dx: number, velocityPxPerMs: number): void {
    const s = this.#swipe;
    if (!s) return;
    this.#swipe = null;
    if (s.listActive) {
      const p = Math.min(1, Math.max(0, dx / s.width));
      const commit = decideListSwipe(dx, velocityPxPerMs, s.width) === "list";
      this.options.onListSwipeEnd?.(commit, p);
      return;
    }
    this.options.onSwipeProgress?.(null);
    const decision = decideSwipe(dx, velocityPxPerMs, s.width, Boolean(s.prev), Boolean(s.next));

    if (decision === "next" && s.next) {
      const p = Math.min(1, Math.max(0, -dx / s.width));
      const duration = settleDurationMs(1 - p);
      const seq = ++this.#switchSeq;
      if (s.prev) this.#hideSlot(s.prev.slot, s.prev.dim);
      this.#commitSwipeTarget(s.active, s.next);
      void this.#settleSwipe(
        [
          {
            entry: s.active,
            fromX: `${-PANE_PARALLAX_RATIO * 100 * p}%`,
            toX: `${-PANE_PARALLAX_RATIO * 100}%`,
            fromDim: PANE_DIM_OPACITY * p,
            toDim: PANE_DIM_OPACITY,
            elevated: false,
            zIndex: "1",
          },
          {
            entry: s.next,
            fromX: `${(1 - p) * 100}%`,
            toX: "0%",
            fromDim: 0,
            toDim: 0,
            elevated: true,
            zIndex: "2",
          },
        ],
        duration,
        () => {
          if (seq !== this.#switchSeq) return;
          this.#hideSlot(s.active.slot, s.active.dim);
          this.#showSlot(s.next!.slot, s.next!.dim);
          this.#scheduleWarmSiblings(s.next!.target);
        },
      );
      return;
    }

    if (decision === "prev" && s.prev) {
      const p = Math.min(1, Math.max(0, dx / s.width));
      const duration = settleDurationMs(1 - p);
      const seq = ++this.#switchSeq;
      if (s.next) this.#hideSlot(s.next.slot, s.next.dim);
      this.#commitSwipeTarget(s.active, s.prev);
      void this.#settleSwipe(
        [
          {
            entry: s.prev,
            fromX: `${-PANE_PARALLAX_RATIO * 100 * (1 - p)}%`,
            toX: "0%",
            fromDim: PANE_DIM_OPACITY * (1 - p),
            toDim: 0,
            elevated: false,
            zIndex: "1",
          },
          {
            entry: s.active,
            fromX: `${p * 100}%`,
            toX: "100%",
            fromDim: 0,
            toDim: 0,
            elevated: true,
            zIndex: "2",
          },
        ],
        duration,
        () => {
          if (seq !== this.#switchSeq) return;
          this.#hideSlot(s.active.slot, s.active.dim);
          this.#showSlot(s.prev!.slot, s.prev!.dim);
          this.#scheduleWarmSiblings(s.prev!.target);
        },
      );
      return;
    }

    const seq = this.#switchSeq;
    if (dx < 0 && s.next) {
      const p = Math.min(1, Math.max(0, -dx / s.width));
      const duration = settleDurationMs(p);
      void this.#settleSwipe(
        [
          {
            entry: s.active,
            fromX: `${-PANE_PARALLAX_RATIO * 100 * p}%`,
            toX: "0%",
            fromDim: PANE_DIM_OPACITY * p,
            toDim: 0,
            elevated: false,
            zIndex: "1",
          },
          {
            entry: s.next,
            fromX: `${(1 - p) * 100}%`,
            toX: "100%",
            fromDim: 0,
            toDim: 0,
            elevated: true,
            zIndex: "2",
          },
        ],
        duration,
        () => {
          if (seq !== this.#switchSeq) return;
          this.#hideSlot(s.next!.slot, s.next!.dim);
          this.#showSlot(s.active.slot, s.active.dim);
        },
      );
      return;
    }

    if (dx > 0 && s.prev) {
      const p = Math.min(1, Math.max(0, dx / s.width));
      const duration = settleDurationMs(p);
      void this.#settleSwipe(
        [
          {
            entry: s.prev,
            fromX: `${-PANE_PARALLAX_RATIO * 100 * (1 - p)}%`,
            toX: `${-PANE_PARALLAX_RATIO * 100}%`,
            fromDim: PANE_DIM_OPACITY * (1 - p),
            toDim: PANE_DIM_OPACITY,
            elevated: false,
            zIndex: "1",
          },
          {
            entry: s.active,
            fromX: `${p * 100}%`,
            toX: "0%",
            fromDim: 0,
            toDim: 0,
            elevated: true,
            zIndex: "2",
          },
        ],
        duration,
        () => {
          if (seq !== this.#switchSeq) return;
          this.#hideSlot(s.prev!.slot, s.prev!.dim);
          this.#showSlot(s.active.slot, s.active.dim);
        },
      );
      return;
    }

    const offset = rubberBandOffset(dx, s.width);
    const duration = settleDurationMs(Math.min(1, Math.abs(dx) / s.width));
    void this.#settleSwipe(
      [
        {
          entry: s.active,
          fromX: `${offset}px`,
          toX: "0px",
          fromDim: 0,
          toDim: 0,
          elevated: false,
          zIndex: "1",
        },
      ],
      duration,
      () => {
        if (seq !== this.#switchSeq) return;
        this.#showSlot(s.active.slot, s.active.dim);
      },
    );
  }

  cancelSwipe(): void {
    const s = this.#swipe;
    if (!s) return;
    this.#swipe = null;
    if (s.listActive) this.options.onListSwipeProgress?.(null);
    this.options.onSwipeProgress?.(null);
    if (s.prev) this.#hideSlot(s.prev.slot, s.prev.dim);
    if (s.next) this.#hideSlot(s.next.slot, s.next.dim);
    this.#showSlot(s.active.slot, s.active.dim);
  }

  prune(aliveBlockIds: ReadonlySet<string>): void {
    for (const entry of [...this.#cache.values()]) {
      if (!aliveBlockIds.has(entry.target.blockId)) {
        this.#disposeEntry(entry);
      }
    }
  }

  evictBlock(sessionId: string, blockId: string): void {
    const entry = this.#cache.get(paneKey(sessionId, blockId));
    if (entry) this.#disposeEntry(entry);
  }

  setFontSize(px: number): void {
    for (const entry of this.#cache.values()) entry.view.setFontSize(px);
  }

  setFontFamily(family: string): void {
    for (const entry of this.#cache.values()) entry.view.setFontFamily?.(family);
  }

  setReflow(on: boolean): void {
    for (const entry of this.#cache.values()) entry.view.setReflow(on);
  }

  setFit(fit: boolean): void {
    for (const entry of this.#cache.values()) entry.view.setFit(fit);
  }

  pauseFit(): boolean {
    let changed = false;
    for (const entry of this.#cache.values()) {
      if (entry.view.pauseFit()) changed = true;
    }
    return changed;
  }

  resumeFit(): boolean {
    let changed = false;
    for (const entry of this.#cache.values()) {
      if (entry.view.resumeFit()) changed = true;
    }
    return changed;
  }

  poke(resumed: boolean): void {
    for (const entry of this.#cache.values()) entry.view.poke(resumed);
  }

  restartStreams(): void {
    for (const entry of this.#cache.values()) entry.view.restartStream?.();
  }

  onVisibility(hidden: boolean): void {
    if (hidden) this.#clearWarmTimers();
    else if (this.#activeEntry) this.#scheduleWarmSiblings(this.#activeEntry.target);
    for (const entry of this.#cache.values()) entry.view.onVisibility(hidden);
  }

  refreshTheme(theme: TerminalTheme): void {
    for (const entry of this.#cache.values()) entry.view.refreshTheme?.(theme);
  }

  disposeAll(): void {
    this.#switchSeq++;
    this.#clearWarmTimers();
    this.#cancelActiveTransition();
    this.#swipe = null;
    this.options.onSwipeProgress?.(null);
    this.#clearEmpty();
    for (const entry of [...this.#cache.values()]) {
      this.#disposeEntry(entry);
    }
    this.#activeEntry = null;
    this.options.onActiveChange(null);
  }

  #ensureEntry(target: PaneTarget, active: boolean): PaneEntry {
    const key = paneKey(target.sessionId, target.blockId);
    const existing = this.#cache.get(key);
    if (existing) {
      existing.target = target;
      return existing;
    }
    return this.#createEntry(target, active);
  }

  #createEntry(target: PaneTarget, active: boolean): PaneEntry {
    const slot = document.createElement("div");
    slot.className = "term-pane is-hidden";
    const content = document.createElement("div");
    content.className = "term-pane-content";
    const dim = document.createElement("div");
    dim.className = "term-pane-dim";
    dim.setAttribute?.("aria-hidden", "true");
    slot.append(content, dim);
    this.options.getContainer().append(slot);

    const view = this.options.createView(target, content, {
      active,
      onBackgroundColor: (color) => {
        slot.style.backgroundColor = color;
      },
    });
    const entry: PaneEntry = {
      key: paneKey(target.sessionId, target.blockId),
      target,
      slot,
      content,
      dim,
      view,
    };
    this.#cache.set(entry.key, entry);
    return entry;
  }

  #touchLru(entry: PaneEntry): void {
    this.#cache.delete(entry.key);
    this.#cache.set(entry.key, entry);
  }

  #protectedKeysFor(target: PaneTarget): Set<string> {
    const keys = new Set<string>([paneKey(target.sessionId, target.blockId)]);
    for (const sibling of pickWarmTargets(target, this.options.getSessions(), this.#maxCached)) {
      keys.add(paneKey(sibling.sessionId, sibling.blockId));
    }
    return keys;
  }

  #evictOverflow(protectedKeys: ReadonlySet<string>): void {
    const evictKeys = selectEvictions([...this.#cache.keys()], protectedKeys, this.#maxCached);
    for (const key of evictKeys) {
      const entry = this.#cache.get(key);
      if (entry) this.#disposeEntry(entry);
    }
  }

  #disposeEntry(entry: PaneEntry): void {
    this.#cache.delete(entry.key);
    if (this.#activeEntry === entry) this.#activeEntry = null;
    if (this.#swipe && (this.#swipe.active === entry || this.#swipe.prev === entry || this.#swipe.next === entry)) {
      this.#swipe = null;
    }
    entry.view.dispose();
    entry.slot.remove();
  }

  #commitSwipeTarget(prev: PaneEntry, next: PaneEntry): void {
    prev.view.setActive(false);
    next.view.setActive(true);
    next.view.focused = this.options.isImeFocused?.() ?? false;
    this.#activeEntry = next;
    this.options.onActiveChange(next.view);
    this.#touchLru(next);
    this.#evictOverflow(this.#protectedKeysFor(next.target));
    this.options.onSwipeCommit?.(next.target);
  }

  #scheduleWarmSiblings(target: PaneTarget): void {
    this.#clearWarmTimers();
    const candidates = pickWarmTargets(target, this.options.getSessions(), this.#maxCached).filter(
      (candidate) => !this.#cache.has(paneKey(candidate.sessionId, candidate.blockId)),
    );
    if (!candidates.length) return;
    const seq = this.#switchSeq;
    const initial = setTimeout(() => {
      for (const [index, candidate] of candidates.entries()) {
        const timer = setTimeout(() => {
          if (seq !== this.#switchSeq) return;
          const key = paneKey(candidate.sessionId, candidate.blockId);
          if (this.#cache.has(key)) return;
          this.#createEntry(candidate, false);
          if (this.#activeEntry) this.#touchLru(this.#activeEntry);
          this.#evictOverflow(this.#protectedKeysFor(target));
        }, index * this.#warmStaggerMs);
        this.#warmTimers.push(timer);
      }
    }, this.#warmDelayMs);
    this.#warmTimers.push(initial);
  }

  #clearWarmTimers(): void {
    for (const timer of this.#warmTimers) clearTimeout(timer);
    this.#warmTimers = [];
  }

  #showEmpty(container: HTMLElement): void {
    this.#clearEmpty();
    const el = document.createElement("div");
    el.className = "empty";
    this.options.onEmpty?.(el);
    container.append(el);
    this.#emptyNode = el;
  }

  #clearEmpty(): void {
    this.#emptyNode?.remove();
    this.#emptyNode = null;
  }

  #hideSlot(slot: HTMLElement, dim: HTMLElement): void {
    slot.classList.add("is-hidden");
    slot.classList.remove("is-elevated");
    slot.style.transform = "";
    slot.style.zIndex = "";
    slot.style.willChange = "";
    dim.style.opacity = "";
    dim.style.willChange = "";
  }

  #showSlot(slot: HTMLElement, dim: HTMLElement): void {
    slot.classList.remove("is-hidden", "is-elevated");
    slot.style.transform = "";
    slot.style.zIndex = "";
    slot.style.willChange = "";
    dim.style.opacity = "";
    dim.style.willChange = "";
  }

  #positionUnderlay(entry: PaneEntry, translatePct: number, dimOpacity: number): void {
    entry.slot.classList.remove("is-hidden", "is-elevated");
    entry.slot.style.zIndex = "1";
    entry.slot.style.transform = `translate3d(${translatePct}%, 0, 0)`;
    entry.dim.style.opacity = String(dimOpacity);
  }

  #positionOverlay(entry: PaneEntry, translatePct: number): void {
    entry.slot.classList.remove("is-hidden");
    entry.slot.classList.add("is-elevated");
    entry.slot.style.zIndex = "2";
    entry.slot.style.transform = `translate3d(${translatePct}%, 0, 0)`;
    entry.dim.style.opacity = "0";
  }

  #positionRubberBand(entry: PaneEntry, offsetPx: number): void {
    entry.slot.classList.remove("is-hidden", "is-elevated");
    entry.slot.style.zIndex = "1";
    entry.slot.style.transform = `translate3d(${offsetPx}px, 0, 0)`;
    entry.dim.style.opacity = "0";
  }

  async #animateTransition(
    prevEntry: PaneEntry,
    nextEntry: PaneEntry,
    direction: TransitionDirection,
    seq: number,
  ): Promise<void> {
    if (typeof nextEntry.slot.animate !== "function") {
      this.#hideSlot(prevEntry.slot, prevEntry.dim);
      this.#showSlot(nextEntry.slot, nextEntry.dim);
      return;
    }

    const forward = direction !== "backward";
    const underlay = forward ? prevEntry : nextEntry;
    const overlay = forward ? nextEntry : prevEntry;
    const underFrom = forward ? "0%" : `${-PANE_PARALLAX_RATIO * 100}%`;
    const underTo = forward ? `${-PANE_PARALLAX_RATIO * 100}%` : "0%";
    const dimFrom = forward ? 0 : PANE_DIM_OPACITY;
    const dimTo = forward ? PANE_DIM_OPACITY : 0;
    const overFrom = forward ? "100%" : "0%";
    const overTo = forward ? "0%" : "100%";

    underlay.slot.classList.remove("is-hidden", "is-elevated");
    overlay.slot.classList.remove("is-hidden");
    overlay.slot.classList.add("is-elevated");
    underlay.slot.style.zIndex = "1";
    overlay.slot.style.zIndex = "2";
    underlay.slot.style.willChange = "transform";
    overlay.slot.style.willChange = "transform";
    underlay.dim.style.willChange = "opacity";
    overlay.dim.style.opacity = "0";

    const timing: KeyframeAnimationOptions = {
      duration: PANE_TRANSITION_MS,
      easing: PANE_TRANSITION_EASING,
      fill: "both",
    };

    const anims = [
      underlay.slot.animate(
        [{ transform: `translate3d(${underFrom}, 0, 0)` }, { transform: `translate3d(${underTo}, 0, 0)` }],
        timing,
      ),
      underlay.dim.animate([{ opacity: dimFrom }, { opacity: dimTo }], timing),
      overlay.slot.animate(
        [{ transform: `translate3d(${overFrom}, 0, 0)` }, { transform: `translate3d(${overTo}, 0, 0)` }],
        timing,
      ),
    ];
    this.#activeAnimations = anims;
    await Promise.all(anims.map((a) => a.finished.catch(() => {})));
    if (this.#activeAnimations === anims) this.#activeAnimations = [];
    for (const a of anims) a.cancel();
    if (seq !== this.#switchSeq) return;
    this.#hideSlot(prevEntry.slot, prevEntry.dim);
    this.#showSlot(nextEntry.slot, nextEntry.dim);
  }

  async #settleSwipe(
    tracks: Array<{
      entry: PaneEntry;
      fromX: string;
      toX: string;
      fromDim: number;
      toDim: number;
      elevated: boolean;
      zIndex: string;
    }>,
    durationMs: number,
    onDone: () => void,
  ): Promise<void> {
    const canAnimate = !this.options.prefersReducedMotion?.() && tracks.every((t) => typeof t.entry.slot.animate === "function");
    if (!canAnimate) {
      onDone();
      return;
    }

    const timing: KeyframeAnimationOptions = {
      duration: durationMs,
      easing: PANE_TRANSITION_EASING,
      fill: "both",
    };
    const anims: Animation[] = [];
    for (const track of tracks) {
      track.entry.slot.classList.remove("is-hidden");
      track.entry.slot.classList.toggle("is-elevated", track.elevated);
      track.entry.slot.style.zIndex = track.zIndex;
      track.entry.slot.style.willChange = "transform";
      anims.push(
        track.entry.slot.animate(
          [{ transform: `translate3d(${track.fromX}, 0, 0)` }, { transform: `translate3d(${track.toX}, 0, 0)` }],
          timing,
        ),
      );
      if (track.fromDim !== track.toDim) {
        track.entry.dim.style.willChange = "opacity";
        anims.push(track.entry.dim.animate([{ opacity: track.fromDim }, { opacity: track.toDim }], timing));
      } else {
        track.entry.dim.style.opacity = String(track.toDim);
      }
    }
    this.#activeAnimations = anims;
    await Promise.all(anims.map((a) => a.finished.catch(() => {})));
    if (this.#activeAnimations === anims) this.#activeAnimations = [];
    for (const a of anims) a.cancel();
    onDone();
  }

  #cancelActiveTransition(): void {
    const anims = this.#activeAnimations.splice(0);
    for (const anim of anims) anim.cancel();
    for (const entry of this.#cache.values()) {
      if (entry === this.#activeEntry) this.#showSlot(entry.slot, entry.dim);
      else this.#hideSlot(entry.slot, entry.dim);
    }
  }
}
