import { windowBlocks, type ProgramStatus, type SessionEntry, type WindowView } from "../store";
import { windowName, type TitleOf } from "./names";
import type { ListedPane } from "./status-list";

export type FilteredSession = {
  session: SessionEntry;
  windows: WindowView[];
  matchedSession: boolean;
};

export function hasAttentionStatus(statuses: Iterable<ProgramStatus>): boolean {
  for (const status of statuses) {
    if (status.status === "blocked" || status.status === "error") return true;
  }
  return false;
}

export function matchesQuery(query: string, fields: readonly (string | undefined)[]): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return fields.some((field) => field?.toLowerCase().includes(normalized));
}

export function filterSessions(
  sessions: readonly SessionEntry[],
  query: string,
  titleOf: TitleOf,
  statusOf: (blockId: string) => ProgramStatus | undefined,
  extraFieldsOf?: (blockId: string) => readonly (string | undefined)[],
): FilteredSession[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    return sessions.map((session) => ({ session, windows: session.view?.windows ?? [], matchedSession: false }));
  }

  const results: FilteredSession[] = [];
  for (const session of sessions) {
    const windows = session.view?.windows ?? [];
    if (matchesQuery(normalized, [session.label])) {
      results.push({ session, windows, matchedSession: true });
      continue;
    }
    const matchingWindows = windows.filter((window, index) => {
      const blocks = windowBlocks(window);
      const fields: (string | undefined)[] = [windowName(window, `Tab ${index + 1}`, titleOf)];
      for (const block of blocks) {
        const status = statusOf(block.block_id);
        fields.push(titleOf(block.block_id), block.label, status?.app, status?.msg, ...(extraFieldsOf ? extraFieldsOf(block.block_id) : []));
      }
      return matchesQuery(normalized, fields);
    });
    if (matchingWindows.length > 0) results.push({ session, windows: matchingWindows, matchedSession: false });
  }
  return results;
}

export function filterListedPanes(panes: readonly ListedPane[], query: string): ListedPane[] {
  if (!query.trim()) return [...panes];
  return panes.filter((pane) => matchesQuery(query, [pane.sessionLabel, pane.title, pane.status.app, pane.status.msg]));
}
