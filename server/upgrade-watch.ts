import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_CHECK_INTERVAL_MS = 60_000;

export type InstallLinkWatcher = {
  stop(): void;
  check(): boolean;
};

const noopWatcher: InstallLinkWatcher = {
  stop() {},
  check() {
    return false;
  },
};

export function watchInstallLink(
  appDir: string,
  onChanged: (nextRealPath: string) => void,
  options: {
    intervalMs?: number;
    realpath?: (path: string) => string;
    exists?: (path: string) => boolean;
  } = {},
): InstallLinkWatcher {
  const realpath = options.realpath ?? ((path: string) => realpathSync(path));
  const exists = options.exists ?? existsSync;
  const intervalMs = options.intervalMs ?? DEFAULT_CHECK_INTERVAL_MS;

  let initialRealPath: string;
  try {
    initialRealPath = realpath(appDir);
  } catch {
    return noopWatcher;
  }

  let triggered = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  function stop() {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  function check(): boolean {
    if (triggered) return false;
    try {
      const current = realpath(appDir);
      if (current !== initialRealPath && exists(join(current, "server.js"))) {
        triggered = true;
        stop();
        onChanged(current);
        return true;
      }
    } catch {
      // Ignore transient states while Homebrew swaps symlinks.
    }
    return false;
  }

  if (intervalMs > 0) {
    timer = setInterval(check, intervalMs);
    timer.unref?.();
  }

  return { stop, check };
}
