import type { SessionView, Task } from '@harnessrc/protocol';

const ACTIVE = ['running', 'dispatching', 'uncertain'];

/** Splits a session's work the way the gateway's queue treats it. */
export function queueParts(session: Pick<SessionView, 'generation'>, tasks: Task[]) {
  const current = (t: Task) => t.generation === session.generation;
  const pending = tasks
    .filter((t) => t.status === 'pending')
    .sort((a, b) => a.position - b.position);
  // Directly sent messages hold the queue too, so they are listed while they do.
  const active = tasks.filter((t) => ACTIVE.includes(t.status) && current(t));
  const history = tasks
    .filter(
      (t) =>
        t.status !== 'pending' &&
        !active.includes(t) &&
        (t.delivery !== 'immediate' || ACTIVE.includes(t.status)),
    )
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return { pending, active, history };
}

/** Why the next task has not started, in the order the gateway checks. */
export function queueWait(session: SessionView, active: Task[]): string | undefined {
  if (session.queuePaused) return 'The queue is paused. Resume it to continue.';
  if (!session.connected) return 'The agent is offline. The queue continues when it reconnects.';
  if (session.pendingCount > 0) return 'The agent is waiting for your answer to a request.';
  if (active.some((t) => t.status === 'uncertain'))
    return 'Relay could not confirm an earlier message. Dismiss it or queue it again to continue.';
  if (active.length) return 'The agent is working on an earlier message.';
  if (session.status === 'blocked') return 'The agent is waiting for input in its terminal.';
  if (session.status !== 'idle' && session.status !== 'done')
    return 'The agent is busy. The next task starts when it is ready.';
  return undefined;
}
