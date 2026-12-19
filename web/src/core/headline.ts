import type { ProgramStatus } from "./model";

const HEADLINE_RANK: Partial<Record<string, number>> = {
  blocked: 3,
  error: 2,
  done: 1,
};
export const DONE_STAYS_NEWS_MS = 60 * 60_000;

export type PaneWithStatus<Pane> = {
  pane: Pane;
  status: ProgramStatus | undefined;
};

export function headline<Pane>(
  panes: PaneWithStatus<Pane>[],
  now = Date.now(),
): { pane: Pane; status: ProgramStatus } | null {
  const somethingIsWorking = panes.some(
    ({ status }) => status?.status === "working",
  );
  const isOldNews = (status: ProgramStatus) =>
    status.status === "done" &&
    (somethingIsWorking ||
      now - Date.parse(status.updatedAt ?? "") > DONE_STAYS_NEWS_MS);
  const rankOf = (status: ProgramStatus) => HEADLINE_RANK[status.status] ?? 0;

  let best: { pane: Pane; status: ProgramStatus } | null = null;
  for (const { pane, status } of panes) {
    if (!status || !rankOf(status) || isOldNews(status)) continue;
    if (!best || rankOf(status) > rankOf(best.status)) best = { pane, status };
  }
  return best;
}
