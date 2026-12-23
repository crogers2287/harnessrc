import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Pause, Play } from 'lucide-react';
import { api } from '@harnessrc/client-sdk';
import type { SessionView, Task } from '@harnessrc/protocol';
import { Dialog } from './Dialog.tsx';
import { queueParts, queueWait } from './task-queue-view.ts';

const statusLabel: Record<string, string> = {
  pending: 'Waiting',
  dispatching: 'Sending',
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  uncertain: 'Delivery not confirmed',
};
const time = (value: string) =>
  new Date(value).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

function Prompt({ text }: { text: string }) {
  if (text.length <= 160 && !text.includes('\n')) return <p>{text}</p>;
  return (
    <details>
      <summary>{text.split('\n')[0].slice(0, 140)}…</summary>
      <p>{text}</p>
    </details>
  );
}

export function QueueView({ session, tasks }: { session: SessionView; tasks: Task[] }) {
  const query = useQueryClient();
  const [editing, setEditing] = useState<Task>();
  const [prompt, setPrompt] = useState('');
  const [resend, setResend] = useState<Task>();
  const [filter, setFilter] = useState('all');
  // One key per task until it succeeds, so repeating a failed request cannot queue it twice.
  const retryKeys = useRef(new Map<string, string>());
  const mutation = useMutation({
    mutationFn: ({
      url,
      method = 'POST',
      body,
    }: {
      url: string;
      method?: string;
      body?: unknown;
    }) => api(url, { method, body: body === undefined ? undefined : JSON.stringify(body) }),
    onSuccess: () => {
      setEditing(undefined);
      setResend(undefined);
    },
    onSettled: () => void query.invalidateQueries({ queryKey: ['detail', session.id] }),
  });
  const base = `/api/sessions/${session.id}`;
  const canQueue = session.capabilities.queueTask;
  const { pending, active, history } = queueParts(session, tasks);
  const waiting = pending.length ? queueWait(session, active) : undefined;
  const shown = history.filter((t) => filter === 'all' || t.status === filter);
  const reorder = (id: string, direction: number) => {
    const ids = pending.map((t) => t.id);
    const index = ids.indexOf(id);
    const target = index + direction;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    mutation.mutate({ url: `${base}/queue`, body: { order: ids } });
  };
  const retry = (t: Task) => {
    const key = retryKeys.current.get(t.id) ?? crypto.randomUUID();
    retryKeys.current.set(t.id, key);
    mutation.mutate(
      { url: `${base}/tasks/${t.id}/retry`, body: { idempotencyKey: key } },
      { onSuccess: () => void retryKeys.current.delete(t.id) },
    );
  };
  const unconfirmed = (t: Task) => t.status === 'uncertain' || t.status === 'running';
  const recovery = (t: Task) => {
    const stale = t.status === 'running' && t.generation !== session.generation;
    const closable = ['failed', 'uncertain'].includes(t.status) || stale;
    const retryable = ['failed', 'uncertain', 'cancelled'].includes(t.status);
    if (!canQueue || !(closable || retryable)) return null;
    return (
      <div className="task-actions">
        {retryable && (
          <button
            disabled={mutation.isPending}
            onClick={() => (t.status === 'failed' ? retry(t) : setResend(t))}
          >
            Queue again
          </button>
        )}
        {closable && (
          <button
            disabled={mutation.isPending}
            onClick={() => mutation.mutate({ url: `${base}/tasks/${t.id}/dismiss` })}
          >
            Dismiss
          </button>
        )}
      </div>
    );
  };
  const card = (t: Task, number?: number) => (
    <article className="task-card" key={t.id}>
      <div className="task-heading">
        {number !== undefined && <span className="task-number">{number}</span>}
        <span className={`task-status ${t.status}`}>{statusLabel[t.status]}</span>
        <time dateTime={t.createdAt}>{time(t.createdAt)}</time>
      </div>
      <Prompt text={t.prompt} />
      {t.error && <p className="error">{t.error}</p>}
      {number === undefined && recovery(t)}
      {number !== undefined && canQueue && (
        <div className="task-actions">
          <button
            onClick={() => {
              setEditing(t);
              setPrompt(t.prompt);
            }}
          >
            Edit
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Move task up"
            title="Move task up"
            disabled={number === 1 || mutation.isPending}
            onClick={() => reorder(t.id, -1)}
          >
            <ArrowUp size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Move task down"
            title="Move task down"
            disabled={number === pending.length || mutation.isPending}
            onClick={() => reorder(t.id, 1)}
          >
            <ArrowDown size={18} aria-hidden="true" />
          </button>
          <button
            className="danger-text"
            disabled={mutation.isPending}
            onClick={() => mutation.mutate({ url: `${base}/tasks/${t.id}`, method: 'DELETE' })}
          >
            Cancel task
          </button>
        </div>
      )}
    </article>
  );
  return (
    <div className="page-content">
      <div className="section-intro">
        <div>
          <h3>Next in line</h3>
          <p>Tasks run one at a time after the agent is ready and pending requests are resolved.</p>
        </div>
        {canQueue && (
          <button
            className="secondary"
            disabled={mutation.isPending}
            onClick={() =>
              mutation.mutate({ url: `${base}/queue`, body: { paused: !session.queuePaused } })
            }
          >
            {session.queuePaused ? <Play size={17} /> : <Pause size={17} />}{' '}
            {session.queuePaused ? 'Resume' : 'Pause'}
          </button>
        )}
      </div>
      {(waiting || session.queuePaused) && (
        <p className="connection-banner" role="status">
          {waiting ?? 'Dispatch is paused. Pending work stays saved.'}
        </p>
      )}
      {pending.length === 0 && (
        <p role="status">
          Nothing is waiting. Add an instruction from the conversation; it stays saved even if this
          device disconnects.
        </p>
      )}
      {pending.map((t, index) => card(t, index + 1))}
      {active.length > 0 && (
        <section aria-label="In progress">
          <h3>In progress</h3>
          {active.map((t) => card(t))}
        </section>
      )}
      {history.length > 0 && (
        <details className="task-history">
          <summary>History ({history.length})</summary>
          <label>
            Show
            <select
              aria-label="Filter task history"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="all">All</option>
              <option value="completed">Completed</option>
              <option value="failed">Failed</option>
              <option value="cancelled">Cancelled</option>
              <option value="uncertain">Delivery not confirmed</option>
            </select>
          </label>
          {shown.length ? shown.map((t) => card(t)) : <p>No tasks with this status.</p>}
        </details>
      )}
      {mutation.error && (
        <p role="alert" className="error">
          {mutation.error.message}
        </p>
      )}
      {resend && (
        <Dialog title="Queue this again?" close={() => setResend(undefined)}>
          <p>
            {unconfirmed(resend)
              ? 'Relay could not confirm whether the agent received this. If it did, the work may run twice. Check the conversation first.'
              : 'This was cancelled or dismissed and may already have reached the agent. Queuing it again could run the work twice.'}
          </p>
          <button className="primary" disabled={mutation.isPending} onClick={() => retry(resend)}>
            Queue again
          </button>
        </Dialog>
      )}
      {editing && (
        <Dialog title="Edit queued task" close={() => setEditing(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              mutation.mutate({
                url: `${base}/tasks/${editing.id}`,
                method: 'PATCH',
                body: { prompt },
              });
            }}
          >
            <label>
              Instruction
              <textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                rows={5}
                required
              />
            </label>
            <button className="primary" disabled={mutation.isPending}>
              Save task
            </button>
          </form>
        </Dialog>
      )}
    </div>
  );
}
