import type { ProgramStatus } from "./model";

export const STATUS_ORDER = ["blocked", "working", "error", "done"] as const;
export type ListedStatus = (typeof STATUS_ORDER)[number];

export type ListedPane = {
  sessionId: string;
  sessionLabel: string;
  windowId: string;
  blockId: string;
  title: string;
  status: ProgramStatus;
  seen?: boolean;
};

export type StatusGroup = { status: ListedStatus; panes: ListedPane[] };

const isListed = (status: string): status is ListedStatus =>
  (STATUS_ORDER as readonly string[]).includes(status);
const updatedAt = (pane: ListedPane) =>
  Date.parse(pane.status.updatedAt ?? "") || 0;
const unseenFirst = (a: ListedPane, b: ListedPane) =>
  Number(a.seen ?? false) - Number(b.seen ?? false);

export function groupByStatus(panes: ListedPane[]): StatusGroup[] {
  const groups = Map.groupBy(
    panes.filter((pane) => isListed(pane.status.status)),
    (pane) => pane.status.status as ListedStatus,
  );
  return STATUS_ORDER.filter((status) => groups.has(status)).map((status) => ({
    status,
    panes: groups
      .get(status)!
      .map((pane) => ({ pane, time: updatedAt(pane) }))
      .toSorted((a, b) => unseenFirst(a.pane, b.pane) || b.time - a.time)
      .map(({ pane }) => pane),
  }));
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function timeAgo(
  iso: string | undefined,
  now: number,
  justNow: string,
): string {
  const elapsed = now - Date.parse(iso ?? "");
  if (!Number.isFinite(elapsed)) return "";
  if (elapsed < MINUTE) return justNow;
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`;
  return `${Math.floor(elapsed / DAY)}d`;
}
