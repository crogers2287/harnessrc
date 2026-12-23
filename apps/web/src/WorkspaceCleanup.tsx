import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import type { SessionView } from '@harnessrc/protocol';
import { api } from '@harnessrc/client-sdk';
import { sessionLabel } from './SessionActions.tsx';
import { restoreFiles } from './attachments.tsx';

function hasDraft(id: string) {
  try {
    return !!sessionStorage.getItem('relay-draft:' + id)?.trim() || restoreFiles(id).length > 0;
  } catch {
    return true;
  }
}
const DAY = 86400000;
const lastTouched = (s: SessionView, lastOpened: Record<string, string>) =>
  Math.max(Date.parse(s.lastActivity), Date.parse(lastOpened[s.id] || '') || 0);

export function protectedSessionIds(sessions: SessionView[], openIds: string[]) {
  return sessions.filter((s) => openIds.includes(s.id) || hasDraft(s.id)).map((s) => s.id);
}

/** Ended or saved sessions idle for 30+ days with no outstanding work. */
export function cleanupCandidates(
  sessions: SessionView[],
  openIds: string[],
  lastOpened: Record<string, string>,
) {
  const protectedIds = protectedSessionIds(sessions, openIds);
  const cutoff = Date.now() - 30 * DAY;
  return sessions.filter(
    (s) =>
      s.canManage &&
      !s.archived &&
      !s.pinned &&
      !protectedIds.includes(s.id) &&
      !s.pendingCount &&
      !s.queuedCount &&
      !['working', 'blocked', 'unknown'].includes(s.status) &&
      (s.status === 'ended' || (s.presence === 'saved' && !s.connected)) &&
      Number.isFinite(Date.parse(s.lastActivity)) &&
      lastTouched(s, lastOpened) <= cutoff,
  );
}

export type CleanupSort = 'oldest' | 'newest' | 'name' | 'host';
export function arrangeCleanup(
  sessions: SessionView[],
  { search, sort, host }: { search: string; sort: CleanupSort; host: string },
  lastOpened: Record<string, string>,
) {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const age = (a: SessionView, b: SessionView) =>
    lastTouched(a, lastOpened) - lastTouched(b, lastOpened);
  return sessions
    .filter((s) => {
      const text = `${sessionLabel(s)} ${s.project} ${s.cwd ?? ''}`.toLowerCase();
      return (host === 'all' || s.hostId === host) && words.every((w) => text.includes(w));
    })
    .sort(
      (a, b) =>
        (sort === 'name'
          ? sessionLabel(a).localeCompare(sessionLabel(b))
          : sort === 'host'
            ? a.hostId.localeCompare(b.hostId)
            : sort === 'newest'
              ? age(b, a)
              : 0) || age(a, b),
    );
}

