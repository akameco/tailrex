import { orderedBlocks, type BlockProcess, type SessionView } from "./model";

export function paneWorkingDirectory(
  process: BlockProcess | null | undefined,
): string | undefined {
  return process?.foreground?.cwd || process?.child?.cwd || undefined;
}

export function lastTabPane(
  view: SessionView | null | undefined,
): { windowId: string; blockId: string } | undefined {
  const lastTab = view?.windows.at(-1);
  if (!lastTab) return undefined;
  const blockId =
    lastTab.focused_block_id ?? orderedBlocks(lastTab)[0]?.block_id;
  return blockId ? { windowId: lastTab.window_id, blockId } : undefined;
}
