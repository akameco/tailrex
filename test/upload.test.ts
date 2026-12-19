import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "tailrex-upload-"));
process.env.TAILREX_UPLOAD_DIR = dir;
const { maxUploadBytes, upload, uploadDir } = await import("../server/upload");

const post = (name: string, body: string) =>
  upload(
    new Request("http://x/api/upload", {
      method: "POST",
      body,
      headers: {
        "x-file-name": encodeURIComponent(name),
        "content-length": String(body.length),
      },
    }),
  );

test("uploads of the same name at once each get their own file", async () => {
  const bodies = ["one", "two", "three", "four"];
  const paths = await Promise.all(
    bodies.map((b) =>
      post("shot.png", b)
        .then((r) => r.json())
        .then((j) => j.path as string),
    ),
  );
  expect(new Set(paths).size).toBe(4);
  expect(readdirSync(dir).sort()).toEqual([
    "shot-2.png",
    "shot-3.png",
    "shot-4.png",
    "shot.png",
  ]);
  expect(paths.map((p) => readFileSync(p, "utf8")).sort()).toEqual(
    [...bodies].sort(),
  );
});

test("uploads need a length and are capped", async () => {
  const request = (headers: Record<string, string>) =>
    new Request("http://x/api/upload", { method: "POST", body: "x", headers });
  expect((await upload(request({ "content-length": "abc" }))).status).toBe(411);
  expect((await upload(request({ "content-length": "-1" }))).status).toBe(400);
  expect((await upload(request({ "content-length": "1.5" }))).status).toBe(400);
  expect(
    (await upload(request({ "content-length": String(101 * 1024 * 1024) })))
      .status,
  ).toBe(413);
});

test("invalid TAILREX_UPLOAD_MAX_MB falls back to default and body limit rejects lying content-length", async () => {
  const previous = process.env.TAILREX_UPLOAD_MAX_MB;
  try {
    process.env.TAILREX_UPLOAD_MAX_MB = "not-a-number";
    expect(maxUploadBytes()).toBe(100 * 1024 * 1024);
    process.env.TAILREX_UPLOAD_MAX_MB = "0";
    expect(maxUploadBytes()).toBe(100 * 1024 * 1024);

    process.env.TAILREX_UPLOAD_MAX_MB = String(10 / (1024 * 1024));
    const oversized = new Request("http://x/api/upload", {
      method: "POST",
      body: "0123456789abcdefghij",
      headers: { "content-length": "5" },
    });
    expect((await upload(oversized)).status).toBe(413);
  } finally {
    if (previous === undefined) delete process.env.TAILREX_UPLOAD_MAX_MB;
    else process.env.TAILREX_UPLOAD_MAX_MB = previous;
  }
});

test("uploadDir defaults to /tmp/tailrex when TAILREX_UPLOAD_DIR is unset", () => {
  const previous = process.env.TAILREX_UPLOAD_DIR;
  try {
    delete process.env.TAILREX_UPLOAD_DIR;
    expect(uploadDir()).toBe("/tmp/tailrex");
  } finally {
    if (previous === undefined) delete process.env.TAILREX_UPLOAD_DIR;
    else process.env.TAILREX_UPLOAD_DIR = previous;
  }
});

test("streaming upload exceeding maxUploadBytes cleans up partial file on disk", async () => {
  const streamDir = mkdtempSync(join(tmpdir(), "tailrex-upload-stream-"));
  const previousDir = process.env.TAILREX_UPLOAD_DIR;
  const previousMax = process.env.TAILREX_UPLOAD_MAX_MB;
  try {
    process.env.TAILREX_UPLOAD_DIR = streamDir;
    process.env.TAILREX_UPLOAD_MAX_MB = String(32 / (1024 * 1024));
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(24).fill(65));
        controller.enqueue(new Uint8Array(24).fill(66));
        controller.close();
      },
    });
    const res = await upload(
      new Request("http://x/api/upload", {
        method: "POST",
        body,
        headers: { "x-file-name": "overflow.bin", "content-length": "16" },
      }),
    );
    expect(res.status).toBe(413);
    expect(readdirSync(streamDir)).toEqual([]);
  } finally {
    if (previousDir === undefined) delete process.env.TAILREX_UPLOAD_DIR;
    else process.env.TAILREX_UPLOAD_DIR = previousDir;
    if (previousMax === undefined) delete process.env.TAILREX_UPLOAD_MAX_MB;
    else process.env.TAILREX_UPLOAD_MAX_MB = previousMax;
  }
});
