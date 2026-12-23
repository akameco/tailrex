import {
  windowBlocks,
  type BlockAvailability,
  type BlockInfo,
  type BlockProcess,
  type IdleStatus,
  type ProcessEntry,
  type ProgramStatus,
  type RexHostInfo,
  type ServerPluginInfo,
  type ServerVersionInfo,
  type SessionEntry,
  type SessionView,
  type WindowView,
} from "./core/model";
import {
  EMPTY_BLOCK_CATALOG,
  blockHasMethod,
  createBlockCatalog,
  type BlockCatalog,
  type BlockCreatorListResponse,
} from "./core/rex-capabilities";
import {
  parseBlockPortsSnapshot,
  type BlockPortsSnapshot,
  type ListeningPort,
  type PortProcess,
} from "./core/ports";
import type { RexControl, RexEvent, SessionEvent } from "./rex";

export * from "./core/model";
export type {
  BlockPortsSnapshot,
  ListeningPort,
  PortProcess,
  ResolvedPort,
  SessionPortsResult,
} from "./core/ports";

function samePort(a: ListeningPort, b: ListeningPort): boolean {
  return (
    a.port === b.port &&
    a.address === b.address &&
    a.protocol === b.protocol &&
    a.first_seen_at === b.first_seen_at &&
    a.pid === b.pid
  );
}

function sameProcess(a: PortProcess, b: PortProcess): boolean {
  return (
    a.pid === b.pid &&
    a.user_id === b.user_id &&
    a.user === b.user &&
    a.name === b.name &&
    a.path === b.path &&
    a.invoked_path === b.invoked_path &&
    a.argv0 === b.argv0 &&
    a.script === b.script &&
    a.cwd === b.cwd
  );
}

function portsSnapshotEqual(
  a: BlockPortsSnapshot | undefined,
  b: BlockPortsSnapshot,
): boolean {
  if (
    !a ||
    a.status !== b.status ||
    a.ports.length !== b.ports.length ||
    a.processes.length !== b.processes.length
  )
    return false;
  for (let i = 0; i < a.ports.length; i++)
    if (!samePort(a.ports[i]!, b.ports[i]!)) return false;
  for (let i = 0; i < a.processes.length; i++)
    if (!sameProcess(a.processes[i]!, b.processes[i]!)) return false;
  return true;
}

const STATUS_RANK: Partial<Record<string, number>> = {
  blocked: 4,
  error: 3,
  working: 2,
  done: 1,
};
const rank = (status: ProgramStatus) => STATUS_RANK[status.status] ?? 0;
const QUIET_STATES = new Set(["", "idle", "none"]);

type BlockEventPayload = {
  name?: string;
  block_id: string;
  payload?: {
    title?: unknown;
    foreground?: ProcessEntry | null;
    ancestors?: ProcessEntry[] | null;
  };
};
type BlockAvailabilityEventPayload = {
  block_id?: string;
  availability?: BlockAvailability | null;
};
type ServerStatusResponse = {
  host_id?: string;
  plugins?: ServerPluginInfo[] | null;
};
type HostsListResponse = {
  hosts?: RexHostInfo[] | null;
};
type ProcessResult = {
  foreground?: ProcessEntry | null;
  child?: ProcessEntry | null;
  ancestors?: ProcessEntry[] | null;
};

type StatusRecord = {
  state?: string;
  title?: string;
  msg?: string;
  kind?: string;
  app?: string;
  effective_app?: string;
  progress?: number | null;
  updated_at?: string;
  owner?: { pid: number } | null;
};

const programStatusOf = (record: StatusRecord): ProgramStatus => ({
  status: String(record.state),
  title: record.title,
  msg: record.msg,
  kind: record.kind,
  app: record.effective_app ?? record.app,
  progress: record.progress,
  updatedAt: record.updated_at,
});

