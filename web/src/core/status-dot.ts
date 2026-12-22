import type { ProgramStatus } from "./model";

export type DotStatusKind = "blocked" | "error" | "done";
export type DotStatus = ProgramStatus & { status: DotStatusKind };

const DOT_RANK: Record<DotStatusKind, number> = {
  blocked: 3,
  error: 2,
  done: 1,
};

export function dotStatusOf(
  status: ProgramStatus | null | undefined,
): DotStatus | null {
  if (!status) return null;
  return status.status === "blocked" ||
    status.status === "error" ||
    status.status === "done"
    ? (status as DotStatus)
    : null;
}

export function worstDotStatus(
  statuses: Iterable<ProgramStatus | null | undefined>,
): DotStatus | null {
  let worst: DotStatus | null = null;
  for (const raw of statuses) {
    const status = dotStatusOf(raw);
    if (!status) continue;
    if (!worst || DOT_RANK[status.status] > DOT_RANK[worst.status]) {
      worst = status;
    }
  }
  return worst;
}
