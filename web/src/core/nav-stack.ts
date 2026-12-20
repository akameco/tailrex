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
  #pendingBack = false;
  #reopenTerminalOnPop = false;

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
    this.#pendingBack = false;
    this.#reopenTerminalOnPop = false;
    this.#currentView = initialView;
    this.onViewChange(initialView);
    if (!this.history || !this.isMobile()) return;
    this.history.replaceState({ rexView: "list" }, "");
    if (initialView === "terminal")
      this.history.pushState({ rexView: "terminal" }, "");
  }

  openTerminal() {
    if (this.#pendingBack) {
      this.#reopenTerminalOnPop = true;
      this.#currentView = "terminal";
      this.onViewChange("terminal");
      return;
    }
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
      this.#pendingBack = true;
      this.#reopenTerminalOnPop = false;
      this.history.back();
      return;
    }
    this.#setView("list");
  }

  handlePopState() {
    if (!this.isMobile()) return;
    const reopenTerminal = this.#reopenTerminalOnPop;
    this.#pendingBack = false;
    this.#reopenTerminalOnPop = false;
    if (reopenTerminal) {
      this.#currentView = "terminal";
      if (this.history && viewOf(this.history.state) !== "terminal") {
        this.history.pushState({ rexView: "terminal" }, "");
      }
      return;
    }
    this.#setView(
      viewOf(this.history?.state) === "terminal" ? "terminal" : "list",
    );
  }
}
