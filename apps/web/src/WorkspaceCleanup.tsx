import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { SessionView } from '@harnessrc/protocol';
import { api } from '@harnessrc/client-sdk';
import { sessionLabel } from './SessionActions.tsx';
import { restoreFiles } from './attachments.tsx';

function hasDraft(id: string) {
  try { return !!sessionStorage.getItem('relay-draft:' + id)?.trim() || restoreFiles(id).length > 0; }
  catch { return true; }
}
export function WorkspaceCleanup({ sessions, openIds, lastOpened }: { sessions: SessionView[]; openIds: string[]; lastOpened: Record<string,string> }) {
  const query = useQueryClient();
  const [selected, setSelected] = useState<string[]>([]);
  const [results, setResults] = useState<{ id: string; archived: boolean; reason: string }[]>([]);
  const [review, setReview] = useState(false);
  const protectedIds = sessions.filter(s => openIds.includes(s.id) || hasDraft(s.id)).map(s => s.id);
  const cutoff = Date.now() - 30 * 86400000;
  const candidates = sessions.filter(s => s.canManage && !s.archived && !s.pinned &&
    !protectedIds.includes(s.id) && !s.pendingCount && !s.queuedCount &&
    !['working','blocked','unknown'].includes(s.status) &&
    (s.status === 'ended' || (s.presence === 'saved' && !s.connected)) &&
    Number.isFinite(Date.parse(s.lastActivity)) &&
    Math.max(Date.parse(s.lastActivity), Date.parse(lastOpened[s.id] || '') || 0) <= cutoff);
  const active = selected.filter(id => candidates.some(s => s.id === id));
  const mutation = useMutation({
    mutationFn: () => api<{ results: typeof results }>('/api/workbench/archive', { method: 'POST', body: JSON.stringify({ ids: active, protectedIds }) }),
    onSuccess: data => {
      setResults(data.results); setSelected([]); setReview(false);
      void query.invalidateQueries({ queryKey: ['sessions'] });
    },
  });
  return <section className="workbench-cleanup page-content">
    <h2>Workspace cleanup</h2><p>Review ended or saved sessions with no activity for at least 30 days. Running, blocked, pinned, open and locally drafted sessions are excluded. Server rechecks outstanding work and terminal ownership.</p>
    <p>Archiving is reversible from History. No shell, native conversation or project file is deleted. Other devices' unsaved local drafts are not visible here.</p>
    <div className="workbench-cleanup-actions"><button className="secondary" onClick={() => setSelected(candidates.slice(0,100).map(s=>s.id))}>Select eligible (up to 100)</button><button className="secondary" onClick={() => setSelected([])}>Clear</button></div>
    {candidates.length === 0 && <p>No eligible sessions.</p>}
    {candidates.map(s => <label key={s.id} className="workbench-cleanup-row">
      <input type="checkbox" checked={active.includes(s.id)} disabled={mutation.isPending} onChange={e => setSelected(old => e.target.checked ? [...old,s.id].slice(0,100) : old.filter(id => id !== s.id))}/>
      <span><strong>{sessionLabel(s)}</strong><small>{s.hostId} · {s.cwd}</small><small>Last activity {new Date(s.lastActivity).toLocaleDateString()}</small></span>
    </label>)}
    {!review ? <button className="primary" disabled={!active.length || mutation.isPending} onClick={() => setReview(true)}>Review archive ({active.length})</button> :
      <div role="group" aria-label="Confirm reversible archive"><p>Archive {active.length} selected sessions? You can restore them from History.</p><button className="secondary" onClick={() => setReview(false)}>Cancel</button><button className="primary" disabled={!active.length || mutation.isPending} onClick={() => mutation.mutate()}>Confirm archive</button></div>}
    {mutation.error && <p role="alert">{mutation.error.message}</p>}
    {results.map(r => <p key={r.id} role="status">{sessionLabel(sessions.find(s => s.id === r.id) ?? ({project:r.id} as SessionView))}: {r.reason}</p>)}
  </section>;
}
