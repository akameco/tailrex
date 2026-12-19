import { afterEach, describe, expect, test } from "bun:test";
import { summarizeOtherAttention } from "../web/src/core/attention";
import {
  MOMENTUM_MAX_VELOCITY,
  MOMENTUM_MIN_VELOCITY,
  sampleVelocity,
  shouldStartMomentum,
  stepMomentum,
} from "../web/src/core/momentum";
import {
  PaneManager,
  type PaneView,
  type SwipeProgress,
} from "../web/src/pane-manager";
import type { ProgramStatus, SessionEntry } from "../web/src/store";

describe("scroll momentum physics", () => {
  test("samples and clamps velocity with exponential smoothing", () => {
    expect(sampleVelocity(0.5, 10, 0)).toBe(0.5);
    const v1 = sampleVelocity(0, 20, 10);
    expect(v1).toBeCloseTo(0.9, 5);
    const vMax = sampleVelocity(10, 500, 1);
    expect(vMax).toBe(MOMENTUM_MAX_VELOCITY);
    const vMin = sampleVelocity(-10, -500, 1);
    expect(vMin).toBe(-MOMENTUM_MAX_VELOCITY);
  });

  test("starts momentum only when velocity is fast enough and touch is fresh", () => {
    expect(shouldStartMomentum(0.5, 10)).toBe(true);
    expect(shouldStartMomentum(-0.5, 10)).toBe(true);
    expect(shouldStartMomentum(0.1, 10)).toBe(false);
    expect(shouldStartMomentum(1.0, 120)).toBe(false);
  });

  test("steps momentum independently of frame interval and converges to done", () => {
    const oneStep16 = stepMomentum(1.0, 16.667);
    expect(oneStep16.deltaPx).toBeGreaterThan(15);
    expect(oneStep16.nextVelocity).toBeLessThan(1.0);
    expect(oneStep16.done).toBe(false);

    // Two 8.33ms steps should produce almost the same velocity decay as one 16.67ms step
    const halfA = stepMomentum(1.0, 8.3335);
    const halfB = stepMomentum(halfA.nextVelocity, 8.3335);
    expect(halfB.nextVelocity).toBeCloseTo(oneStep16.nextVelocity, 4);

    const low = stepMomentum(MOMENTUM_MIN_VELOCITY * 0.9, 16.667);
    expect(low.done).toBe(true);
  });
});

describe("summarizeOtherAttention", () => {
  const sessions: SessionEntry[] = [
    {
      session_id: "s1",
      label: "main",
      view: {
        revision: 1,
        session_id: "s1",
        label: "main",
        windows: [
          {
            window_id: "w1",
            layers: [
              {
                layer_id: "l1",
                kind: "tiled",
                blocks: [{ block_id: "b1" }, { block_id: "b2" }],
              },
            ],
          },
        ],
      },
    },
    {
      session_id: "s2",
      label: "other",
      view: {
        revision: 1,
        session_id: "s2",
        label: "other",
        windows: [
          {
            window_id: "w2",
            layers: [
              {
                layer_id: "l2",
                kind: "tiled",
                blocks: [{ block_id: "b3" }, { block_id: "b4" }],
              },
            ],
          },
        ],
      },
    },
  ];

  test("excludes current pane, counts other sessions, and prioritizes blocked over error and newer timestamps", () => {
    const statuses = new Map<string, ProgramStatus>([
      [
        "b1",
        {
          status: "blocked",
          msg: "current pane",
          updatedAt: "2026-12-16T03:00:00Z",
        },
      ],
      [
        "b2",
        {
          status: "error",
          msg: "same session err",
          updatedAt: "2026-12-16T03:05:00Z",
        },
      ],
      [
        "b3",
        {
          status: "blocked",
          msg: "older blocked",
          updatedAt: "2026-12-16T03:01:00Z",
        },
      ],
      [
        "b4",
        {
          status: "blocked",
          msg: "newer blocked",
          updatedAt: "2026-12-16T03:04:00Z",
        },
      ],
    ]);

    const summary = summarizeOtherAttention(
      sessions,
      (id) => statuses.get(id),
      {
        sessionId: "s1",
        windowId: "w1",
        blockId: "b1",
      },
    );

    expect(summary.total).toBe(3);
    expect(summary.otherSessionCount).toBe(2);
    expect(summary.otherSessionWorst).toBe("blocked");
    expect(summary.worstStatus).toBe("blocked");
    expect(summary.nextTarget?.blockId).toBe("b4");
  });

  test("returns zero summary when only quiet/working/done or current pane exist", () => {
    const statuses = new Map<string, ProgramStatus>([
      ["b1", { status: "blocked", updatedAt: "2026-12-16T03:00:00Z" }],
      ["b2", { status: "working" }],
      ["b3", { status: "done" }],
    ]);

    const summary = summarizeOtherAttention(
      sessions,
      (id) => statuses.get(id),
      {
        sessionId: "s1",
        windowId: "w1",
        blockId: "b1",
      },
    );

    expect(summary).toEqual({
      total: 0,
      otherSessionCount: 0,
      otherSessionWorst: null,
      worstStatus: null,
      nextTarget: null,
    });
  });
});

