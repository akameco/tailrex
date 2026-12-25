import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  readdirSync,
  statSync,
  truncateSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { OWNER_ONLY_DIR, OWNER_READ_WRITE } from "./fs-utils";

const DAY_MS = 24 * 60 * 60 * 1000;
export const UPLOAD_RETENTION_MS = 7 * DAY_MS;
export const MAX_LOG_BYTES = 5 * 1024 * 1024;

const isOwnDirectory = (dir: string) => {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  return Boolean(stat?.isDirectory() && stat.uid === process.getuid?.());
};

export function removeExpiredUploads(dir: string, now = Date.now()): number {
  if (!isOwnDirectory(dir)) return 0;
  let removed = 0;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile() || now - stat.mtimeMs <= UPLOAD_RETENTION_MS) continue;
    unlinkSync(path);
    removed++;
  }
  return removed;
}

export function restrictStateDir(stateDir: string): void {
  if (existsSync(stateDir)) chmodSync(stateDir, OWNER_ONLY_DIR);
}

export function restrictAndRotateLog(
  logPath: string,
  maxBytes = MAX_LOG_BYTES,
): void {
  if (!existsSync(logPath)) return;
  chmodSync(logPath, OWNER_READ_WRITE);
  if (statSync(logPath).size <= maxBytes) return;
  const previousLogPath = `${logPath}.1`;
  copyFileSync(logPath, previousLogPath);
  chmodSync(previousLogPath, OWNER_READ_WRITE);
  // launchd holds the log open in append mode, so a renamed file would keep
  // receiving the output.
  truncateSync(logPath);
}

function attempt(label: string, task: () => void): void {
  try {
    task();
  } catch (error) {
    console.error(`${label} failed: ${error}`);
  }
}

export function startHousekeeping(options: {
  stateDir: string;
  expiringUploadDir: string | null;
}): { stop(): void } {
  const { stateDir, expiringUploadDir } = options;
  const run = () => {
    attempt("state dir permissions", () => restrictStateDir(stateDir));
    attempt("log rotation", () =>
      restrictAndRotateLog(join(stateDir, "server.log")),
    );
    if (expiringUploadDir === null) return;
    attempt("upload cleanup", () => {
      const removed = removeExpiredUploads(expiringUploadDir);
      if (removed > 0) console.log(`removed ${removed} expired upload(s)`);
    });
  };
  run();
  const timer = setInterval(run, DAY_MS);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
