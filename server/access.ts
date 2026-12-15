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
  if (tailscaleLogin) {
    return allowedLogins.has(tailscaleLogin.toLowerCase())
      ? { ok: true, who: tailscaleLogin }
      : { ok: false, why: `login ${tailscaleLogin} is not allowed` };
  }
  const isDirectLoopback = !forwardedFor && LOOPBACK_ADDRESSES.has(address ?? "");
  return isDirectLoopback ? { ok: true, who: "local" } : { ok: false, why: "not a tailnet request from an allowed user" };
}

export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  return !!origin && URL.parse(origin)?.host === req.headers.get("host");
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
