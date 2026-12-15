import { $ } from "bun";
import { forbidden } from "./http";

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export type Access = { ok: true; who: string } | { ok: false; why: string };

export type Requester = {
  tailscaleLogin: string | null;
  forwardedFor: string | null;
  address: string | undefined;
};

export function parseLogins(commaSeparated: string): Set<string> {
  return new Set(
    commaSeparated
      .split(",")
      .map((login) => login.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function checkAccess({ tailscaleLogin, forwardedFor, address }: Requester, allowedLogins: ReadonlySet<string>): Access {
  const isLoopback = LOOPBACK_ADDRESSES.has(address ?? "");
  if (tailscaleLogin) {
    if (!isLoopback) return { ok: false, why: "not a loopback request" };
    return allowedLogins.has(tailscaleLogin.toLowerCase())
      ? { ok: true, who: tailscaleLogin }
      : { ok: false, why: `login ${tailscaleLogin} is not allowed` };
  }
  return !forwardedFor && isLoopback ? { ok: true, who: "local" } : { ok: false, why: "not a tailnet request from an allowed user" };
}

export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (!origin || !host) return false;
  const parsed = URL.parse(origin);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return false;
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwardedProto === "https" && parsed.protocol !== "https:") return false;
  return parsed.host === host;
}

export async function tailscaleSelfLogin(): Promise<string | null> {
  try {
    const status = await $`tailscale status --self --json`.quiet().nothrow().json();
    return status.User?.[status.Self?.UserID]?.LoginName ?? null;
  } catch {
    return null;
  }
}

type AddressLookup = { requestIP(req: Request): { address: string } | null };
type Handler<S, R> = (req: Request, server: S) => R;
type HandlerFor<S, R> = (req: Request, who: string, server: S) => R;

export function createGuards(allowedLogins: ReadonlySet<string>) {
  const requesterOf = (req: Request, server: AddressLookup): Requester => ({
    tailscaleLogin: req.headers.get("tailscale-user-login"),
    forwardedFor: req.headers.get("x-forwarded-for"),
    address: server.requestIP(req)?.address,
  });

  const authorized =
    <S extends AddressLookup, R>(handle: HandlerFor<S, R>): Handler<S, R | Response> =>
    (req, server) => {
      const access = checkAccess(requesterOf(req, server), allowedLogins);
      return access.ok ? handle(req, access.who, server) : forbidden(access.why);
    };

  const sameOriginOnly =
    <S, R>(handle: HandlerFor<S, R>): HandlerFor<S, R | Response> =>
    (req, who, server) =>
      isSameOrigin(req) ? handle(req, who, server) : forbidden("bad origin");

  return { authorized, sameOriginOnly };
}
