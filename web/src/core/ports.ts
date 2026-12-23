import { extractProcessBaseName } from "./math";
import { windowBlocks, type SessionEntry } from "./model";

export type ListeningPort = {
  port: number;
  address: string;
  protocol: string;
  first_seen_at?: string;
  pid?: number;
};

export type PortProcess = {
  pid: number;
  user_id?: number;
  user?: string;
  name: string;
  path?: string;
  invoked_path?: string;
  argv0?: string;
  script?: string;
  cwd?: string;
};

export type BlockPortsSnapshot = {
  status: string;
  ports: ListeningPort[];
  processes: PortProcess[];
};

export type PortlessRouteSummary = {
  port: number;
  hostname: string;
  displayName: string;
};

export type ResolvedPort = {
  port: number;
  address: string;
  connectHost: string;
  blockId: string;
  windowId: string;
  windowLabel?: string;
  blockLabel?: string;
  inCurrentPane: boolean;
  inCurrentWindow: boolean;
  processName?: string;
  portlessName?: string;
  portlessHost?: string;
  cwd?: string;
  hidden: boolean;
};

export function formatPortPrimaryLabel(
  item: Pick<ResolvedPort, "port" | "portlessName">,
): string {
  return item.portlessName ?? `:${item.port}`;
}

export type SessionPortsResult = {
  visible: ResolvedPort[];
  other: ResolvedPort[];
};

export type ActivePortTarget = {
  port: number;
  connectHost: string;
  blockId: string;
};

const NON_WEB_PORTS = new Set([
  5432, 3306, 6379, 27017, 5672, 11211, 9092, 2181, 9229, 9222, 5353,
]);

const NOISE_PROCESS_NAMES = new Set([
  "claude",
  "claude-code",
  "agy",
  "antigravity",
  "codex",
  "gemini",
  "gemini-cli",
  "opencode",
  "cursor",
  "cursor-agent",
  "copilot",
  "aider",
  "amp",
  "code",
  "code-helper",
  "postgres",
  "mysqld",
  "mariadbd",
  "redis-server",
  "mongod",
  "memcached",
  "ssh",
  "sshd",
  "tailscaled",
]);

const NOISE_PACKAGE_HINTS = [
  "@anthropic-ai/claude-code",
  "claude-code",
  "@openai/codex",
  "gemini-cli",
  "antigravity",
  "opencode",
  "cursor-agent",
];

const GENERIC_ENTRY_FILES = new Set([
  "index.js",
  "index.mjs",
  "index.cjs",
  "index.ts",
  "cli.js",
  "cli.mjs",
  "cli.cjs",
  "cli.ts",
  "bin.js",
  "bin.mjs",
  "bin.cjs",
  "bin.ts",
]);

const GENERIC_PARENT_DIRS = new Set([
  "bin",
  "cli",
  "dist",
  "build",
  "src",
  "lib",
  "out",
  ".bin",
  "node_modules",
]);

const IPV4_LOOPBACK_WILDCARD = new Set(["127.0.0.1", "0.0.0.0"]);

export function isValidTcpPort(port: unknown): port is number {
  return (
    typeof port === "number" &&
    Number.isInteger(port) &&
    port >= 1 &&
    port <= 65535
  );
}

