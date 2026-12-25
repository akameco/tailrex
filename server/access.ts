import { forbidden } from "./http";
import { tailscaleSelfLogin } from "./tailscale";

export { tailscaleSelfLogin };

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const DEFAULT_LOGIN_REFRESH_MS = 5_000;

export const isLoopbackHost = (host: string) =>
  host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);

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

export function checkAccess(
  { tailscaleLogin, forwardedFor, address }: Requester,
  allowedLogins: ReadonlySet<string>,
): Access {
  const isLoopback = LOOPBACK_ADDRESSES.has(address ?? "");
  if (tailscaleLogin) {
    if (!isLoopback) return { ok: false, why: "not a loopback request" };
    return allowedLogins.has(tailscaleLogin.toLowerCase())
      ? { ok: true, who: tailscaleLogin }
      : { ok: false, why: `login ${tailscaleLogin} is not allowed` };
  }
  return !forwardedFor && isLoopback
    ? { ok: true, who: "local" }
    : { ok: false, why: "not a tailnet request from an allowed user" };
}

export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (!origin || !host) return false;
  const parsed = URL.parse(origin);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:"))
    return false;
  const forwardedProto = req.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  if (forwardedProto === "https" && parsed.protocol !== "https:") return false;
  return parsed.host === host;
}

export function createLoginRefresher(
  allowedLogins: Set<string>,
  options: {
    fetchLogin?: () => Promise<string | null>;
    intervalMs?: number;
  } = {},
): { stop(): void; refreshNow(): Promise<boolean> } {
  const fetchLogin = options.fetchLogin ?? (() => tailscaleSelfLogin());
  const intervalMs = options.intervalMs ?? DEFAULT_LOGIN_REFRESH_MS;
  let stopped = false;
  let inflight: Promise<boolean> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  function stop() {
    stopped = true;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  async function refreshNow(): Promise<boolean> {
    if (allowedLogins.size > 0) {
      stop();
      return true;
    }
    if (stopped) return false;
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const login = await fetchLogin();
        if (!login) return false;
        for (const parsed of parseLogins(login)) allowedLogins.add(parsed);
        if (allowedLogins.size > 0) {
          stop();
          return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  if (allowedLogins.size === 0 && intervalMs > 0) {
    timer = setInterval(() => void refreshNow(), intervalMs);
    timer.unref?.();
  }

  return { stop, refreshNow };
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
    <S extends AddressLookup, R>(
      handle: HandlerFor<S, R>,
    ): Handler<S, R | Response> =>
    (req, server) => {
      const access = checkAccess(requesterOf(req, server), allowedLogins);
      return access.ok
        ? handle(req, access.who, server)
        : forbidden(access.why);
    };

  const sameOriginOnly =
    <S, R>(handle: HandlerFor<S, R>): HandlerFor<S, R | Response> =>
    (req, who, server) =>
      isSameOrigin(req) ? handle(req, who, server) : forbidden("bad origin");

  return { authorized, sameOriginOnly };
}
