export type LoopbackLink = { hostname: string; port: number; path: string };

const DEFAULT_PORTS: Record<string, number> = { "http:": 80, "https:": 443 };

export function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "[::1]" ||
    hostname === "[::]" ||
    hostname === "0.0.0.0" ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname)
  );
}

export function parseLoopbackLink(url: string): LoopbackLink | null {
  const parsed = URL.parse(url);
  if (!parsed || !isLoopbackHost(parsed.hostname)) return null;
  const defaultPort = DEFAULT_PORTS[parsed.protocol];
  if (defaultPort === undefined) return null;
  return {
    hostname: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : defaultPort,
    path: `${parsed.pathname}${parsed.search}${parsed.hash}`,
  };
}

export function showsDestination(shownText: string, url: string): boolean {
  const destination = URL.parse(url)?.href;
  const shown = shownText.replace(/\s+/g, "");
  return (
    destination !== undefined &&
    [shown, `http://${shown}`].some(
      (candidate) => URL.parse(candidate)?.href === destination,
    )
  );
}

export function loopbackLinkPort(
  link: LoopbackLink,
  portlessRoutes: Iterable<{ hostname: string; port: number }>,
): number {
  for (const route of portlessRoutes)
    if (route.hostname === link.hostname) return route.port;
  return link.port;
}
