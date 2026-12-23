import type { RexControl } from "./rex";

export type Grid = { cols: number; rows: number };
export type BlockRef = { rex: RexControl; sessionId: string; blockId: string };

const FIT_DEBOUNCE_MS = 150;
const BACKGROUND_FIT_DEBOUNCE_MS = 400;
const MIN_BOX_PX = 50;

export class BlockFit {
  enabled: boolean;
  paused = false;
  suspended = false;
  background = false;
  reportedSize: Grid | null = null;
  #owned = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly block: BlockRef,
    enabled: boolean,
    private readonly measure: () => {
      grid: Grid;
      cellPx: { width: number; height: number };
    } | null,
    private readonly canResize?: () => boolean,
  ) {
    this.enabled = enabled;
  }

  forgetOwnership() {
    this.#owned = false;
  }

  // A pane no other client has sized (one the Mac hasn't shown yet) keeps
  // Rex's initial size, so it's fitted here even with fit off. Once another
  // client owns it, that client sizes it.
  #unclaimed = false;
  noteOwner(owner: string | null, self: string | null) {
    const unclaimed = owner === null || owner === self;
    if (this.#unclaimed === unclaimed) return;
    this.#unclaimed = unclaimed;
    if (!unclaimed) this.#owned = false;
    this.schedule();
  }

  get #active() {
    return this.enabled || this.#unclaimed;
  }

  schedule(immediate = false) {
    if (!this.#active) return;
    clearTimeout(this.#timer);
    if (immediate) {
      this.#timer = undefined;
      void this.#apply().catch(() => {});
      return;
    }
    const delay = this.background
      ? BACKGROUND_FIT_DEBOUNCE_MS
      : FIT_DEBOUNCE_MS;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.#apply().catch(() => {});
    }, delay);
  }

  cancel() {
    clearTimeout(this.#timer);
  }

  #shouldApply() {
    return this.#active && !this.paused && !this.suspended && !document.hidden;
  }

  async #apply() {
    if (!this.#shouldApply()) return;
    const measured = this.measure();
    if (!measured) return;
    const { grid, cellPx } = measured;
    const { rex, sessionId, blockId } = this.block;
    if (!this.#owned) {
      // With fit off, never take a pane from another client.
      const mode = this.enabled ? "take" : "request";
      await rex.call("session.own_block", {
        session_id: sessionId,
        block_ids: [blockId],
        mode,
      });
      this.#owned = true;
    }
    if (this.canResize && !this.canResize()) return;
    if (
      this.reportedSize?.cols === grid.cols &&
      this.reportedSize.rows === grid.rows
    )
      return;
    await rex.call("block.method", {
      session_id: sessionId,
      block_id: blockId,
      method: "resize",
      args: {
        columns: grid.cols,
        rows: grid.rows,
        cell_width_px: cellPx.width,
        cell_height_px: cellPx.height,
      },
    });
  }

  async release() {
    if (!this.#owned) return;
    this.#owned = false;
    const { rex, sessionId, blockId } = this.block;
    await rex
      .call("session.disown_block", {
        session_id: sessionId,
        block_ids: [blockId],
      })
      .catch(() => {});
  }

  pause(): boolean {
    if (!this.enabled || this.paused || this.suspended) return false;
    this.paused = true;
    this.cancel();
    void this.release();
    return true;
  }

  resume(): boolean {
    if (!this.paused) return false;
    this.paused = false;
    this.schedule();
    return true;
  }
}

export const boxIsUsable = (box: HTMLElement) =>
  box.clientWidth >= MIN_BOX_PX && box.clientHeight >= MIN_BOX_PX;