export function pickStatus(records: StatusRecord[]): ProgramStatus | null {
  const statuses = records
    .filter((record) => !QUIET_STATES.has(String(record.state ?? "")))
    .map(programStatusOf);
  return worstStatus(statuses);
}

export function pickIdle(records: StatusRecord[]): IdleStatus | null {
  if (pickStatus(records)) return null;
  const idle = records.find((record) => record.state === "idle");
  return idle ? { ...programStatusOf(idle), ownerPid: idle.owner?.pid } : null;
}

export function pickApp(records: StatusRecord[]): string | null {
  const nonEmpty = (record: StatusRecord) => {
    const app = (record.effective_app ?? record.app)?.trim();
    return app || null;
  };
  const active = records.find(
    (record) =>
      !QUIET_STATES.has(String(record.state ?? "")) && nonEmpty(record),
  );
  if (active) return nonEmpty(active);
  const anyRecord = records.find((record) => nonEmpty(record));
  return anyRecord ? nonEmpty(anyRecord) : null;
}

export const worstStatus = (
  statuses: (ProgramStatus | null | undefined)[],
): ProgramStatus | null =>
  statuses.reduce<ProgramStatus | null>(
    (worst, status) =>
      status && (!worst || rank(status) > rank(worst)) ? status : worst,
    null,
  );

const COALESCE_MS = { list: 60, session: 60, status: 80 } as const;

class Debouncer<Key> {
  #timers = new Map<Key, ReturnType<typeof setTimeout>>();
  constructor(private readonly delayMs: number) {}
  run(key: Key, task: () => void) {
    clearTimeout(this.#timers.get(key));
    this.#timers.set(
      key,
      setTimeout(() => {
        this.#timers.delete(key);
        task();
      }, this.delayMs),
    );
  }
  cancel(key: Key) {
    clearTimeout(this.#timers.get(key));
    this.#timers.delete(key);
  }
  clear() {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }
}

type SessionSummary = { session_id: string; label: string };

export class Store {
  sessions: SessionEntry[] = [];
  status = new Map<string, ProgramStatus>();
  idle = new Map<string, IdleStatus>();
  titles = new Map<string, string>();
  processes = new Map<string, BlockProcess>();
  apps = new Map<string, string>();
  ports = new Map<string, BlockPortsSnapshot>();
  catalog: BlockCatalog = EMPTY_BLOCK_CATALOG;
  serverHostId: string | null = null;
  serverVersion: ServerVersionInfo | null = null;
  plugins: ServerPluginInfo[] = [];
  hosts: RexHostInfo[] = [];
  #listeners = new Set<() => void>();
  #listReload = new Debouncer<"list">(COALESCE_MS.list);
  #sessionRefresh = new Debouncer<string>(COALESCE_MS.session);
  #statusLoad = new Debouncer<string>(COALESCE_MS.status);
  #catalogReload = new Debouncer<"catalog">(COALESCE_MS.list);
  #serverStatusReload = new Debouncer<"serverStatus">(COALESCE_MS.list);
  #hostsReload = new Debouncer<"hosts">(COALESCE_MS.list);
  #unsubscribeEvent: () => void;

  constructor(private readonly rex: RexControl) {
    this.#unsubscribeEvent = rex.onEvent((event) => this.#onEvent(event));
  }

  [Symbol.dispose]() {
    this.dispose();
  }

  dispose() {
    this.#unsubscribeEvent();
    this.#listReload.clear();
    this.#sessionRefresh.clear();
    this.#statusLoad.clear();
    this.#catalogReload.clear();
    this.#serverStatusReload.clear();
    this.#hostsReload.clear();
    this.#listeners.clear();
  }