export function parseBlockPortsSnapshot(
  raw: unknown,
): BlockPortsSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as {
    status?: unknown;
    ports?: unknown;
    processes?: unknown;
  };
  if (!Array.isArray(candidate.ports)) return null;

  const ports: ListeningPort[] = [];
  for (const item of candidate.ports) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    if (
      !isValidTcpPort(entry.port) ||
      typeof entry.address !== "string" ||
      typeof entry.protocol !== "string"
    )
      continue;
    ports.push({
      port: entry.port,
      address: entry.address,
      protocol: entry.protocol,
      ...(typeof entry.first_seen_at === "string"
        ? { first_seen_at: entry.first_seen_at }
        : {}),
      ...(typeof entry.pid === "number" && Number.isInteger(entry.pid)
        ? { pid: entry.pid }
        : {}),
    });
  }

  const processes: PortProcess[] = [];
  if (Array.isArray(candidate.processes)) {
    for (const item of candidate.processes) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      if (
        typeof entry.pid !== "number" ||
        !Number.isInteger(entry.pid) ||
        typeof entry.name !== "string"
      )
        continue;
      processes.push({
        pid: entry.pid,
        name: entry.name,
        ...(typeof entry.user_id === "number"
          ? { user_id: entry.user_id }
          : {}),
        ...(typeof entry.user === "string" ? { user: entry.user } : {}),
        ...(typeof entry.path === "string" ? { path: entry.path } : {}),
        ...(typeof entry.invoked_path === "string"
          ? { invoked_path: entry.invoked_path }
          : {}),
        ...(typeof entry.argv0 === "string" ? { argv0: entry.argv0 } : {}),
        ...(typeof entry.script === "string" ? { script: entry.script } : {}),
        ...(typeof entry.cwd === "string" ? { cwd: entry.cwd } : {}),
      });
    }
  }

  return {
    status: typeof candidate.status === "string" ? candidate.status : "partial",
    ports,
    processes,
  };
}

export function connectHostOf(address: string): string | null {
  const trimmed = address.trim();
  if (!trimmed || trimmed.includes("%")) return null;
  if (trimmed === "127.0.0.1" || trimmed === "0.0.0.0") return "127.0.0.1";
  if (trimmed === "::1" || trimmed === "::") return "[::1]";
  if (trimmed.includes(":")) {
    return trimmed.startsWith("[") && trimmed.endsWith("]")
      ? trimmed
      : `[${trimmed}]`;
  }
  return trimmed;
}

const WINDOWS_EXE_EXT = /\.exe$/i;

function baseNameOf(raw: string): string {
  return extractProcessBaseName(raw, WINDOWS_EXE_EXT);
}

function meaningfulParentOf(scriptPath: string): string | undefined {
  const segments = scriptPath.replaceAll("\\", "/").split("/").filter(Boolean);
  for (let i = segments.length - 2; i >= 0; i--) {
    const dir = segments[i]!;
    if (GENERIC_PARENT_DIRS.has(dir.toLowerCase()) || dir.startsWith("@"))
      continue;
    return dir;
  }
  return undefined;
}

export function formatPortProcessLabel(proc?: PortProcess): string | undefined {
  if (!proc) return undefined;
  if (proc.script) {
    const base = baseNameOf(proc.script);
    if (base) {
      if (GENERIC_ENTRY_FILES.has(base.toLowerCase())) {
        const parent = meaningfulParentOf(proc.script);
        if (parent) return parent;
      }
      return base;
    }
  }
  for (const candidate of [proc.invoked_path, proc.argv0, proc.name]) {
    if (!candidate) continue;
    const base = baseNameOf(candidate);
    if (base) return base;
  }
  return undefined;
}

function isNoiseProcessCandidate(raw: string | undefined): boolean {
  if (!raw) return false;
  const normalizedBase = baseNameOf(raw).toLowerCase();
  if (normalizedBase && NOISE_PROCESS_NAMES.has(normalizedBase)) return true;
  const lowerPath = raw.toLowerCase().replaceAll("\\", "/");
  return NOISE_PACKAGE_HINTS.some(
    (hint) =>
      lowerPath.includes(`/${hint}/`) ||
      lowerPath.endsWith(`/${hint}`) ||
      lowerPath === hint,
  );
}

export function isNoisePort(
  port: number,
  proc?: PortProcess,
  excludedPorts?: ReadonlySet<number>,
): boolean {
  if (excludedPorts?.has(port)) return true;
  if (NON_WEB_PORTS.has(port)) return true;
  if (!proc) return false;
  return [
    proc.name,
    proc.invoked_path,
    proc.argv0,
    proc.path,
    proc.script,
  ].some(isNoiseProcessCandidate);
}

function isBetterCandidate(next: ResolvedPort, prev: ResolvedPort): boolean {
  if (next.inCurrentPane !== prev.inCurrentPane) return next.inCurrentPane;
  if (next.inCurrentWindow !== prev.inCurrentWindow)
    return next.inCurrentWindow;
  const nextV4 = IPV4_LOOPBACK_WILDCARD.has(next.address);
  const prevV4 = IPV4_LOOPBACK_WILDCARD.has(prev.address);
  if (nextV4 !== prevV4) return nextV4;
  return false;
}

