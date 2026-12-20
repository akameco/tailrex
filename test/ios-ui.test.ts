import { describe, expect, test } from "bun:test";
import {
  isKeybarExpanded,
  keyboardWasDismissed,
} from "../web/src/core/keybar-state";
import {
  MobileNavStack,
  type HistoryLike,
  type NavView,
} from "../web/src/core/nav-stack";
import { computeContainerScrollLeft } from "../web/src/core/pill-scroll";
import {
  filterListedPanes,
  filterSessions,
  hasAttentionStatus,
  matchesQuery,
} from "../web/src/core/sidebar-filter";
import type { ListedPane } from "../web/src/core/status-list";
import type { ProgramStatus, SessionEntry } from "../web/src/store";

describe("sidebar filter", () => {
  test("hasAttentionStatus detects blocked and error panes", () => {
    expect(
      hasAttentionStatus([{ status: "working" }, { status: "done" }]),
    ).toBe(false);
    expect(
      hasAttentionStatus([{ status: "working" }, { status: "blocked" }]),
    ).toBe(true);
    expect(hasAttentionStatus([{ status: "error" }])).toBe(true);
  });

  test("matchesQuery performs case-insensitive substring matching", () => {
    expect(matchesQuery("  ", ["alpha"])).toBe(true);
    expect(matchesQuery("CLAUDE", ["Running Claude Code"])).toBe(true);
    expect(matchesQuery("codex", ["Claude Code", undefined])).toBe(false);
  });

  test("filterSessions keeps matching sessions or matching windows", () => {
    const sessions: SessionEntry[] = [
      {
        session_id: "s1",
        label: "backend",
        view: {
          revision: 1,
          session_id: "s1",
          label: "backend",
          windows: [
            {
              window_id: "w1",
              label: "api",
              layers: [
                { layer_id: "l1", kind: "tiled", blocks: [{ block_id: "b1" }] },
              ],
            },
            {
              window_id: "w2",
              label: "db",
              layers: [
                { layer_id: "l2", kind: "tiled", blocks: [{ block_id: "b2" }] },
              ],
            },
          ],
        },
      },
      {
        session_id: "s2",
        label: "mobile",
        view: {
          revision: 1,
          session_id: "s2",
          label: "mobile",
          windows: [
            {
              window_id: "w3",
              label: "ios",
              layers: [
                { layer_id: "l3", kind: "tiled", blocks: [{ block_id: "b3" }] },
              ],
            },
          ],
        },
      },
    ];
    const titles = new Map([["b2", "postgres"]]);
    const statuses = new Map<string, ProgramStatus>([
      ["b1", { status: "blocked", app: "claude-code", msg: "Run tests?" }],
    ]);

    const bySession = filterSessions(
      sessions,
      "back",
      (id) => titles.get(id),
      (id) => statuses.get(id),
    );
    expect(bySession.map((entry) => entry.session.session_id)).toEqual(["s1"]);
    expect(bySession[0]?.windows).toHaveLength(2);
    expect(bySession[0]?.matchedSession).toBe(true);

    const byMessage = filterSessions(
      sessions,
      "run tests",
      (id) => titles.get(id),
      (id) => statuses.get(id),
    );
    expect(
      byMessage.map((entry) => entry.windows.map((w) => w.window_id)),
    ).toEqual([["w1"]]);
    expect(byMessage[0]?.matchedSession).toBe(false);
  });

  test("filterListedPanes filters by session, title, app, or message", () => {
    const panes: ListedPane[] = [
      {
        sessionId: "s1",
        sessionLabel: "work",
        windowId: "w1",
        blockId: "b1",
        title: "claude",
        status: { status: "blocked", app: "claude-code", msg: "Allow bash?" },
      },
      {
        sessionId: "s2",
        sessionLabel: "infra",
        windowId: "w2",
        blockId: "b2",
        title: "logs",
        status: { status: "working", app: "kubectl" },
      },
    ];
    expect(filterListedPanes(panes, "bash").map((p) => p.blockId)).toEqual([
      "b1",
    ]);
    expect(filterListedPanes(panes, "infra").map((p) => p.blockId)).toEqual([
      "b2",
    ]);
    expect(filterListedPanes(panes, "").map((p) => p.blockId)).toEqual([
      "b1",
      "b2",
    ]);
  });
});

class FakeHistory implements HistoryLike {
  entries: unknown[] = [null];
  index = 0;
  onPop?: () => void;

  get state(): unknown {
    return this.entries[this.index];
  }

  pushState(data: unknown) {
    this.entries = this.entries.slice(0, this.index + 1);
    this.entries.push(data);
    this.index = this.entries.length - 1;
  }

  replaceState(data: unknown) {
    this.entries[this.index] = data;
  }

  back() {
    if (this.index === 0) return;
    this.index -= 1;
    this.onPop?.();
  }
}

