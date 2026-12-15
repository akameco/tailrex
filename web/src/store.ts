// Keeps the list of sessions, their views, and program statuses in sync
// with the Rex server through the control connection's events.

import type { RexControl, RexEvent } from "./rex";

export type LayoutNode =
  | { rect: number[]; block_id: string }
  | { rect: number[]; split: { direction: string; ratio?: number }; children?: LayoutNode[]; before?: LayoutNode; after?: LayoutNode };

export type BlockInfo = {
  block_id: string;
  label?: string;
  creator_name?: string;
  flavor?: string;
  owner?: string | null;
};

export type WindowView = {
  window_id: string;
  label?: string;
  focused_block_id?: string;
  layers?: { layer_id: string; kind: string; layout?: any; blocks?: BlockInfo[] }[];
};

export type SessionView = {
  revision: number;
  session_id: string;
  label: string;
  active_window_id?: string;
  windows: WindowView[];
};

export type ProgramStatus = { status: string; msg?: string; kind?: string; app?: string; progress?: number | null; updatedAt?: string };

export type SessionEntry = { session_id: string; label: string; view: SessionView | null };

export function windowBlocks(w: WindowView): BlockInfo[] {
  const out: BlockInfo[] = [];
  for (const layer of w.layers ?? []) for (const b of layer.blocks ?? []) out.push(b);
  return out;
}

// Blocks in the order the layout shows them (left to right, top to bottom).
export function orderedBlocks(w: WindowView): BlockInfo[] {
  const all = windowBlocks(w);
  const byId = new Map(all.map((b) => [b.block_id, b]));
  const order: string[] = [];
  const walk = (n: any) => {
    if (!n) return;
    if (n.block_id) order.push(n.block_id);
    for (const c of n.children ?? []) walk(c);
    walk(n.before);
    walk(n.after);
    walk(n.first);
    walk(n.second);
  };
  for (const layer of w.layers ?? []) walk(layer.layout);
  const seen = new Set<string>();
  const out: BlockInfo[] = [];
  for (const id of order) {
    const b = byId.get(id);
    if (b && !seen.has(id)) {
      out.push(b);
      seen.add(id);
    }
  }
  for (const b of all) if (!seen.has(b.block_id)) out.push(b);
  return out;
}

