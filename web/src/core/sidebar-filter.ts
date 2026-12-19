import {
  windowBlocks,
  type ProgramStatus,
  type SessionEntry,
  type WindowView,
} from "./model";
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

function matchesNormalized(
  normalized: string,
  fields: readonly (string | undefined)[],
): boolean {
  if (!normalized) return true;
  for (const field of fields) {
    if (field?.toLowerCase().includes(normalized)) return true;
  }
  return false;
}

export function matchesQuery(
  query: string,
  fields: readonly (string | undefined)[],
): boolean {
  return matchesNormalized(query.trim().toLowerCase(), fields);
}

function windowMatchesQuery(
  normalized: string,
  window: WindowView,
  index: number,
  titleOf: TitleOf,
  statusOf: (blockId: string) => ProgramStatus | undefined,
  extraFieldsOf?: (blockId: string) => readonly (string | undefined)[],
): boolean {
  if (
    windowName(window, `Tab ${index + 1}`, titleOf)
      .toLowerCase()
      .includes(normalized)
  )
    return true;
  for (const block of windowBlocks(window)) {
    const status = statusOf(block.block_id);
    if (
      matchesNormalized(normalized, [
        titleOf(block.block_id),
        block.label,
        status?.app,
        status?.msg,
      ])
    )
      return true;
    if (
      extraFieldsOf &&
      matchesNormalized(normalized, extraFieldsOf(block.block_id))
    )
      return true;
  }
  return false;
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
    return sessions.map((session) => ({
      session,
      windows: session.view?.windows ?? [],
      matchedSession: false,
    }));
  }

  const results: FilteredSession[] = [];
  for (const session of sessions) {
    const windows = session.view?.windows ?? [];
    if (matchesNormalized(normalized, [session.label])) {
      results.push({ session, windows, matchedSession: true });
      continue;
    }
    const matchingWindows = windows.filter((window, index) =>
      windowMatchesQuery(
        normalized,
        window,
        index,
        titleOf,
        statusOf,
        extraFieldsOf,
      ),
    );
    if (matchingWindows.length > 0)
      results.push({
        session,
        windows: matchingWindows,
        matchedSession: false,
      });
  }
  return results;
}

export function filterListedPanes(
  panes: readonly ListedPane[],
  query: string,
): ListedPane[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...panes];
  return panes.filter((pane) =>
    matchesNormalized(normalized, [
      pane.sessionLabel,
      pane.title,
      pane.status.app,
      pane.status.msg,
    ]),
  );
}