  subscribe(listener: () => void) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit() {
    for (const listener of this.#listeners) listener();
  }

  session(id: string): SessionEntry | undefined {
    return this.sessions.find((s) => s.session_id === id);
  }

  findBlock(
    blockId: string,
  ): { session: SessionEntry; window: WindowView; block: BlockInfo } | null {
    for (const session of this.sessions)
      for (const window of session.view?.windows ?? [])
        for (const block of windowBlocks(window))
          if (block.block_id === blockId) return { session, window, block };
    return null;
  }

  async load() {
    const [{ sessions = [] }] = await Promise.all([
      this.rex.call<{ sessions?: SessionSummary[] }>("session.attach_all", {
        event_scope: "all",
      }),
      this.refreshCatalog(),
      this.refreshServerInfo(),
    ]);
    this.#replaceList(sessions);
    await Promise.all(
      this.sessions.map((s) => this.refreshSession(s.session_id)),
    );
  }

  async refreshCatalog(): Promise<void> {
    const result = await this.rex
      .call<BlockCreatorListResponse>("block_creator.list")
      .catch(() => null);
    if (!result || !Array.isArray(result.creators)) return;
    this.catalog = createBlockCatalog(result);
    this.#emit();
  }

  async refreshServerStatus(): Promise<void> {
    const status = await this.rex
      .call<ServerStatusResponse>("server.status")
      .catch(() => null);
    if (!status || typeof status !== "object") return;
    this.serverHostId =
      typeof status.host_id === "string" ? status.host_id : null;
    this.plugins = Array.isArray(status.plugins) ? status.plugins : [];
    this.#emit();
  }

  async refreshServerVersion(): Promise<void> {
    const version = await this.rex
      .call<ServerVersionInfo>("server.version")
      .catch(() => null);
    if (!version || typeof version.rex_version !== "string") return;
    this.serverVersion = version;
    this.#emit();
  }

  async refreshHosts(): Promise<void> {
    const result = await this.rex
      .call<HostsListResponse>("hosts.list")
      .catch(() => null);
    if (!result || !Array.isArray(result.hosts)) return;
    this.hosts = result.hosts;
    this.#emit();
  }

  async refreshServerInfo(): Promise<void> {
    await Promise.all([
      this.refreshServerStatus(),
      this.refreshServerVersion(),
      this.refreshHosts(),
    ]);
  }

  #replaceList(list: SessionSummary[]) {
    const known = new Map(this.sessions.map((s) => [s.session_id, s.view]));
    this.sessions = list.map((s) => ({
      ...s,
      view: known.get(s.session_id) ?? null,
    }));
    this.#pruneDetachedBlocks();
    this.#emit();
  }

  #pruneDetachedBlocks() {
    if (this.sessions.some((s) => s.view === null)) return;
    const alive = new Set<string>();
    for (const session of this.sessions) {
      for (const window of session.view?.windows ?? []) {
        for (const block of windowBlocks(window)) alive.add(block.block_id);
      }
    }
    for (const blockId of this.status.keys())
      if (!alive.has(blockId)) this.status.delete(blockId);
    for (const blockId of this.idle.keys())
      if (!alive.has(blockId)) this.idle.delete(blockId);
    for (const blockId of this.titles.keys())
      if (!alive.has(blockId)) this.titles.delete(blockId);
    for (const blockId of this.processes.keys())
      if (!alive.has(blockId)) this.processes.delete(blockId);
    for (const blockId of this.apps.keys())
      if (!alive.has(blockId)) this.apps.delete(blockId);
    for (const blockId of this.ports.keys())
      if (!alive.has(blockId)) this.ports.delete(blockId);
  }

