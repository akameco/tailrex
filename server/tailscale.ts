import { existsSync } from "node:fs";
import { isValidTcpPort } from "../web/src/core/ports";

export const TAILSCALE_APP_CLI =
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

const CANDIDATE_PATHS = [
  TAILSCALE_APP_CLI,
  "/opt/homebrew/bin/tailscale",
  "/usr/local/bin/tailscale",
] as const;

export type TailscaleStatus = {
  Self?: {
    DNSName?: string;
    UserID?: string | number;
  };
  User?: Record<string, { LoginName?: string }>;
};

export type TailscaleServeHandler = {
  Proxy?: string;
  Path?: string;
  Text?: string;
};

export type TailscaleServeStatus = {
  TCP?: Record<
    string,
    { HTTPS?: boolean; HTTP?: boolean; TCPForward?: string }
  >;
  Web?: Record<string, { Handlers?: Record<string, TailscaleServeHandler> }>;
};

export type TailscaleServeInspection = {
  ownedHttpsPorts: Set<number>;
  occupiedPorts: Set<number>;
};

export function findTailscaleCli(
  deps: {
    which?: (cmd: string) => string | null;
    exists?: (path: string) => boolean;
  } = {},
): string | null {
  const which = deps.which ?? ((cmd: string) => Bun.which(cmd));
  const exists = deps.exists ?? existsSync;
  const onPath = which("tailscale");
  if (onPath) return onPath;
  for (const candidate of CANDIDATE_PATHS) {
    if (exists(candidate)) return candidate;
  }
  return null;
}

function parseTcpPortKey(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const port = Number(raw);
  return isValidTcpPort(port) ? port : null;
}

function parseWebHostPort(hostPort: string): number {
  const lastColon = hostPort.lastIndexOf(":");
  const lastBracket = hostPort.lastIndexOf("]");
  if (lastColon > lastBracket) {
    const parsed = parseTcpPortKey(hostPort.slice(lastColon + 1));
    if (parsed !== null) return parsed;
  }
  return 443;
}

export function inspectTailscaleServePorts(
  status: TailscaleServeStatus | null,
  ownedProxyUrl: string,
): TailscaleServeInspection {
  const ownedHttpsPorts = new Set<number>();
  const occupiedPorts = new Set<number>();
  if (!status || typeof status !== "object") {
    return { ownedHttpsPorts, occupiedPorts };
  }

  const normalizedProxy = ownedProxyUrl.replace(/\/+$/, "");

  for (const key of Object.keys(status.TCP ?? {})) {
    const port = parseTcpPortKey(key);
    if (port !== null) occupiedPorts.add(port);
  }

  const webEntriesByPort = new Map<
    number,
    { Handlers?: Record<string, TailscaleServeHandler> }[]
  >();
  for (const [hostPort, entry] of Object.entries(status.Web ?? {})) {
    if (!entry || typeof entry !== "object") continue;
    const port = parseWebHostPort(hostPort);
    occupiedPorts.add(port);
    const list = webEntriesByPort.get(port) ?? [];
    list.push(entry);
    webEntriesByPort.set(port, list);
  }

  for (const port of occupiedPorts) {
    const tcp = status.TCP?.[String(port)];
    if (!tcp || tcp.HTTPS !== true) continue;
    const entries = webEntriesByPort.get(port);
    if (!entries || entries.length === 0) continue;
    const allOwned = entries.every((entry) => {
      const handlers = entry.Handlers;
      if (!handlers || typeof handlers !== "object") return false;
      const paths = Object.keys(handlers);
      if (paths.length !== 1 || paths[0] !== "/") return false;
      const root = handlers["/"];
      return (
        typeof root?.Proxy === "string" &&
        root.Proxy.replace(/\/+$/, "") === normalizedProxy
      );
    });
    if (allOwned) ownedHttpsPorts.add(port);
  }

  return { ownedHttpsPorts, occupiedPorts };
}

function spawnJsonSync<T>(args: string[]): T | null {
  try {
    const proc = Bun.spawnSync(args, {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (proc.exitCode !== 0) return null;
    return JSON.parse(proc.stdout.toString()) as T;
  } catch {
    return null;
  }
}

const TAILSCALE_TIMEOUT_MS = 5_000;

async function spawnJson<T>(args: string[]): Promise<T | null> {
  try {
    const proc = Bun.spawn(args, {
      stdout: "pipe",
      stderr: "pipe",
    });
    const timer = setTimeout(() => proc.kill(), TAILSCALE_TIMEOUT_MS);
    try {
      const [exitCode, json] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).json().catch(() => null),
      ]);
      return exitCode === 0 ? (json as T | null) : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

async function spawnBool(args: string[]): Promise<boolean> {
  try {
    const proc = Bun.spawn(args, {
      stdout: "ignore",
      stderr: "pipe",
    });
    const timer = setTimeout(() => proc.kill(), TAILSCALE_TIMEOUT_MS);
    try {
      return (await proc.exited) === 0;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

export function readTailscaleStatusSync(cli: string): TailscaleStatus | null {
  return spawnJsonSync<TailscaleStatus>([cli, "status", "--self", "--json"]);
}

export function readTailscaleStatus(
  cli: string,
): Promise<TailscaleStatus | null> {
  return spawnJson<TailscaleStatus>([cli, "status", "--self", "--json"]);
}

export function readTailscaleServeStatusSync(
  cli: string,
): TailscaleServeStatus | null {
  return spawnJsonSync<TailscaleServeStatus>([
    cli,
    "serve",
    "status",
    "--json",
  ]);
}

export function readTailscaleServeStatus(
  cli: string,
): Promise<TailscaleServeStatus | null> {
  return spawnJson<TailscaleServeStatus>([cli, "serve", "status", "--json"]);
}

export function publishTailscaleServeHttps(
  cli: string,
  httpsPort: number,
  targetUrl: string,
): Promise<boolean> {
  return spawnBool([cli, "serve", "--bg", `--https=${httpsPort}`, targetUrl]);
}

export function unpublishTailscaleServeHttps(
  cli: string,
  httpsPort: number,
): Promise<boolean> {
  return spawnBool([cli, "serve", `--https=${httpsPort}`, "off"]);
}

export function unpublishTailscaleServeHttpsSync(
  cli: string,
  httpsPort: number,
): boolean {
  try {
    const proc = Bun.spawnSync([cli, "serve", `--https=${httpsPort}`, "off"], {
      stdout: "ignore",
      stderr: "pipe",
    });
    return proc.exitCode === 0;
  } catch {
    return false;
  }
}

export function loginFromStatus(status: TailscaleStatus | null): string | null {
  if (!status?.Self?.UserID || !status.User) return null;
  const login = status.User[String(status.Self.UserID)]?.LoginName;
  return typeof login === "string" && login.length > 0 ? login : null;
}

export function dnsNameFromStatus(status: TailscaleStatus | null): string {
  return String(status?.Self?.DNSName ?? "").replace(/\.$/, "");
}

export async function tailscaleSelfLogin(
  cli?: string | null,
): Promise<string | null> {
  const resolved = cli === undefined ? findTailscaleCli() : cli;
  if (!resolved) return null;
  return loginFromStatus(await readTailscaleStatus(resolved));
}

export function tailscaleSelfDnsName(cli?: string | null): string {
  const resolved = cli === undefined ? findTailscaleCli() : cli;
  if (!resolved) return "";
  return dnsNameFromStatus(readTailscaleStatusSync(resolved));
}
