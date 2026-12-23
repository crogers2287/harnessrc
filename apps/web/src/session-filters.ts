import type { SessionView } from '@harnessrc/protocol';
export const agentLabel = (h: string) =>
  ({
    claude: 'Claude Code',
    codex: 'Codex',
    dsh: 'DSH',
    omp: 'OMP',
    pi: 'Agampo',
    hermes: 'Hermes',
    opencode: 'OpenCode',
  })[h] ?? h;
export type SessionFilters = {
  scope: 'live' | 'history';
  agent: string;
  status: string;
  host: string;
  cwd: string;
  search: string;
};
export const defaultFilters: SessionFilters = {
  scope: 'live',
  agent: 'all',
  status: 'all',
  host: 'all',
  cwd: 'all',
  search: '',
};
export const isSaved = (s: SessionView) =>
  !!s.archived || s.presence === 'saved' || s.status === 'ended';
export function sessionRecency(s: SessionView, lastOpened: Record<string, string> = {}) {
  const activity = Date.parse(s.lastActivity) || 0;
  const opened = Date.parse(lastOpened[s.id] ?? '') || 0;
  return opened > activity
    ? { timestamp: new Date(opened).toISOString(), source: 'Opened' }
    : { timestamp: s.lastActivity, source: 'Activity' };
}
export function filterSessions(
  sessions: SessionView[],
  f: SessionFilters,
  lastOpened: Record<string, string> = {},
) {
  const words = f.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return sessions
    .filter((s) => {
      if ((f.scope === 'history') !== isSaved(s)) return false;
      if (f.agent !== 'all' && s.harness !== f.agent) return false;
      if (f.host !== 'all' && s.hostId !== f.host) return false;
      if (f.cwd !== 'all' && s.cwd !== f.cwd) return false;
      if (
        f.status === 'attention'
          ? s.status !== 'blocked' && !s.pendingCount
          : f.status !== 'all' && s.status !== f.status
      )
        return false;
      const haystack = [
        s.project,
        s.sessionName,
        s.relayName,
        s.agentPreset,
        s.tabName,
        s.cwd,
        s.harness,
        agentLabel(s.harness),
        s.model,
        s.hostId,
        s.status,
      ]
        .join(' ')
        .toLowerCase();
      return words.every((word) => haystack.includes(word));
    })
    .sort(
      (a, b) =>
        Number(!!b.pinned) - Number(!!a.pinned) ||
        Date.parse(sessionRecency(b, lastOpened).timestamp) -
          Date.parse(sessionRecency(a, lastOpened).timestamp) ||
        a.id.localeCompare(b.id),
    );
}

/** Subagent sessions are reached through their parent, so lists and counts leave them out. */
export function topLevelSessions(sessions: SessionView[]) {
  const ids = new Set(sessions.map((s) => s.id));
  return sessions.filter((s) => !s.parentSessionId || !ids.has(s.parentSessionId));
}

/** Groups keep the list's order: a directory sits where its most recent session would. */
export function groupByCwd(sessions: SessionView[]) {
  const groups = new Map<string, SessionView[]>();
  for (const s of sessions) groups.set(s.cwd ?? '', [...(groups.get(s.cwd ?? '') ?? []), s]);
  return [...groups].map(([cwd, members]) => ({ cwd, sessions: members }));
}

/** A restarted harness gets a new session in the same pane; follow it instead of the ended one. */
export function successorSession(sessions: SessionView[], id: string | undefined) {
  const current = sessions.find((s) => s.id === id);
  if (!current || current.status !== 'ended' || !current.paneId) return undefined;
  return sessions
    .filter(
      (s) =>
        s.id !== current.id &&
        s.paneId === current.paneId &&
        s.hostId === current.hostId &&
        s.status !== 'ended' &&
        Date.parse(s.lastActivity) >= Date.parse(current.lastActivity),
    )
    .sort((a, b) => Date.parse(b.lastActivity) - Date.parse(a.lastActivity))[0]?.id;
}
