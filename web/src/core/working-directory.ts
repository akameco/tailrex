import type { BlockProcess } from "./model";

export function paneWorkingDirectory(
  process: BlockProcess | null | undefined,
): string | undefined {
  return process?.foreground?.cwd || process?.child?.cwd || undefined;
}
