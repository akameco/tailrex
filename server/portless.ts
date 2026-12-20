import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isValidTcpPort } from "../web/src/core/ports";

export type PortlessRoute = {
  hostname: string;
  displayName: string;
  port: number;
  pid?: number;
  registeredAt?: number;
};

export type PortlessSnapshot = {
  routesByPort: ReadonlyMap<number, PortlessRoute>;
  routesByHostname: ReadonlyMap<string, PortlessRoute>;
  proxyPorts: ReadonlySet<number>;
  tls: boolean;
};

const DEFAULT_CACHE_TTL_MS = 1_000;
const SYSTEM_PORTLESS_STATE_DIR = "/tmp/portless";

export function stripLocalhostSuffix(hostname: string): string {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (normalized.endsWith(".localhost")) {
    return normalized.slice(0, -".localhost".length);
  }
  return normalized;
}

function normalizeHostname(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase().replace(/\.$/, "");
  return normalized.length > 0 ? normalized : null;
}

function isNewerRoute(next: PortlessRoute, current: PortlessRoute): boolean {
  const nextAt = next.registeredAt ?? -1;
  const currentAt = current.registeredAt ?? -1;
  return nextAt >= currentAt;
}

function insertRoute(
  byHostname: Map<string, PortlessRoute>,
  byPort: Map<number, PortlessRoute>,
  route: PortlessRoute,
): void {
  const existingByHost = byHostname.get(route.hostname);
  if (existingByHost && !isNewerRoute(route, existingByHost)) return;
  if (existingByHost && existingByHost.port !== route.port) {
    if (byPort.get(existingByHost.port) === existingByHost) {
      byPort.delete(existingByHost.port);
    }
  }

  const existingByPort = byPort.get(route.port);
  if (existingByPort && !isNewerRoute(route, existingByPort)) return;
  if (existingByPort && existingByPort.hostname !== route.hostname) {
    if (byHostname.get(existingByPort.hostname) === existingByPort) {
      byHostname.delete(existingByPort.hostname);
    }
  }

  byHostname.set(route.hostname, route);
  byPort.set(route.port, route);
}

export function parsePortlessRoutes(raw: unknown): PortlessRoute[] {
  if (!Array.isArray(raw)) return [];
  const byHostname = new Map<string, PortlessRoute>();
  const byPort = new Map<number, PortlessRoute>();

  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    if (entry.retired === true) continue;
    const hostname = normalizeHostname(entry.hostname);
    if (!hostname || !isValidTcpPort(entry.port)) continue;

    const route: PortlessRoute = {
      hostname,
      displayName: stripLocalhostSuffix(hostname),
      port: entry.port,
      ...(typeof entry.pid === "number" && Number.isInteger(entry.pid)
        ? { pid: entry.pid }
        : {}),
      ...(typeof entry.registeredAt === "number" &&
      Number.isFinite(entry.registeredAt)
        ? { registeredAt: entry.registeredAt }
        : {}),
    };
    insertRoute(byHostname, byPort, route);
  }

  return [...byHostname.values()];
}

export function resolvePortlessStateDirs(
  env: Record<string, string | undefined> = process.env,
  home = homedir(),
): string[] {
  const configured = env.PORTLESS_STATE_DIR?.trim();
  if (configured) return [configured];
  return [join(home, ".portless"), SYSTEM_PORTLESS_STATE_DIR];
}

function readTextSafe(path: string): string | null {
  try {
    if (!existsSync(path)) return null;
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

export function readPortlessSnapshot(
  options: { dirs?: readonly string[] } = {},
): PortlessSnapshot {
  const dirs = options.dirs ?? resolvePortlessStateDirs();
  const byHostname = new Map<string, PortlessRoute>();
  const byPort = new Map<number, PortlessRoute>();
  const proxyPorts = new Set<number>();
  let tls = false;

  for (const dir of dirs) {
    if (!existsSync(dir)) continue;

    const routesRaw = readTextSafe(join(dir, "routes.json"));
    if (routesRaw !== null) {
      try {
        for (const route of parsePortlessRoutes(JSON.parse(routesRaw))) {
          insertRoute(byHostname, byPort, route);
        }
      } catch {
        // Ignore corrupt or mid-write routes.json.
      }
    }

    const proxyPortRaw = readTextSafe(join(dir, "proxy.port"));
    if (proxyPortRaw !== null) {
      const parsedPort = Number(proxyPortRaw.trim());
      if (isValidTcpPort(parsedPort)) proxyPorts.add(parsedPort);
    }

    const proxyTlsRaw = readTextSafe(join(dir, "proxy.tls"))
      ?.trim()
      .toLowerCase();
    if (proxyTlsRaw === "1" || proxyTlsRaw === "true") {
      tls = true;
    }
  }

  return {
    routesByPort: byPort,
    routesByHostname: byHostname,
    proxyPorts,
    tls,
  };
}

export function createPortlessReader(
  options: {
    dirs?: readonly string[];
    ttlMs?: number;
    now?: () => number;
  } = {},
): () => PortlessSnapshot {
  const ttlMs = options.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  const now = options.now ?? Date.now;
  let cached: { at: number; snapshot: PortlessSnapshot } | null = null;

  return () => {
    const current = now();
    if (cached && current - cached.at < ttlMs) {
      return cached.snapshot;
    }
    const snapshot = readPortlessSnapshot({ dirs: options.dirs });
    cached = { at: current, snapshot };
    return snapshot;
  };
}