describe("MobileNavStack", () => {
  test("syncs initial terminal state on mobile and navigates back to list via history", () => {
    const history = new FakeHistory();
    const views: NavView[] = [];
    const stack = new MobileNavStack(
      history,
      () => true,
      (view) => views.push(view),
    );
    history.onPop = () => stack.handlePopState();

    stack.syncInitial("terminal");
    expect(views).toEqual(["terminal"]);
    expect(history.entries).toEqual([
      { rexView: "list" },
      { rexView: "terminal" },
    ]);

    stack.openList();
    expect(views).toEqual(["terminal", "list"]);
    expect(history.index).toBe(0);

    stack.openTerminal();
    stack.openTerminal();
    expect(views).toEqual(["terminal", "list", "terminal"]);
    expect(history.entries).toEqual([
      { rexView: "list" },
      { rexView: "terminal" },
    ]);
  });

  test("switches views directly without touching history when history is null or desktop", () => {
    const views: NavView[] = [];
    const embedded = new MobileNavStack(
      null,
      () => true,
      (view) => views.push(view),
    );
    embedded.syncInitial("terminal");
    embedded.openList();
    embedded.openTerminal();
    expect(views).toEqual(["terminal", "list", "terminal"]);

    const history = new FakeHistory();
    const desktop = new MobileNavStack(
      history,
      () => false,
      (view) => views.push(view),
    );
    desktop.syncInitial("list");
    desktop.handlePopState();
    expect(history.entries).toEqual([null]);
  });

  test("keeps terminal active if openTerminal runs before pending history.back() popstate", () => {
    const history = new FakeHistory();
    const views: NavView[] = [];
    const stack = new MobileNavStack(
      history,
      () => true,
      (view) => views.push(view),
    );

    stack.syncInitial("terminal");
    stack.openList();
    expect(history.index).toBe(0);

    stack.openTerminal();
    expect(views).toEqual(["terminal", "terminal"]);

    stack.handlePopState();
    expect(views).toEqual(["terminal", "terminal"]);
    expect(history.state).toEqual({ rexView: "terminal" });
  });
});

describe("isKeybarExpanded", () => {
  test("collapses to one row unless IME composition or active keyboard input is open", () => {
    expect(
      isKeybarExpanded({
        imeFocused: false,
        composing: false,
        keyboardOpen: false,
        touchScreen: true,
      }),
    ).toBe(false);
    expect(
      isKeybarExpanded({
        imeFocused: true,
        composing: false,
        keyboardOpen: false,
        touchScreen: true,
      }),
    ).toBe(false);
    expect(
      isKeybarExpanded({
        imeFocused: true,
        composing: false,
        keyboardOpen: true,
        touchScreen: true,
      }),
    ).toBe(true);
    expect(
      isKeybarExpanded({
        imeFocused: false,
        composing: true,
        keyboardOpen: false,
        touchScreen: true,
      }),
    ).toBe(true);
    expect(
      isKeybarExpanded({
        imeFocused: true,
        composing: false,
        keyboardOpen: false,
        touchScreen: false,
      }),
    ).toBe(true);
  });
});

describe("keyboardWasDismissed", () => {
  const closed = {
    imeFocused: true,
    keyboardOpen: false,
    touchScreen: true,
    width: 390,
  };

  test("reports a keyboard that closed while the input kept focus", () => {
    expect(keyboardWasDismissed({ width: 390 }, closed)).toBe(true);
  });

  test("ignores a keyboard that has not been seen open, a rotation, and non-touch screens", () => {
    expect(keyboardWasDismissed(null, closed)).toBe(false);
    expect(keyboardWasDismissed({ width: 844 }, closed)).toBe(false);
    expect(
      keyboardWasDismissed({ width: 390 }, { ...closed, touchScreen: false }),
    ).toBe(false);
    expect(
      keyboardWasDismissed({ width: 390 }, { ...closed, imeFocused: false }),
    ).toBe(false);
    expect(
      keyboardWasDismissed({ width: 390 }, { ...closed, keyboardOpen: true }),
    ).toBe(false);
  });
});

describe("computeContainerScrollLeft", () => {
  test("returns 0 when content fits inside container", () => {
    expect(
      computeContainerScrollLeft({
        itemLeft: 40,
        itemWidth: 28,
        containerScrollLeft: 12,
        containerClientWidth: 120,
        containerScrollWidth: 100,
        padding: 2,
      }),
    ).toBe(0);
  });

  test("keeps current scrollLeft when item with padding is already visible", () => {
    expect(
      computeContainerScrollLeft({
        itemLeft: 40,
        itemWidth: 28,
        containerScrollLeft: 30,
        containerClientWidth: 100,
        containerScrollWidth: 200,
        padding: 2,
      }),
    ).toBe(30);
  });

  test("scrolls left to reveal item clipped on the left including padding", () => {
    expect(
      computeContainerScrollLeft({
        itemLeft: 20,
        itemWidth: 28,
        containerScrollLeft: 50,
        containerClientWidth: 100,
        containerScrollWidth: 200,
        padding: 2,
      }),
    ).toBe(18);
  });

  test("scrolls right to reveal item clipped on the right including padding", () => {
    expect(
      computeContainerScrollLeft({
        itemLeft: 140,
        itemWidth: 28,
        containerScrollLeft: 20,
        containerClientWidth: 100,
        containerScrollWidth: 200,
        padding: 2,
      }),
    ).toBe(70);
  });

  test("clamps result within [0, containerScrollWidth - containerClientWidth]", () => {
    expect(
      computeContainerScrollLeft({
        itemLeft: 1,
        itemWidth: 28,
        containerScrollLeft: 30,
        containerClientWidth: 100,
        containerScrollWidth: 200,
        padding: 4,
      }),
    ).toBe(0);
    expect(
      computeContainerScrollLeft({
        itemLeft: 175,
        itemWidth: 28,
        containerScrollLeft: 0,
        containerClientWidth: 100,
        containerScrollWidth: 200,
        padding: 4,
      }),
    ).toBe(100);
  });
});
