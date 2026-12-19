import { expect, test } from "bun:test";
import {
  encryptPayload,
  fromBase64Url,
  generateVapidKeys,
  toBase64Url,
  vapidAuthorization,
} from "../server/webpush";

// RFC 8291 Appendix A
const RFC8291 = {
  plaintext: "When I grow up, I want to be a watermelon",
  asPublic:
    "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  uaPublic:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  authSecret: "BTBZMqHH6r4Tts7J_aSIgg",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

const jwkOf = (rawPublic: string, d?: string) => {
  const bytes = fromBase64Url(rawPublic);
  return {
    kty: "EC",
    crv: "P-256",
    x: toBase64Url(bytes.subarray(1, 33)),
    y: toBase64Url(bytes.subarray(33, 65)),
    ...(d && { d }),
  };
};

test("encrypts the RFC 8291 example byte for byte", async () => {
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    jwkOf(RFC8291.asPublic, RFC8291.asPrivate),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  const body = await encryptPayload(
    {
      endpoint: "https://push.example.net/x",
      keys: { p256dh: RFC8291.uaPublic, auth: RFC8291.authSecret },
    },
    RFC8291.plaintext,
    { publicKey: fromBase64Url(RFC8291.asPublic), privateKey },
    fromBase64Url(RFC8291.salt),
  );
  expect(toBase64Url(body)).toBe(RFC8291.body);
});

test("signs a VAPID token the public key verifies", async () => {
  const vapid = await generateVapidKeys();
  const header = await vapidAuthorization(
    "https://fcm.googleapis.com/fcm/send/abc",
    vapid,
    "mailto:a@example.com",
    1_000_000,
  );
  const [, token, key] = header.match(/^vapid t=([^,]+), k=(.+)$/)!;
  expect(key).toBe(vapid.publicKey);
  const [head, claims, signature] = token!.split(".");
  expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toEqual({
    aud: "https://fcm.googleapis.com",
    exp: 1000 + 12 * 3600,
    sub: "mailto:a@example.com",
  });
  const verifier = await crypto.subtle.importKey(
    "jwk",
    jwkOf(vapid.publicKey),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    verifier,
    fromBase64Url(signature!),
    new TextEncoder().encode(`${head}.${claims}`),
  );
  expect(valid).toBe(true);
});

test("rejects oversized payloads with UTF-8 byte count and invalid subscriber keys", async () => {
  const huge = "あ".repeat(1400);
  await expect(
    encryptPayload(
      {
        endpoint: "https://push.example.net/x",
        keys: { p256dh: RFC8291.uaPublic, auth: RFC8291.authSecret },
      },
      huge,
    ),
  ).rejects.toThrow("push payload too large: 4200 bytes");

  await expect(
    encryptPayload(
      {
        endpoint: "https://push.example.net/x",
        keys: { p256dh: "AAAA", auth: RFC8291.authSecret },
      },
      "hi",
    ),
  ).rejects.toThrow("invalid subscriber public key");
});