describe("PaneManager swipe progress callback", () => {
  const originalDocument = globalThis.document;

  afterEach(() => {
    globalThis.document = originalDocument;
  });

  type StubEl = {
    tagName: string;
    style: Record<string, string>;
    clientWidth: number;
    children: StubEl[];
    parent: StubEl | null;
    classList: {
      add(...names: string[]): void;
      remove(...names: string[]): void;
      toggle(name: string, force?: boolean): unknown;
      contains(name: string): boolean;
    };
    className: string;
    setAttribute(name: string, value: string): void;
    append(...nodes: StubEl[]): void;
    remove(): void;
    replaceChildren(...nodes: StubEl[]): void;
  };

  function installStubDom() {
    const makeEl = (tag: string): StubEl => {
      const classes = new Set<string>();
      const el: StubEl = {
        tagName: tag.toUpperCase(),
        style: {},
        clientWidth: 320,
        children: [],
        parent: null,
        classList: {
          add: (...names: string[]) => names.forEach((n) => classes.add(n)),
          remove: (...names: string[]) =>
            names.forEach((n) => classes.delete(n)),
          toggle: (n: string, f?: boolean) =>
            f === undefined
              ? classes.has(n)
                ? classes.delete(n)
                : classes.add(n)
              : f
                ? classes.add(n)
                : classes.delete(n),
          contains: (n: string) => classes.has(n),
        },
        set className(val: string) {
          classes.clear();
          val
            .split(/\s+/)
            .filter(Boolean)
            .forEach((n) => classes.add(n));
        },
        get className() {
          return [...classes].join(" ");
        },
        setAttribute: () => {},
        append(...nodes: StubEl[]) {
          for (const node of nodes) {
            node.parent = el;
            el.children.push(node);
          }
        },
        remove() {
          if (!el.parent) return;
          el.parent.children = el.parent.children.filter((c) => c !== el);
          el.parent = null;
        },
        replaceChildren(...nodes: StubEl[]) {
          el.children = [];
          el.append(...nodes);
        },
      };
      return el;
    };
    Object.assign(globalThis, {
      document: { createElement: (tag: string) => makeEl(tag) },
    });
    return makeEl("div");
  }

  test("emits progress updates during swipe and resets to null on end or cancel", async () => {
    const container = installStubDom();
    const sessions: SessionEntry[] = [
      {
        session_id: "s1",
        label: "one",
        view: {
          revision: 1,
          session_id: "s1",
          label: "one",
          windows: [
            {
              window_id: "w1",
              layers: [
                {
                  layer_id: "l1",
                  kind: "tiled",
                  blocks: [{ block_id: "b0" }, { block_id: "b1" }],
                },
              ],
            },
          ],
        },
      },
    ];
    const progressEvents: (SwipeProgress | null)[] = [];

    const manager = new PaneManager({
      getContainer: () => container as unknown as HTMLElement,
      getSessions: () => sessions,
      createView: (target): PaneView => ({
        sessionId: target.sessionId,
        blockId: target.blockId,
        mounted: true,
        focused: false,
        setActive() {},
        prepareForShow() {},
        async waitForFirstFrame() {
          return true;
        },
        setFontSize() {},
        setReflow() {},
        setFit() {},
        pauseFit: () => false,
        resumeFit: () => false,
        poke() {},
        onVisibility() {},
        dispose() {},
      }),
      onActiveChange: () => {},
      onSwipeProgress: (state) => progressEvents.push(state),
      prefersReducedMotion: () => true,
      warmDelayMs: 500,
    });

    await manager.show(
      { sessionId: "s1", windowId: "w1", blockId: "b0" },
      { animate: false, direction: "none" },
    );
    progressEvents.length = 0;

    expect(manager.beginSwipe()).toBe(true);
    manager.updateSwipe(-160);
    manager.updateSwipe(80);
    manager.cancelSwipe();

    expect(progressEvents).toEqual([
      { fromBlockId: "b0", toBlockId: "b1", progress: 0.5 },
      { fromBlockId: "b0", toBlockId: null, progress: 0 },
      null,
    ]);

    progressEvents.length = 0;
    expect(manager.beginSwipe()).toBe(true);
    manager.updateSwipe(-160);
    manager.endSwipe(-160, -0.5);
    expect(progressEvents).toEqual([
      { fromBlockId: "b0", toBlockId: "b1", progress: 0.5 },
      null,
    ]);
    manager.disposeAll();
  });
});