export function WorkspaceCleanup({
  sessions,
  openIds,
  lastOpened,
  close,
  openArchived,
}: {
  sessions: SessionView[];
  openIds: string[];
  lastOpened: Record<string, string>;
  close: () => void;
  openArchived: () => void;
}) {
  const query = useQueryClient();
  const [selected, setSelected] = useState<string[]>([]);
  const [results, setResults] = useState<{ id: string; archived: boolean; reason: string }[]>([]);
  const [review, setReview] = useState(false);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<CleanupSort>('oldest');
  const [host, setHost] = useState('all');
  const protectedIds = protectedSessionIds(sessions, openIds);
  const candidates = cleanupCandidates(sessions, openIds, lastOpened);
  const active = selected.filter((id) => candidates.some((s) => s.id === id));
  const hosts = [...new Set(candidates.map((s) => s.hostId))].sort();
  const visible = arrangeCleanup(candidates, { search, sort, host }, lastOpened);
  const mutation = useMutation({
    mutationFn: () =>
      api<{ results: typeof results }>('/api/workbench/archive', {
        method: 'POST',
        body: JSON.stringify({ ids: active, protectedIds }),
      }),
    onSuccess: (data) => {
      setResults(data.results);
      setSelected([]);
      setReview(false);
      void query.invalidateQueries({ queryKey: ['sessions'] });
    },
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);
  return (
    <div className="wb-backdrop" onClick={(e) => e.target === e.currentTarget && close()}>
      <section className="wb-dialog" role="dialog" aria-modal="true" aria-labelledby="wb-cleanup-title">
        <div className="wb-dialoghead">
          <h2 id="wb-cleanup-title">Workspace cleanup</h2>
          <button type="button" className="wb-icon" aria-label="Close workspace cleanup" onClick={close}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="wb-dialogbody">
          <p className="wb-muted">
            Review ended or saved sessions with no activity for at least 30 days. Running, blocked,
            pinned, open and locally drafted sessions are excluded. Server rechecks outstanding work
            and terminal ownership.
          </p>
          <div className="wb-notice">
            You can restore anything you archive from{' '}
            <button type="button" className="wb-linkbutton" onClick={openArchived}>
              Archived sessions
            </button>
            . No shell, native conversation or project file is
            deleted. Other devices' unsaved local drafts are not visible here.
          </div>
          <div className="wb-cleanuphead">
            <strong>Eligible · inactive 30+ days</strong>
            <span className="wb-spacer" />
            <button type="button" onClick={() => setSelected(visible.slice(0, 100).map((s) => s.id))}>
              {visible.length === candidates.length
                ? 'Select eligible (up to 100)'
                : 'Select shown (up to 100)'}
            </button>
            <button type="button" onClick={() => setSelected([])}>
              Clear
            </button>
          </div>
          {candidates.length > 0 && (
            <div className="wb-cleanuptools">
              <input
                type="search"
                aria-label="Search sessions to clean up"
                placeholder="Search name or folder"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <label>
                Sort
                <select value={sort} onChange={(e) => setSort(e.target.value as CleanupSort)}>
                  <option value="oldest">Oldest first</option>
                  <option value="newest">Newest first</option>
                  <option value="name">Name</option>
                  <option value="host">Host</option>
                </select>
              </label>
              {hosts.length > 1 && (
                <label>
                  Host
                  <select value={host} onChange={(e) => setHost(e.target.value)}>
                    <option value="all">All hosts</option>
                    {hosts.map((h) => (
                      <option key={h}>{h}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}
          {candidates.length === 0 && <p className="wb-muted">No eligible sessions.</p>}
          {candidates.length > 0 && !visible.length && (
            <p className="wb-muted" role="status">
              No sessions match.
            </p>
          )}
          {visible.map((s) => (
            <label key={s.id} className="wb-cleanuprow">
              <input
                type="checkbox"
                checked={active.includes(s.id)}
                disabled={mutation.isPending}
                onChange={(e) =>
                  setSelected((old) =>
                    e.target.checked ? [...old, s.id].slice(0, 100) : old.filter((id) => id !== s.id),
                  )
                }
              />
              <span className="wb-info">
                <span className="wb-name">{sessionLabel(s)}</span>
                <span className="wb-meta">
                  {s.cwd?.split('/').filter(Boolean).at(-1) || s.project} · {s.hostId}
                </span>
              </span>
              <span className="wb-meta" title={new Date(s.lastActivity).toLocaleDateString()}>
                {Math.floor((Date.now() - lastTouched(s, lastOpened)) / DAY)} days
              </span>
              <span className="wb-eligible">Eligible</span>
            </label>
          ))}
          {mutation.error && <p role="alert">{mutation.error.message}</p>}
          {results.map((r) => (
            <p key={r.id} role="status">
              {sessionLabel(sessions.find((s) => s.id === r.id) ?? ({ project: r.id } as SessionView))}:{' '}
              {r.reason}
            </p>
          ))}
        </div>
        <div className="wb-dialogfoot">
          {!review ? (
            <>
              <span className="wb-meta">
                {active.length} selected
                {active.some((id) => !visible.some((s) => s.id === id)) &&
                  ', including some hidden by your search'}
              </span>
              <span className="wb-spacer" />
              <button type="button" onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className="wb-primary"
                disabled={!active.length || mutation.isPending}
                onClick={() => setReview(true)}
              >
                Review archive ({active.length})
              </button>
            </>
          ) : (
            <div role="group" aria-label="Confirm reversible archive" className="wb-confirm">
              <span>Archive {active.length} selected sessions? You can restore them from Archived sessions.</span>
              <span className="wb-spacer" />
              <button type="button" onClick={() => setReview(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="wb-primary"
                disabled={!active.length || mutation.isPending}
                onClick={() => mutation.mutate()}
              >
                Confirm archive
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
