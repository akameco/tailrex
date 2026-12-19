import {
  orderedBlocks,
  type PaneTarget,
  type ProgramStatus,
  type SessionEntry,
} from "./model";

export type AttentionKind = "blocked" | "error";

export type AttentionPane = {
  sessionId: string;
  windowId: string;
  blockId: string;
  status: AttentionKind;
  updatedAt: number;
  title?: string;
  msg?: string;
};

export type AttentionSummary = {
  total: number;
  otherSessionCount: number;
  otherSessionWorst: AttentionKind | null;
  worstStatus: AttentionKind | null;
  nextTarget: AttentionPane | null;
};

const ATTENTION_RANK: Record<AttentionKind, number> = { blocked: 2, error: 1 };

export function summarizeOtherAttention(
  sessions: readonly SessionEntry[],
  statusOf: (blockId: string) => ProgramStatus | undefined,
  current: PaneTarget | null,
): AttentionSummary {
  const items: AttentionPane[] = [];

  for (const session of sessions) {
    for (const window of session.view?.windows ?? []) {
      for (const block of orderedBlocks(window)) {
        if (block.block_id === current?.blockId) continue;
        const st = statusOf(block.block_id);
        if (!st || (st.status !== "blocked" && st.status !== "error")) continue;
        items.push({
          sessionId: session.session_id,
          windowId: window.window_id,
          blockId: block.block_id,
          status: st.status,
          updatedAt: Date.parse(st.updatedAt ?? "") || 0,
          title: block.label,
          msg: st.msg,
        });
      }
    }
  }

  items.sort((a, b) => {
    const rankDiff = ATTENTION_RANK[b.status] - ATTENTION_RANK[a.status];
    if (rankDiff !== 0) return rankDiff;
    return b.updatedAt - a.updatedAt;
  });

  const otherSessions = items.filter(
    (item) => item.sessionId !== current?.sessionId,
  );
  const otherSessionWorst: AttentionKind | null = otherSessions.some(
    (item) => item.status === "blocked",
  )
    ? "blocked"
    : (otherSessions[0]?.status ?? null);

  return {
    total: items.length,
    otherSessionCount: otherSessions.length,
    otherSessionWorst,
    worstStatus: items[0]?.status ?? null,
    nextTarget: items[0] ?? null,
  };
}
