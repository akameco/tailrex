import { existsSync } from "node:fs";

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

export function readTailscaleStatusSync(cli: string): TailscaleStatus | null {
  try {
    const proc = Bun.spawnSync([cli, "status", "--self", "--json"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (proc.exitCode !== 0) return null;
    return JSON.parse(proc.stdout.toString()) as TailscaleStatus;
  } catch {
    return null;
  }
}

const TAILSCALE_TIMEOUT_MS = 5_000;

export async function readTailscaleStatus(
  cli: string,
): Promise<TailscaleStatus | null> {
  try {
    const proc = Bun.spawn([cli, "status", "--self", "--json"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const timer = setTimeout(() => proc.kill(), TAILSCALE_TIMEOUT_MS);
    try {
      const [exitCode, json] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).json().catch(() => null),
      ]);
      return exitCode === 0 ? (json as TailscaleStatus | null) : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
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
