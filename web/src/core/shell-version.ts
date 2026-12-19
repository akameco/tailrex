export const VERSION_FILE = "./version.json";
export const VERSION_META = "tailrex-version";
export const REFRESH_SHELL = "refresh-shell";
export const SHELL_UPDATED = "shell-updated";

export const CURRENT_SHELL_CACHE = "tailrex-current";
const SHELL_CACHE_PREFIX = "tailrex-shell-";
const POLICY_HEADERS = ["content-security-policy", "x-frame-options"];

export const shellCacheName = (version: string) =>
  `${SHELL_CACHE_PREFIX}${version}`;
export const isShellCache = (name: string) =>
  name.startsWith(SHELL_CACHE_PREFIX);

export const versionMetaTag = (version: string) =>
  `<meta name="${VERSION_META}" content="${version}" />`;

export const stampedVersion = (html: string) =>
  html.match(
    new RegExp(`<meta name="${VERSION_META}" content="([^"]+)"`),
  )?.[1] ?? null;

export const servedPolicy = (response: Response | undefined | null) =>
  POLICY_HEADERS.map((name) => response?.headers.get(name) ?? "").join("\n");

export function stampVersion(html: string, version: string) {
  const anchor = "<title>";
  if (!html.includes(anchor))
    throw new Error("index.html has no <title> to stamp the version before");
  return html.replace(anchor, `${versionMetaTag(version)}\n    ${anchor}`);
}

export async function versionIn(
  response: Response | undefined | null,
): Promise<string | null> {
  if (!response?.ok) return null;
  const body: unknown = await response.json().catch(() => null);
  const version = (body as { version?: unknown } | null)?.version;
  return typeof version === "string" ? version : null;
}
