export const VERSION_FILE = "./version.json";
export const VERSION_META = "rex-web-version";
export const REFRESH_SHELL = "refresh-shell";
export const SHELL_UPDATED = "shell-updated";

export const versionMetaTag = (version: string) => `<meta name="${VERSION_META}" content="${version}" />`;

export function stampVersion(html: string, version: string) {
  const anchor = "<title>";
  if (!html.includes(anchor)) throw new Error("index.html has no <title> to stamp the version before");
  return html.replace(anchor, `${versionMetaTag(version)}\n    ${anchor}`);
}

export async function versionIn(response: Response | undefined | null): Promise<string | null> {
  if (!response?.ok) return null;
  const body: unknown = await response.json().catch(() => null);
  const version = (body as { version?: unknown } | null)?.version;
  return typeof version === "string" ? version : null;
}
