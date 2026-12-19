// Web Push (RFC 8030) with VAPID (RFC 8292) and aes128gcm payload encryption (RFC 8291), on WebCrypto.

export type PushSubscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};
export type VapidKeys = { publicKey: string; privateKey: string };
export type PushOptions = {
  vapid: VapidKeys;
  subject: string;
  ttl: number;
  urgency?: "very-low" | "low" | "normal" | "high";
};

const P256 = { name: "ECDH", namedCurve: "P-256" } as const;
const P256_PUBLIC_KEY_BYTES = 65;
const P256_UNCOMPRESSED_PREFIX = 0x04;
const RECORD_SIZE = 4096;
const LAST_RECORD_DELIMITER = 2;
const VAPID_LIFETIME_SECONDS = 12 * 60 * 60;
const PUSH_TIMEOUT_MS = 15_000;
const MAX_VAPID_KEY_CACHE = 8;

type Bytes = Uint8Array<ArrayBuffer>;

const encoder = new TextEncoder();
export const fromBase64Url = (text: string): Bytes =>
  Uint8Array.fromBase64(text, { alphabet: "base64url" }) as Bytes;
export const toBase64Url = (bytes: Uint8Array | ArrayBuffer) =>
  (bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes).toBase64({
    alphabet: "base64url",
    omitPadding: true,
  });

const JWT_HEADER_B64 = toBase64Url(
  encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })),
);
const vapidKeyCache = new Map<string, Promise<CryptoKey>>();

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(
    parts.reduce((length, part) => length + part.length, 0),
  );
  parts.reduce(
    (offset, part) => (out.set(part, offset), offset + part.length),
    0,
  );
  return out;
}

const hkdfKey = (secret: Bytes) =>
  crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);

async function deriveHkdf(
  key: CryptoKey,
  salt: Bytes,
  info: Bytes,
  bytes: number,
): Promise<Bytes> {
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt, info },
      key,
      bytes * 8,
    ),
  );
}

async function hkdf(
  salt: Bytes,
  secret: Bytes,
  info: Bytes,
  bytes: number,
): Promise<Bytes> {
  return deriveHkdf(await hkdfKey(secret), salt, info, bytes);
}

export async function generateVapidKeys(): Promise<VapidKeys> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign"],
  );
  const publicKey = await crypto.subtle.exportKey("raw", pair.publicKey);
  const { d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return { publicKey: toBase64Url(publicKey), privateKey: d! };
}

function publicJwk(rawPublicKey: Bytes) {
  if (
    rawPublicKey.byteLength !== P256_PUBLIC_KEY_BYTES ||
    rawPublicKey[0] !== P256_UNCOMPRESSED_PREFIX
  ) {
    throw new Error("invalid P-256 public key");
  }
  return {
    kty: "EC",
    crv: "P-256",
    x: toBase64Url(rawPublicKey.subarray(1, 33)),
    y: toBase64Url(rawPublicKey.subarray(33, 65)),
  };
}

function getVapidSigningKey(vapid: VapidKeys): Promise<CryptoKey> {
  const cacheKey = `${vapid.publicKey}:${vapid.privateKey}`;
  const cached = vapidKeyCache.get(cacheKey);
  if (cached) return cached;
  const jwk = {
    ...publicJwk(fromBase64Url(vapid.publicKey)),
    d: vapid.privateKey,
  };
  const promise = crypto.subtle
    .importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, [
      "sign",
    ])
    .catch((err) => {
      vapidKeyCache.delete(cacheKey);
      throw err;
    });
  if (vapidKeyCache.size >= MAX_VAPID_KEY_CACHE) {
    const oldest = vapidKeyCache.keys().next().value;
    if (oldest !== undefined) vapidKeyCache.delete(oldest);
  }
  vapidKeyCache.set(cacheKey, promise);
  return promise;
}

export async function vapidAuthorization(
  endpoint: string,
  vapid: VapidKeys,
  subject: string,
  now = Date.now(),
) {
  const key = await getVapidSigningKey(vapid);
  const claims = {
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + VAPID_LIFETIME_SECONDS,
    sub: subject,
  };
  const unsigned = `${JWT_HEADER_B64}.${toBase64Url(encoder.encode(JSON.stringify(claims)))}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    encoder.encode(unsigned),
  );
  return `vapid t=${unsigned}.${toBase64Url(signature)}, k=${vapid.publicKey}`;
}

/** Encrypts one record for the subscriber. `sender` and `salt` are fixed only by tests. */
export async function encryptPayload(
  subscription: PushSubscription,
  payload: string,
  sender?: { publicKey: Bytes; privateKey: CryptoKey },
  salt: Bytes = crypto.getRandomValues(new Uint8Array(16)),
): Promise<Bytes> {
  const uaPublic = fromBase64Url(subscription.keys.p256dh);
  if (
    uaPublic.byteLength !== P256_PUBLIC_KEY_BYTES ||
    uaPublic[0] !== P256_UNCOMPRESSED_PREFIX
  ) {
    throw new Error("invalid subscriber public key");
  }
  const authSecret = fromBase64Url(subscription.keys.auth);
  if (!sender) {
    const pair = await crypto.subtle.generateKey(P256, true, ["deriveBits"]);
    sender = {
      publicKey: new Uint8Array(
        await crypto.subtle.exportKey("raw", pair.publicKey),
      ),
      privateKey: pair.privateKey,
    };
  }
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, P256, false, []);
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: uaKey },
      sender.privateKey,
      256,
    ),
  );
  const ikm = await hkdf(
    authSecret,
    ecdhSecret,
    concat(encoder.encode("WebPush: info\0"), uaPublic, sender.publicKey),
    32,
  );
  const prk = await hkdfKey(ikm);
  const [cek, nonce] = await Promise.all([
    deriveHkdf(prk, salt, encoder.encode("Content-Encoding: aes128gcm\0"), 16),
    deriveHkdf(prk, salt, encoder.encode("Content-Encoding: nonce\0"), 12),
  ]);

  const plaintext = concat(
    encoder.encode(payload),
    Uint8Array.of(LAST_RECORD_DELIMITER),
  );
  if (plaintext.length + 16 > RECORD_SIZE)
    throw new Error(`push payload too large: ${plaintext.length - 1} bytes`);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, [
    "encrypt",
  ]);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, plaintext),
  );

  const header = new Uint8Array(16 + 4 + 1);
  header.set(salt);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = sender.publicKey.length;
  return concat(header, sender.publicKey, ciphertext);
}

export async function sendPush(
  subscription: PushSubscription,
  payload: string,
  options: PushOptions,
): Promise<Response> {
  const [authorization, body] = await Promise.all([
    vapidAuthorization(subscription.endpoint, options.vapid, options.subject),
    encryptPayload(subscription, payload),
  ]);
  return fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      Authorization: authorization,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(options.ttl),
      ...(options.urgency && { Urgency: options.urgency }),
    },
    body,
    signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
  });
}