export class Store {
  sessions: SessionEntry[] = [];
  // block_id -> its most urgent program status
  status = new Map<string, ProgramStatus>();
  titles = new Map<string, string>();
  private listeners = new Set<() => void>();
  private refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private listTimer: ReturnType<typeof setTimeout> | null = null;
  private statusTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private rex: RexControl) {
    rex.onEvent((e) => this.onEvent(e));
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  session(id: string): SessionEntry | undefined {
    return this.sessions.find((s) => s.session_id === id);
  }

  findBlock(blockId: string): { session: SessionEntry; window: WindowView; block: BlockInfo } | null {
    for (const s of this.sessions) {
      for (const w of s.view?.windows ?? []) {
        for (const b of windowBlocks(w)) if (b.block_id === blockId) return { session: s, window: w, block: b };
      }
    }
    return null;
  }

  // Read everything again, such as after (re)connecting.
  async load() {
    const res = await this.rex.call("session.attach_all", { event_scope: "all" });
    const list: { session_id: string; label: string }[] = res.sessions ?? [];
    const old = new Map(this.sessions.map((s) => [s.session_id, s]));
    this.sessions = list.map((s) => ({ ...s, view: old.get(s.session_id)?.view ?? null }));
    this.emit();
    await Promise.all(this.sessions.map((s) => this.refreshSession(s.session_id)));
  }

  private async reloadList() {
    try {
      const res = await this.rex.call("session.list");
      const list: { session_id: string; label: string }[] = res.sessions ?? [];
      const old = new Map(this.sessions.map((s) => [s.session_id, s]));
      this.sessions = list.map((s) => ({ ...s, view: old.get(s.session_id)?.view ?? null }));
      this.emit();
      for (const s of this.sessions) if (!s.view) this.scheduleRefresh(s.session_id);
    } catch {}
  }

  async refreshSession(id: string) {
    try {
      const view: SessionView = await this.rex.call("session.view", { session_id: id });
      const s = this.session(id);
      if (!s) return;
      if (s.view && view.revision < s.view.revision) return;
      s.view = view;
      s.label = view.label;
      this.emit();
      for (const w of view.windows) for (const b of windowBlocks(w)) this.loadStatus(id, b.block_id);
    } catch (e: any) {
      if (e?.code === "session_not_found") {
        this.sessions = this.sessions.filter((s) => s.session_id !== id);
        this.emit();
      }
    }
  }

  private scheduleRefresh(id: string) {
    const t = this.refreshTimers.get(id);
    if (t) clearTimeout(t);
    this.refreshTimers.set(
      id,
      setTimeout(() => {
        this.refreshTimers.delete(id);
        this.refreshSession(id);
      }, 60),
    );
  }

  private scheduleList() {
    if (this.listTimer) clearTimeout(this.listTimer);
    this.listTimer = setTimeout(() => {
      this.listTimer = null;
      this.reloadList();
    }, 60);
  }

  private loadStatus(sessionId: string, blockId: string) {
    const t = this.statusTimers.get(blockId);
    if (t) clearTimeout(t);
    this.statusTimers.set(
      blockId,
      setTimeout(async () => {
        this.statusTimers.delete(blockId);
        try {
          const res = await this.rex.call("block.method", {
            session_id: sessionId,
            block_id: blockId,
            method: "program_status",
            args: {},
          });
          const st = pickStatus(res.records ?? []);
          if (st) this.status.set(blockId, st);
          else this.status.delete(blockId);
          if (!this.titles.has(blockId)) {
            const t = await this.rex.call("block.method", {
              session_id: sessionId,
              block_id: blockId,
              method: "title",
              args: {},
            });
            if (typeof t.title === "string") this.titles.set(blockId, t.title);
          }
          this.emit();
        } catch {}
      }, 80),
    );
  }

  private onEvent(e: RexEvent) {
    switch (e.type) {
      case "session_created":
      case "session_destroyed":
      case "session_moved":
        this.scheduleList();
        return;
      case "session_event": {
        const { session_id, event } = e.payload as { session_id: string; event: RexEvent };
        if (event.type === "block_event") {
          const p = event.payload ?? {};
          const name: string = p.name ?? "";
          if (name.startsWith("program_status")) this.loadStatus(session_id, p.block_id);
          if (name === "title_changed") {
            const title = p.payload?.title;
            if (typeof title === "string") {
              this.titles.set(p.block_id, title);
              this.emit();
            }
          }
          return;
        }
        if (event.type === "session_label_changed") {
          const s = this.session(session_id);
          const label = event.payload?.label;
          if (s && typeof label === "string") {
            s.label = label;
            if (s.view) s.view.label = label;
            this.emit();
          }
        }
        if (event.type === "block_closed") this.status.delete(event.payload?.block_id);
        this.scheduleRefresh(session_id);
        return;
      }
    }
  }
}

const RANK: Record<string, number> = { blocked: 4, error: 3, working: 2, done: 1 };

export function pickStatus(records: any[]): ProgramStatus | null {
  let best: ProgramStatus | null = null;
  for (const r of records) {
    const status = String(r.state ?? "");
    if (!status || status === "idle" || status === "none") continue;
    if (!best || (RANK[status] ?? 0) > (RANK[best.status] ?? 0)) {
      best = { status, msg: r.msg, kind: r.kind, app: r.effective_app ?? r.app, progress: r.progress, updatedAt: r.updated_at };
    }
  }
  return best;
}

// The most urgent status among some blocks.
export function worstStatus(statuses: (ProgramStatus | undefined)[]): ProgramStatus | null {
  let best: ProgramStatus | null = null;
  for (const s of statuses) {
    if (!s) continue;
    if (!best || (RANK[s.status] ?? 0) > (RANK[best.status] ?? 0)) best = s;
  }
  return best;
}
