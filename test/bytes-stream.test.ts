import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rexSocketPath, rexSocketUrl } from "../server/rexsocket";
import {
  RexControl,
  type AttachedSession,
  type SessionCreated,
  type SocketFactory,
} from "../web/src/rex";
import {
  DownloadError,
  downloadBytes,
  uploadBytes,
} from "../web/src/rex-bytes";

type MockSocket = {
  protocol: string;
  binaryType: string;
  sent: Uint8Array[];
  closedWith: { code?: number; reason?: string } | null;
  onopen: (() => void) | null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: (() => void) | null;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  emitOpen(): void;
  emitBytes(bytes: Uint8Array): void;
  emitClose(code: number, reason?: string): void;
};

function createMockSocketFactory() {
  let latest: MockSocket | null = null;
  const makeSocket: SocketFactory = (_url, protocol) => {
    const sock: MockSocket = {
      protocol,
      binaryType: "blob",
      sent: [],
      closedWith: null,
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send(data) {
        sock.sent.push(new Uint8Array(data));
      },
      close(code, reason) {
        sock.closedWith = { code, reason };
      },
      emitOpen() {
        sock.onopen?.();
      },
      emitBytes(bytes) {
        const copy = bytes.slice();
        sock.onmessage?.({ data: copy.buffer });
      },
      emitClose(code, reason = "") {
        sock.onclose?.({ code, reason });
      },
    };
    latest = sock;
    return sock as unknown as WebSocket;
  };
  return { makeSocket, socket: () => latest! };
}

function makeWelcomeFrame() {
  const frame = new Uint8Array(32);
  frame[0] = 0x81;
  return frame;
}

describe("downloadBytes (unit)", () => {
  const ticket = new Uint8Array(16)
    .fill(0xab)
    .toBase64({ alphabet: "base64url", omitPadding: true });

  test("sends hello frame, merges chunks, and reports progress", async () => {
    const { makeSocket, socket } = createMockSocketFactory();
    const progress: number[] = [];
    const promise = downloadBytes("ws://localhost/api/data", ticket, {
      makeSocket,
      onProgress: (n) => progress.push(n),
    });

    const sock = socket();
    expect(sock.protocol).toBe("rex.data.bytes.v1");
    sock.emitOpen();
    expect(sock.sent).toHaveLength(1);
    expect(sock.sent[0]![0]).toBe(0x01);
    expect(sock.sent[0]!.subarray(1)).toEqual(new Uint8Array(16).fill(0xab));

    sock.emitBytes(makeWelcomeFrame());
    sock.emitBytes(new Uint8Array([1, 2, 3]));
    sock.emitBytes(new Uint8Array([4, 5]));
    sock.emitBytes(new Uint8Array(0));
    sock.emitClose(1000);

    const bytes = await promise;
    expect(bytes).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
    expect(progress).toEqual([3, 5]);
  });

  test("resolves empty Uint8Array for 0-byte files", async () => {
    const { makeSocket, socket } = createMockSocketFactory();
    const promise = downloadBytes("ws://localhost/api/data", ticket, {
      makeSocket,
    });
    const sock = socket();
    sock.emitOpen();
    sock.emitBytes(makeWelcomeFrame());
    sock.emitBytes(new Uint8Array(0));
    sock.emitClose(1000);

    expect(await promise).toEqual(new Uint8Array(0));
  });

  test("rejects on REJECT frame, abnormal close, maxBytes exceeded, and AbortSignal", async () => {
    // REJECT frame
    {
      const { makeSocket, socket } = createMockSocketFactory();
      const promise = downloadBytes("ws://localhost/api/data", ticket, {
        makeSocket,
      });
      const sock = socket();
      sock.emitOpen();
      sock.emitBytes(new Uint8Array([0x82, 4]));
      await expect(promise).rejects.toThrow("rejected (4)");
    }

    // Abnormal close
    {
      const { makeSocket, socket } = createMockSocketFactory();
      const promise = downloadBytes("ws://localhost/api/data", ticket, {
        makeSocket,
      });
      const sock = socket();
      sock.emitOpen();
      sock.emitBytes(makeWelcomeFrame());
      sock.emitBytes(new Uint8Array([1, 2]));
      sock.emitClose(1006, "dropped");
      await expect(promise).rejects.toThrow("dropped");
    }

    // Exceeds maxBytes
    {
      const { makeSocket, socket } = createMockSocketFactory();
      const promise = downloadBytes("ws://localhost/api/data", ticket, {
        makeSocket,
        maxBytes: 4,
      });
      const sock = socket();
      sock.emitOpen();
      sock.emitBytes(makeWelcomeFrame());
      sock.emitBytes(new Uint8Array([1, 2, 3, 4, 5]));
      try {
        await promise;
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(DownloadError);
        expect((err as DownloadError).code).toBe("too_large");
      }
      expect(sock.closedWith?.code).toBe(1000);
    }

    // AbortSignal
    {
      const { makeSocket, socket } = createMockSocketFactory();
      const ac = new AbortController();
      const promise = downloadBytes("ws://localhost/api/data", ticket, {
        makeSocket,
        signal: ac.signal,
      });
      const sock = socket();
      sock.emitOpen();
      ac.abort();
      await expect(promise).rejects.toMatchObject({ name: "AbortError" });
      expect(sock.closedWith?.code).toBe(1000);
    }
  });
});

