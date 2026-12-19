export type NavView = "list" | "terminal";

export type HistoryLike = {
  readonly state: unknown;
  pushState(data: unknown, unused: string): void;
  replaceState(data: unknown, unused: string): void;
  back(): void;
};

function viewOf(state: unknown): NavView | null {
  const value = (state as { rexView?: unknown } | null)?.rexView;
  return value === "list" || value === "terminal" ? value : null;
}

export class MobileNavStack {
  #currentView: NavView | null = null;

  constructor(
    private readonly history: HistoryLike | null,
    private readonly isMobile: () => boolean,
    private readonly onViewChange: (view: NavView) => void,
  ) {}

  #setView(view: NavView) {
    if (this.#currentView === view) return;
    this.#currentView = view;
    this.onViewChange(view);
  }

  syncInitial(initialView: NavView) {
    this.#currentView = initialView;
    this.onViewChange(initialView);
    if (!this.history || !this.isMobile()) return;
    this.history.replaceState({ rexView: "list" }, "");
    if (initialView === "terminal")
      this.history.pushState({ rexView: "terminal" }, "");
  }

  openTerminal() {
    this.#setView("terminal");
    if (
      this.history &&
      this.isMobile() &&
      viewOf(this.history.state) !== "terminal"
    ) {
      this.history.pushState({ rexView: "terminal" }, "");
    }
  }

  openList() {
    if (
      this.history &&
      this.isMobile() &&
      viewOf(this.history.state) === "terminal"
    ) {
      this.history.back();
      return;
    }
    this.#setView("list");
  }

  handlePopState() {
    if (!this.isMobile()) return;
    this.#setView(
      viewOf(this.history?.state) === "terminal" ? "terminal" : "list",
    );
  }
}
