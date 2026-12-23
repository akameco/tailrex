import type { PendingInput } from "./input-queue";
import { windowBlocks, type PaneTarget, type WindowView } from "./model";

export const FS_OPEN_FOLLOW_WINDOW_MS = 3000;

export type PendingFsOpen = {
  readonly sessionId: string;
  readonly windowId: string;
  readonly openerBlockId: string;
  readonly knownBlockIds: ReadonlySet<string>;
  readonly initialFocusedBlockId: string | undefined;
  readonly expiresAt: number;
};

export function isFsOpenTrigger(input: PendingInput): boolean {
  if (input.kind === "key") {
    return (
      (input.key.key === "enter" || input.key.key === "numpad_enter") &&
      input.key.mods === ""
    );
  }
  if (input.kind === "text") {
    return input.text === "\r" || input.text === "\n";
  }
  return false;
}

export function createPendingFsOpen({
  sessionId,
  windowId,
  openerBlockId,
  window,
  now,
  windowMs = FS_OPEN_FOLLOW_WINDOW_MS,
}: {
  sessionId: string;
  windowId: string;
  openerBlockId: string;
  window: WindowView;
  now: number;
  windowMs?: number;
}): PendingFsOpen {
  return {
    sessionId,
    windowId,
    openerBlockId,
    knownBlockIds: new Set(windowBlocks(window).map((block) => block.block_id)),
    initialFocusedBlockId: window.focused_block_id,
    expiresAt: now + windowMs,
  };
}

export function resolvePendingFsOpen(
  pending: PendingFsOpen | null,
  {
    current,
    window,
    now,
  }: {
    current: PaneTarget;
    window: WindowView;
    now: number;
  },
): { nextPending: PendingFsOpen | null; targetBlockId: string | null } {
  if (!pending) return { nextPending: null, targetBlockId: null };
  if (
    now > pending.expiresAt ||
    current.sessionId !== pending.sessionId ||
    current.windowId !== pending.windowId ||
    current.blockId !== pending.openerBlockId
  ) {
    return { nextPending: null, targetBlockId: null };
  }

  const blocks = windowBlocks(window);
  const created = blocks.filter(
    (block) => !pending.knownBlockIds.has(block.block_id),
  );
  if (created.length > 0) {
    const target =
      created.find((block) => block.block_id === window.focused_block_id) ??
      created[0]!;
    return { nextPending: null, targetBlockId: target.block_id };
  }

  const focusedId = window.focused_block_id;
  if (
    focusedId &&
    focusedId !== pending.openerBlockId &&
    focusedId !== pending.initialFocusedBlockId &&
    blocks.some((block) => block.block_id === focusedId)
  ) {
    return { nextPending: null, targetBlockId: focusedId };
  }

  return { nextPending: pending, targetBlockId: null };
}
