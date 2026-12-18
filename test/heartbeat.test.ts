import { expect, test } from "bun:test";
import { servedPolicy, shellCacheName, stampVersion, stampedVersion, versionIn } from "../web/src/core/shell-version";
import { isDrawable } from "../web/src/last-frame";
import { DataStream, RexControl, type SocketFactory } from "../web/src/rex";
import { CELL_WORDS, HEADER_WORDS, type Frame } from "../web/src/vt";

class FakeSocket {
  sent: unknown[] = [];
  closed = false;
  binaryType = "";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  receive(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  requests() {
    return this.sent.map((data) => JSON.parse(String(data))).filter((message) => message.type === "request");
  }
}

function fakeSockets() {
  const sockets: FakeSocket[] = [];
  const makeSocket: SocketFactory = () => {
    const socket = new FakeSocket();
    sockets.push(socket);
    return socket as unknown as WebSocket;
  };
  return { sockets, makeSocket };
}

const TIMEOUT_MS = 15;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function connected() {
  const { sockets, makeSocket } = fakeSockets();
  const rex = new RexControl("ws://rex/api/control", { name: "test", version: "0", platform: "other" }, makeSocket);
  const welcomed = rex.connect();
  sockets[0]!.onopen?.();
  sockets[0]!.receive({ type: "welcome", client: { id: "c1", reconnect_token: "token-1" } });
  await welcomed;
  return { rex, sockets };
}

test("a probe that gets an answer keeps the connection", async () => {
  const { rex, sockets } = await connected();
  rex.probe({ timeoutMs: TIMEOUT_MS });
  const [probe] = sockets[0]!.requests();
  sockets[0]!.receive({ type: "response", id: probe.id, payload: {} });
  await wait(TIMEOUT_MS * 2);
  expect(sockets).toHaveLength(1);
  expect(rex.state).toBe("open");
  rex.close();
});

test("a probe that gets no answer drops the socket and resumes on a new one", async () => {
  const { rex, sockets } = await connected();
  let stalls = 0;
  rex.onStall(() => stalls++);
  const pending = rex.call("session.view", { session_id: "s" });
  rex.probe({ timeoutMs: TIMEOUT_MS });
  await expect(pending).rejects.toThrow("connection closed");
  expect(stalls).toBe(1);
  expect(sockets[0]!.closed).toBe(true);
  expect(sockets).toHaveLength(2);
  sockets[1]!.onopen?.();
  expect(JSON.parse(String(sockets[1]!.sent[0])).reconnect_token).toBe("token-1");
  rex.close();
});

test("a probe is skipped while the server was heard from recently", async () => {
  const { rex, sockets } = await connected();
  rex.probe({ quietForMs: 60_000, timeoutMs: TIMEOUT_MS });
  await wait(TIMEOUT_MS * 2);
  expect(sockets[0]!.requests()).toHaveLength(0);
  expect(sockets).toHaveLength(1);
  rex.close();
});

test("a connection still being set up gets more time, then is retried after a pause", async () => {
  const { sockets, makeSocket } = fakeSockets();
  const rex = new RexControl("ws://rex/api/control", { name: "test", version: "0", platform: "other" }, makeSocket);
  let stalls = 0;
  rex.onStall(() => stalls++);
  const welcomed = rex.connect();
  welcomed.catch(() => {});
  rex.probe({ timeoutMs: TIMEOUT_MS });
  await wait(TIMEOUT_MS * 2);
  expect(sockets[0]!.closed).toBe(false);
  await expect(welcomed).rejects.toThrow();
  expect(sockets[0]!.closed).toBe(true);
  expect(sockets).toHaveLength(1);
  expect(stalls).toBe(0);
  await wait(600);
  expect(sockets).toHaveLength(2);
  rex.close();
});

test("restarting a data stream resumes from the bytes already received", async () => {
  const { sockets, makeSocket } = fakeSockets();
  const received: number[] = [];
  const stream = new DataStream("ws://rex/api/data", { onBytes: (bytes) => received.push(...bytes), onEnd: () => {} }, makeSocket);
  stream.open(new Uint8Array(16).toBase64({ alphabet: "base64url" }));
  const welcome = new Uint8Array(32);
  welcome[0] = 0x81;
  welcome.fill(7, 1, 17);
  sockets[0]!.onmessage?.({ data: welcome.buffer });
  sockets[0]!.onmessage?.({ data: Uint8Array.of(1, 2, 3).buffer });

  stream.restart();
  await wait(400);
  expect(sockets[0]!.closed).toBe(true);
  expect(sockets).toHaveLength(2);
  sockets[1]!.onopen?.();
  const resume = sockets[1]!.sent[0] as Uint8Array;
  expect(resume[0]).toBe(0x02);
  expect([...resume.subarray(1, 17)]).toEqual(new Array(16).fill(7));
  expect(new DataView(resume.buffer).getBigUint64(17, true)).toBe(3n);
  expect(received).toEqual([1, 2, 3]);
  stream.close();
});

test("the build stamps the version into index.html", () => {
  const html = stampVersion("<head>\n    <title>Rex</title>\n</head>", "abc123");
  expect(html).toContain('<meta name="rex-web-version" content="abc123" />\n    <title>Rex</title>');
  expect(() => stampVersion("<head></head>", "abc123")).toThrow();
});

test("the stamped version is read back from index.html", () => {
  expect(stampedVersion(stampVersion("<head><title>Rex</title></head>", "abc123"))).toBe("abc123");
  expect(stampedVersion("<head><title>Rex</title></head>")).toBeNull();
});

test("each version gets its own shell cache", () => {
  expect(shellCacheName("abc")).not.toBe(shellCacheName("abd"));
});

test("a change to who may frame the app counts as a different served policy", () => {
  const served = (headers: Record<string, string>) => servedPolicy(Response.json({ version: "abc" }, { headers }));
  const alone = served({ "content-security-policy": "frame-ancestors 'self'", "x-frame-options": "SAMEORIGIN" });
  const framed = served({ "content-security-policy": "frame-ancestors 'self' chrome-extension://abc" });
  expect(alone).not.toBe(framed);
  expect(alone).toBe(served({ "content-security-policy": "frame-ancestors 'self'", "x-frame-options": "SAMEORIGIN", etag: '"1"' }));
  expect(servedPolicy(undefined)).toBe(servedPolicy(new Response("")));
});

test("a version is read only from a successful version.json", async () => {
  expect(await versionIn(Response.json({ version: "abc" }))).toBe("abc");
  expect(await versionIn(Response.json({ version: 1 }))).toBeNull();
  expect(await versionIn(new Response("nope", { status: 500 }))).toBeNull();
  expect(await versionIn(undefined)).toBeNull();
});

test("a saved frame is drawn only when it holds every cell", () => {
  const frame = (cols: number, rows: number, words: number): Frame => ({
    cols,
    rows,
    words: new Uint32Array(words),
    cursor: { visible: false, blinking: false, x: 0, y: 0, style: 0, color: null },
    bg: 0,
    fg: 0xffffff,
    atBottom: true,
  });
  expect(isDrawable(frame(4, 2, HEADER_WORDS + 4 * 2 * CELL_WORDS))).toBe(true);
  expect(isDrawable(frame(4, 2, HEADER_WORDS + 4 * 2 * CELL_WORDS - 1))).toBe(false);
  expect(isDrawable(frame(0, 2, HEADER_WORDS))).toBe(false);
  expect(isDrawable(null)).toBe(false);
});