describe("uploadBytes (unit)", () => {
  const ticket = new Uint8Array(16)
    .fill(0xcd)
    .toBase64({ alphabet: "base64url", omitPadding: true });

  test("sends hello, splits payload into 64 KiB chunks, sends empty EOF frame, and resolves on close 1000", async () => {
    const { makeSocket, socket } = createMockSocketFactory();
    const payload = new Uint8Array(70 * 1024);
    payload.fill(0x42);
    const progress: [number, number][] = [];
    const promise = uploadBytes("ws://localhost/api/data", ticket, payload, {
      makeSocket,
      onProgress: (sent, total) => progress.push([sent, total]),
    });

    const sock = socket();
    expect(sock.protocol).toBe("rex.data.bytes.v1");
    sock.emitOpen();
    expect(sock.sent).toHaveLength(1);
    expect(sock.sent[0]![0]).toBe(0x01);

    sock.emitBytes(makeWelcomeFrame());
    sock.emitClose(1000);
    await promise;

    // 1 hello + 2 data chunks + 1 empty EOF frame
    expect(sock.sent).toHaveLength(4);
    expect(sock.sent[1]!.byteLength).toBe(64 * 1024);
    expect(sock.sent[2]!.byteLength).toBe(6 * 1024);
    expect(sock.sent[3]!.byteLength).toBe(0);
    expect(progress).toEqual([
      [64 * 1024, 70 * 1024],
      [70 * 1024, 70 * 1024],
    ]);
  });

  test("rejects on REJECT frame and abort signal", async () => {
    {
      const { makeSocket, socket } = createMockSocketFactory();
      const promise = uploadBytes(
        "ws://localhost/api/data",
        ticket,
        new Uint8Array([1, 2, 3]),
        { makeSocket },
      );
      const sock = socket();
      sock.emitOpen();
      sock.emitBytes(new Uint8Array([0x82, 3]));
      await expect(promise).rejects.toThrow("rejected (3)");
    }
    {
      const { makeSocket, socket } = createMockSocketFactory();
      const ac = new AbortController();
      const promise = uploadBytes(
        "ws://localhost/api/data",
        ticket,
        new Uint8Array([1, 2, 3]),
        { makeSocket, signal: ac.signal },
      );
      const sock = socket();
      sock.emitOpen();
      ac.abort();
      await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    }
  });
});

const sock = rexSocketPath();
const enabled = existsSync(sock);
const tempDir = enabled
  ? mkdtempSync(join(tmpdir(), "tailrex-bytes-test-"))
  : "";
const url = enabled ? rexSocketUrl(sock, tempDir) : (p: string) => p;

let rex: RexControl;
let sessionId = "";
let blockId = "";

beforeAll(async () => {
  if (!enabled) return;
  rex = new RexControl(url("/api/control"), {
    name: "tailrex-test",
    version: "0",
    platform: "other",
  });
  await rex.connect();
  const created = await rex.call<SessionCreated>("session.create", {
    label: "tailrex-bytes-test",
    initial_windows: [
      {
        window_label: "t",
        layout: { block: { flavor: "com.superlogical.terminal.shell" } },
      },
    ],
  });
  sessionId = created.session_id;
  const view = await rex.call<AttachedSession>("session.attach", {
    session_id: sessionId,
  });
  blockId =
    view.view?.windows?.[0]?.focused_block_id ??
    view.windows?.[0]?.focused_block_id ??
    "";
});

afterAll(async () => {
  if (enabled) {
    if (sessionId)
      await rex
        .call("session.destroy", { session_id: sessionId })
        .catch(() => {});
    rex.close();
  }
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

test.skipIf(!enabled)(
  "download_begin + downloadBytes streams exact bytes from live Rex",
  async () => {
    const sampleFile = join(tempDir, "hello.txt");
    const expected = new TextEncoder().encode("hello rex download\n日本語\n");
    writeFileSync(sampleFile, expected);

    const meta = await rex.call<{ name: string; size: number; ticket: string }>(
      "block.method",
      {
        session_id: sessionId,
        block_id: blockId,
        method: "download_begin",
        args: { ref: `download:${crypto.randomUUID()}`, path: sampleFile },
      },
    );
    expect(meta.name).toBe("hello.txt");
    expect(meta.size).toBe(expected.byteLength);

    const bytes = await downloadBytes(url("/api/data"), meta.ticket);
    expect(bytes).toEqual(expected);
  },
  15000,
);
