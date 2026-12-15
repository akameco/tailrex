import type { NewSubscription } from "./notify";

type Untrusted = { [key: string]: unknown } | null | undefined;

const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value.length > 0;

export function parseEndpoint(body: unknown): string | null {
  const endpoint = (body as Untrusted)?.endpoint;
  return typeof endpoint === "string" && endpoint.startsWith("https://") ? endpoint : null;
}

export function parseSubscription(body: unknown): NewSubscription | null {
  const endpoint = parseEndpoint(body);
  const keys = (body as Untrusted)?.keys as Untrusted;
  if (!endpoint || !isNonEmptyString(keys?.p256dh) || !isNonEmptyString(keys?.auth)) return null;
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, lang: (body as Untrusted)?.lang };
}

export function parsePromptAnswer(body: unknown): { token: string; action: string } | null {
  const { token, action } = (body as Untrusted) ?? {};
  return typeof token === "string" && typeof action === "string" ? { token, action } : null;
}
