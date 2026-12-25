import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isLoopbackHost } from "../server/access";
import {
  UPLOAD_RETENTION_MS,
  removeExpiredUploads,
  restrictAndRotateLog,
  startHousekeeping,
} from "../server/housekeeping";
import { expiringUploadDir } from "../server/upload";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tailrex-housekeeping-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const modeOf = (path: string) => statSync(path).mode & 0o777;

function writeExpired(path: string) {
  writeFileSync(path, "old");
  const expired = new Date(Date.now() - UPLOAD_RETENTION_MS - 60_000);
  utimesSync(path, expired, expired);
}

test("only uploaded files past the retention period are removed", () => {
  writeExpired(join(dir, "old.png"));
  writeFileSync(join(dir, "new.png"), "new");
  mkdirSync(join(dir, "nested"));
  writeExpired(join(dir, "nested", "old.png"));

  expect(removeExpiredUploads(dir)).toBe(1);
  expect(readdirSync(dir).sort()).toEqual(["nested", "new.png"]);
  expect(existsSync(join(dir, "nested", "old.png"))).toBe(true);
});

test("a symlinked or missing upload directory is left alone", () => {
  const target = join(dir, "target");
  mkdirSync(target);
  writeExpired(join(target, "old.png"));
  symlinkSync(target, join(dir, "link"));

  expect(removeExpiredUploads(join(dir, "link"))).toBe(0);
  expect(removeExpiredUploads(join(dir, "missing"))).toBe(0);
  expect(readdirSync(target)).toEqual(["old.png"]);
});

test("uploads never expire in a directory the user chose", () => {
  expect(expiringUploadDir({})).toBe("/tmp/tailrex");
  expect(
    expiringUploadDir({ TAILREX_UPLOAD_DIR: "/Users/x/Downloads" }),
  ).toBeNull();
});

test("an oversized log moves to server.log.1 while its open writer keeps appending", () => {
  const log = join(dir, "server.log");
  const writer = openSync(log, "a", 0o644);
  try {
    writeSync(writer, "before rotation\n");
    restrictAndRotateLog(log, 4);
    writeSync(writer, "after rotation\n");
  } finally {
    closeSync(writer);
  }
  expect(readFileSync(`${log}.1`, "utf8")).toBe("before rotation\n");
  expect(readFileSync(log, "utf8")).toBe("after rotation\n");
  expect(modeOf(log)).toBe(0o600);
  expect(modeOf(`${log}.1`)).toBe(0o600);
});

test("startup tightens an existing state dir and log without rotating a small log", () => {
  chmodSync(dir, 0o755);
  const log = join(dir, "server.log");
  appendFileSync(log, "small\n", { mode: 0o644 });

  startHousekeeping({ stateDir: dir, expiringUploadDir: null }).stop();

  expect(modeOf(dir)).toBe(0o700);
  expect(modeOf(log)).toBe(0o600);
  expect(existsSync(`${log}.1`)).toBe(false);
});

test("isLoopbackHost tells loopback hosts from ones reachable over the network", () => {
  for (const host of ["127.0.0.1", "127.0.0.2", "::1", "localhost"])
    expect(isLoopbackHost(host)).toBe(true);
  for (const host of ["0.0.0.0", "::", "192.168.1.2", "127.example.com", ""])
    expect(isLoopbackHost(host)).toBe(false);
});
