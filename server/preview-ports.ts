import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isValidTcpPort } from "../web/src/core/ports";
import { OWNER_ONLY_DIR, writeOwnerOnlyFileSync } from "./fs-utils";

export const PORTLESS_HTTPS_PORT_BASE = 7450;
export const PORTLESS_HTTPS_PORT_MAX = 7999;
export const DEFAULT_PREVIEW_MAX_PORTS = 8;
export const DEFAULT_PREVIEW_IDLE_PRUNE_MS = 30 * 60_000;
export const PRIVILEGED_PORT_MAX = 1023;
export const PORTLESS_MAP_FILE = "preview-portless.json";

const MAX_TCP_PORT = 65535;
const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

export function loadPortlessPortMap(stateDir: string): Map<string, number> {
  const path = join(stateDir, PORTLESS_MAP_FILE);
  const result = new Map<string, number>();
  if (!existsSync(path)) return result;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return result;
    }
    for (const [host, port] of Object.entries(parsed)) {
      const normalized = host.trim().toLowerCase();
      if (!normalized || !isValidTcpPort(port) || port <= PRIVILEGED_PORT_MAX) {
        continue;
      }
      result.set(normalized, port);
    }
  } catch {
    return result;
  }
  return result;
}

export function savePortlessPortMap(
  stateDir: string,
  map: ReadonlyMap<string, number>,
): void {
  mkdirSync(stateDir, { recursive: true, mode: OWNER_ONLY_DIR });
  const sortedEntries = [...map.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const payload = Object.fromEntries(sortedEntries);
  writeOwnerOnlyFileSync(
    join(stateDir, PORTLESS_MAP_FILE),
    `${JSON.stringify(payload, null, 2)}\n`,
  );
}

export function preferredPortlessHttpsPort(hostname: string): number {
  const normalized = hostname.trim().toLowerCase();
  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  const span = PORTLESS_HTTPS_PORT_MAX - PORTLESS_HTTPS_PORT_BASE + 1;
  return PORTLESS_HTTPS_PORT_BASE + (hash % span);
}

export type ChooseHttpsPortOptions = {
  localPort: number;
  portlessHost?: string;
  fallbackBasePort: number;
  reservedPorts: ReadonlySet<number>;
  occupiedExternalPorts: ReadonlySet<number>;
  activeHttpsPorts: ReadonlySet<number>;
  persistedPortlessPorts?: ReadonlyMap<string, number>;
};

export type ChooseHttpsPortResult = {
  httpsPort: number;
  persistedChanged: boolean;
};

export function chooseHttpsPort(
  options: ChooseHttpsPortOptions,
): ChooseHttpsPortResult {
  const {
    localPort,
    portlessHost,
    fallbackBasePort,
    reservedPorts,
    occupiedExternalPorts,
    activeHttpsPorts,
    persistedPortlessPorts,
  } = options;

  const isUsable = (port: number) =>
    isValidTcpPort(port) &&
    port > PRIVILEGED_PORT_MAX &&
    !reservedPorts.has(port) &&
    !occupiedExternalPorts.has(port) &&
    !activeHttpsPorts.has(port);

  const persistedPortSet = new Set<number>(
    persistedPortlessPorts ? persistedPortlessPorts.values() : [],
  );

  if (portlessHost) {
    const normalizedHost = portlessHost.trim().toLowerCase();
    const remembered = persistedPortlessPorts?.get(normalizedHost);
    if (remembered !== undefined && isUsable(remembered)) {
      return { httpsPort: remembered, persistedChanged: false };
    }

    const span = PORTLESS_HTTPS_PORT_MAX - PORTLESS_HTTPS_PORT_BASE + 1;
    const startOffset =
      preferredPortlessHttpsPort(normalizedHost) - PORTLESS_HTTPS_PORT_BASE;

    for (const avoidPersisted of [true, false]) {
      for (let i = 0; i < span; i++) {
        const candidate = PORTLESS_HTTPS_PORT_BASE + ((startOffset + i) % span);
        if (!isUsable(candidate)) continue;
        if (avoidPersisted && persistedPortSet.has(candidate)) continue;
        return {
          httpsPort: candidate,
          persistedChanged: remembered !== candidate,
        };
      }
    }

    for (
      let p = Math.max(PRIVILEGED_PORT_MAX + 1, fallbackBasePort);
      p <= MAX_TCP_PORT;
      p++
    ) {
      if (isUsable(p)) {
        return { httpsPort: p, persistedChanged: remembered !== p };
      }
    }
    return { httpsPort: fallbackBasePort, persistedChanged: false };
  }

  if (isUsable(localPort)) {
    return { httpsPort: localPort, persistedChanged: false };
  }

  const startFallback = Math.max(PRIVILEGED_PORT_MAX + 1, fallbackBasePort);
  for (const avoidPersisted of [true, false]) {
    for (let p = startFallback; p <= MAX_TCP_PORT; p++) {
      if (!isUsable(p)) continue;
      if (avoidPersisted && persistedPortSet.has(p)) continue;
      return { httpsPort: p, persistedChanged: false };
    }
  }

  return { httpsPort: fallbackBasePort, persistedChanged: false };
}

export function pickEvictionCandidate<
  T extends { stoppedSince: number | null; lastAccessedAt: number },
>(routes: readonly T[]): T | null {
  let best: T | null = null;
  for (const route of routes) {
    if (!best) {
      best = route;
      continue;
    }
    const routeStopped = route.stoppedSince !== null;
    const bestStopped = best.stoppedSince !== null;
    if (routeStopped !== bestStopped) {
      if (routeStopped) best = route;
      continue;
    }
    if (routeStopped && bestStopped) {
      if (route.stoppedSince! < best.stoppedSince!) best = route;
      continue;
    }
    if (route.lastAccessedAt < best.lastAccessedAt) {
      best = route;
    }
  }
  return best;
}