  async #reloadList() {
    const { sessions = [] } = await this.rex
      .call<{ sessions?: SessionSummary[] }>("session.list")
      .catch(() => ({ sessions: undefined }));
    if (!sessions) return;
    this.#replaceList(sessions);
    for (const s of this.sessions)
      if (!s.view)
        this.#sessionRefresh.run(s.session_id, () =>
          this.refreshSession(s.session_id),
        );
  }

  async refreshSession(id: string) {
    try {
      const view = await this.rex.call<SessionView>("session.view", {
        session_id: id,
      });
      const session = this.session(id);
      if (!session || (session.view && view.revision < session.view.revision))
        return;
      session.view = view;
      session.label = view.label;
      this.#pruneDetachedBlocks();
      this.#emit();
      for (const window of view.windows)
        for (const block of windowBlocks(window))
          this.#loadStatusSoon(id, block.block_id);
    } catch (error) {
      if ((error as { code?: string } | null)?.code !== "session_not_found")
        return;
      this.sessions = this.sessions.filter((s) => s.session_id !== id);
      this.#pruneDetachedBlocks();
      this.#emit();
    }
  }

  #loadStatusSoon(sessionId: string, blockId: string) {
    this.#statusLoad.run(
      blockId,
      () => void this.#loadStatus(sessionId, blockId).catch(() => {}),
    );
  }

  async #loadStatus(sessionId: string, blockId: string) {
    const block = this.findBlock(blockId)?.block;
    if (block?.availability?.state === "unavailable") return;
    const blockMethod = <T>(method: string) =>
      this.rex.call<T>("block.method", {
        session_id: sessionId,
        block_id: blockId,
        method,
        args: {},
      });
    const hasStatus =
      !block || blockHasMethod(block, "program_status", this.catalog);
    const hasProcess = !block || blockHasMethod(block, "process", this.catalog);
    const hasPorts = !block || blockHasMethod(block, "ports", this.catalog);
    const hasTitle = !block || blockHasMethod(block, "title", this.catalog);

    const [statusResult, processResult, portsResult] = await Promise.all([
      hasStatus
        ? blockMethod<{ records?: StatusRecord[] }>("program_status").catch(
            () => null,
          )
        : Promise.resolve(null),
      hasProcess
        ? blockMethod<ProcessResult | null>("process").catch(() => null)
        : Promise.resolve(null),
      hasPorts
        ? blockMethod<unknown>("ports").catch(() => null)
        : Promise.resolve(null),
    ]);
    if (hasStatus) {
      const records: StatusRecord[] = statusResult?.records ?? [];
      const status = pickStatus(records);
      if (status) this.status.set(blockId, status);
      else this.status.delete(blockId);
      const idle = pickIdle(records);
      if (idle) this.idle.set(blockId, idle);
      else this.idle.delete(blockId);
      const appName = pickApp(records);
      if (appName) this.apps.set(blockId, appName);
      else this.apps.delete(blockId);
    } else {
      this.status.delete(blockId);
      this.idle.delete(blockId);
      this.apps.delete(blockId);
    }
    if (processResult && typeof processResult === "object") {
      this.processes.set(blockId, {
        foreground: processResult.foreground ?? null,
        child: processResult.child ?? null,
        ancestors: processResult.ancestors ?? null,
      });
    }
    const portsSnapshot = parseBlockPortsSnapshot(portsResult);
    if (portsSnapshot) this.ports.set(blockId, portsSnapshot);
    if (hasTitle && !this.titles.has(blockId)) {
      const titleResult = await blockMethod<{ title?: unknown }>("title").catch(
        () => null,
      );
      if (typeof titleResult?.title === "string")
        this.titles.set(blockId, titleResult.title);
    }
    this.#emit();
  }

  async refreshPortsForSession(sessionId?: string): Promise<void> {
    const targetSessions = sessionId
      ? this.sessions.filter((s) => s.session_id === sessionId)
      : this.sessions;
    const targets: { sessionId: string; blockId: string }[] = [];
    for (const session of targetSessions) {
      for (const window of session.view?.windows ?? []) {
        for (const block of windowBlocks(window)) {
          if (block.availability?.state === "unavailable") continue;
          if (!blockHasMethod(block, "ports", this.catalog)) continue;
          targets.push({
            sessionId: session.session_id,
            blockId: block.block_id,
          });
        }
      }
    }
    if (targets.length === 0) return;
    let changed = false;
    await Promise.all(
      targets.map(async ({ sessionId: sId, blockId }) => {
        const result = await this.rex
          .call("block.method", {
            session_id: sId,
            block_id: blockId,
            method: "ports",
            args: {},
          })
          .catch(() => null);
        const snapshot = parseBlockPortsSnapshot(result);
        if (!snapshot) return;
        const prev = this.ports.get(blockId);
        if (!portsSnapshotEqual(prev, snapshot)) {
          this.ports.set(blockId, snapshot);
          changed = true;
        }
      }),
    );
    if (changed) this.#emit();
  }

  #onEvent({ type, payload }: RexEvent) {
    if (
      type === "session_created" ||
      type === "session_destroyed" ||
      type === "session_moved"
    ) {
      this.#listReload.run("list", () => void this.#reloadList());
    } else if (type === "block_creators_changed") {
      const generation = (payload as { generation?: unknown } | undefined)
        ?.generation;
      if (
        typeof generation !== "number" ||
        generation > this.catalog.generation
      ) {
        this.#catalogReload.run("catalog", () => void this.refreshCatalog());
      }
    } else if (type === "plugins_changed") {
      this.#serverStatusReload.run(
        "serverStatus",
        () => void this.refreshServerStatus(),
      );
    } else if (type === "hosts_changed") {
      this.#hostsReload.run("hosts", () => void this.refreshHosts());
    } else if (type === "session_event") {
      const { session_id, event } = payload as SessionEvent;
      this.#onSessionEvent(session_id, event);
    }
  }

  #onSessionEvent(sessionId: string, event: RexEvent) {
    const payload = event.payload as Record<string, unknown> | undefined;
    if (event.type === "block_event")
      return this.#onBlockEvent(sessionId, event.payload as BlockEventPayload);
    if (event.type === "creator_changed") {
      this.#catalogReload.run("catalog", () => void this.refreshCatalog());
      return;
    }
    if (event.type === "block_availability_changed") {
      const availabilityPayload = payload as
        BlockAvailabilityEventPayload | undefined;
      const blockId = availabilityPayload?.block_id;
      if (typeof blockId === "string") {
        const found = this.findBlock(blockId);
        if (found) {
          found.block.availability = availabilityPayload?.availability ?? null;
          this.#emit();
        }
      }
      this.#sessionRefresh.run(sessionId, () => this.refreshSession(sessionId));
      return;
    }
    if (event.type === "session_label_changed")
      this.#relabel(sessionId, payload?.label);
    if (event.type === "block_closed") {
      const closedId = payload?.block_id;
      if (typeof closedId === "string") {
        this.#statusLoad.cancel(closedId);
        this.status.delete(closedId);
        this.idle.delete(closedId);
        this.titles.delete(closedId);
        this.processes.delete(closedId);
        this.apps.delete(closedId);
        this.ports.delete(closedId);
      }
    }
    this.#sessionRefresh.run(sessionId, () => this.refreshSession(sessionId));
  }

  #onBlockEvent(
    sessionId: string,
    { name = "", block_id: blockId, payload }: BlockEventPayload,
  ) {
    if (name.startsWith("program_status"))
      this.#loadStatusSoon(sessionId, blockId);
    if (name === "process_changed") {
      this.processes.set(blockId, {
        foreground: payload?.foreground ?? null,
        child: this.processes.get(blockId)?.child ?? null,
        ancestors: payload?.ancestors ?? null,
      });
      this.#emit();
    }
    if (name === "title_changed" && typeof payload?.title === "string") {
      this.titles.set(blockId, payload.title);
      this.#emit();
    }
    if (name === "ports_changed") {
      const snapshot = parseBlockPortsSnapshot(payload);
      if (snapshot) {
        this.ports.set(blockId, snapshot);
        this.#emit();
      }
    }
  }

  #relabel(sessionId: string, label: unknown) {
    const session = this.session(sessionId);
    if (!session || typeof label !== "string") return;
    session.label = label;
    if (session.view) session.view.label = label;
    this.#emit();
  }
}
