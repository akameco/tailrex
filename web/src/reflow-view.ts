import type { Grid } from "./block-fit";
import { VtTerminal, type Frame } from "./vt";

const REBUILD_EVERY_MS = 150;

export class ReflowView {
  linesFromBottom = 0;
  #copy: Promise<VtTerminal> | null = null;
  #copyReady: VtTerminal | null = null;
  #lastBuiltAt = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #disposed = false;

  constructor(private readonly module: WebAssembly.Module) {}

  rebuildNow() {
    this.#lastBuiltAt = 0;
  }

  scroll(lines: number) {
    this.linesFromBottom = Math.max(0, this.linesFromBottom - lines);
    this.rebuildNow();
  }

  toBottom() {
    this.linesFromBottom = 0;
    this.rebuildNow();
  }

  whenDue(redraw: () => void): boolean {
    const wait = this.#lastBuiltAt + REBUILD_EVERY_MS - performance.now();
    if (wait <= 0) return true;
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined;
      redraw();
    }, wait);
    return false;
  }

  async build(source: VtTerminal, grid: Grid): Promise<Frame | null> {
    if (this.#disposed) return null;
    this.#lastBuiltAt = performance.now();
    this.#copy ??= VtTerminal.create(this.module);
    const copy = await this.#copy;
    if (this.#disposed) {
      copy.dispose();
      return null;
    }
    this.#copyReady = copy;
    copy.initBlank(grid.cols, grid.rows);
    copy.write(source.formatVt());
    copy.scrollToBottom();
    this.linesFromBottom = Math.min(this.linesFromBottom, copy.scrollbackRows());
    copy.scroll(-this.linesFromBottom);
    const frame = copy.render();
    const sourceColors = source.render();
    if (frame && sourceColors) Object.assign(frame, { bg: sourceColors.bg, fg: sourceColors.fg });
    return frame;
  }

  dispose() {
    this.#disposed = true;
    clearTimeout(this.#timer);
    this.#copyReady?.dispose();
    this.#copyReady = null;
  }
}
