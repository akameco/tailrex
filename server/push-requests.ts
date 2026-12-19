import type { NewSubscription } from "./notify";
import { fromBase64Url } from "./webpush";

type Untrusted = { [key: string]: unknown } | null | undefined;

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const P256_PUBLIC_KEY_BYTES = 65;
const P256_UNCOMPRESSED_PREFIX = 0x04;
const AUTH_SECRET_BYTES = 16;

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

function tryDecodeBase64Url(value: string) {
  try {
    return fromBase64Url(value);
  } catch {
    return null;
  }
}

function isValidP256PublicKey(value: unknown): value is string {
  if (!isNonEmptyString(value) || !BASE64URL_PATTERN.test(value)) return false;
  const decoded = tryDecodeBase64Url(value);
  return (
    decoded !== null &&
    decoded.byteLength === P256_PUBLIC_KEY_BYTES &&
    decoded[0] === P256_UNCOMPRESSED_PREFIX
  );
}

function isValidAuthSecret(value: unknown): value is string {
  if (!isNonEmptyString(value) || !BASE64URL_PATTERN.test(value)) return false;
  const decoded = tryDecodeBase64Url(value);
  return decoded !== null && decoded.byteLength === AUTH_SECRET_BYTES;
}

export function parseEndpoint(body: unknown): string | null {
  const endpoint = (body as Untrusted)?.endpoint;
  if (typeof endpoint !== "string") return null;
  const parsed = URL.parse(endpoint);
  return parsed?.protocol === "https:" && parsed.hostname.length > 0
    ? endpoint
    : null;
}

export function parseSubscription(body: unknown): NewSubscription | null {
  const endpoint = parseEndpoint(body);
  const keys = (body as Untrusted)?.keys as Untrusted;
  if (
    !endpoint ||
    !isValidP256PublicKey(keys?.p256dh) ||
    !isValidAuthSecret(keys?.auth)
  )
    return null;
  return {
    endpoint,
    keys: { p256dh: keys.p256dh, auth: keys.auth },
    lang: (body as Untrusted)?.lang,
  };
}

export function parsePromptAnswer(
  body: unknown,
): { token: string; action: string } | null {
  const { token, action } = (body as Untrusted) ?? {};
  return isNonEmptyString(token) && isNonEmptyString(action)
    ? { token, action }
    : null;
}