export function collectSessionPorts(options: {
  session: SessionEntry;
  portsByBlock: ReadonlyMap<string, BlockPortsSnapshot>;
  currentWindowId?: string;
  currentBlockId?: string;
  excludedPorts?: ReadonlySet<number>;
  portlessByPort?: ReadonlyMap<number, PortlessRouteSummary>;
}): SessionPortsResult {
  const {
    session,
    portsByBlock,
    currentWindowId,
    currentBlockId,
    excludedPorts,
    portlessByPort,
  } = options;
  const windows = session.view?.windows ?? [];
  const deduped = new Map<number, ResolvedPort>();

  for (const window of windows) {
    const inCurrentWindow = window.window_id === currentWindowId;
    for (const block of windowBlocks(window)) {
      const snapshot = portsByBlock.get(block.block_id);
      if (!snapshot) continue;
      const processByPid = new Map(
        snapshot.processes.map((proc) => [proc.pid, proc]),
      );
      const inCurrentPane = block.block_id === currentBlockId;

      for (const entry of snapshot.ports) {
        if (entry.protocol !== "tcp" || !isValidTcpPort(entry.port)) continue;
        if (excludedPorts?.has(entry.port)) continue;
        const connectHost = connectHostOf(entry.address);
        if (!connectHost) continue;
        const proc =
          entry.pid !== undefined ? processByPid.get(entry.pid) : undefined;
        const portlessRoute = portlessByPort?.get(entry.port);
        const candidate: ResolvedPort = {
          port: entry.port,
          address: entry.address,
          connectHost,
          blockId: block.block_id,
          windowId: window.window_id,
          windowLabel: window.label,
          blockLabel: block.label,
          inCurrentPane,
          inCurrentWindow,
          processName: formatPortProcessLabel(proc),
          ...(portlessRoute
            ? {
                portlessName: portlessRoute.displayName,
                portlessHost: portlessRoute.hostname,
              }
            : {}),
          cwd: proc?.cwd,
          hidden: isNoisePort(entry.port, proc, excludedPorts),
        };
        const existing = deduped.get(entry.port);
        if (!existing || isBetterCandidate(candidate, existing)) {
          deduped.set(entry.port, candidate);
        }
      }
    }
  }

  const sorted = [...deduped.values()].sort((a, b) => {
    if (a.inCurrentPane !== b.inCurrentPane) return a.inCurrentPane ? -1 : 1;
    if (a.inCurrentWindow !== b.inCurrentWindow)
      return a.inCurrentWindow ? -1 : 1;
    return a.port - b.port;
  });

  return {
    visible: sorted.filter((item) => !item.hidden),
    other: sorted.filter((item) => item.hidden),
  };
}

export function findActivePortTarget(
  portsByBlock: ReadonlyMap<string, BlockPortsSnapshot>,
  port: number,
  options: {
    preferredBlockId?: string;
    excludedPorts?: ReadonlySet<number>;
    isRemote?: (blockId: string) => boolean;
  } = {},
): ActivePortTarget | null {
  if (!isValidTcpPort(port) || options.excludedPorts?.has(port)) return null;
  let best: {
    target: ActivePortTarget;
    preferred: boolean;
    ipv4: boolean;
  } | null = null;

  for (const [blockId, snapshot] of portsByBlock) {
    if (options.isRemote?.(blockId)) continue;
    for (const entry of snapshot.ports) {
      if (entry.protocol !== "tcp" || entry.port !== port) continue;
      const connectHost = connectHostOf(entry.address);
      if (!connectHost) continue;
      const preferred = blockId === options.preferredBlockId;
      const ipv4 = IPV4_LOOPBACK_WILDCARD.has(entry.address);
      if (
        !best ||
        (preferred && !best.preferred) ||
        (preferred === best.preferred && ipv4 && !best.ipv4)
      ) {
        best = { target: { port, connectHost, blockId }, preferred, ipv4 };
      }
    }
  }

  return best?.target ?? null;
}
