/**
 * A human terminal is a separate shell associated with an authoritative agent
 * session, not the agent's own pane. Use this key on both client and gateway.
 * CWD is intentionally not normalized: the remote host owns path semantics.
 */
export type TerminalContext = {
  sessionId: string;
  hostId: string;
  cwd: string;
  generation: string;
};
export function terminalContext(session: {
  id: string;
  hostId: string;
  cwd: string;
  generation: string;
}): TerminalContext | undefined {
  if (!session.id || !session.hostId || !session.generation ||
      !session.cwd.startsWith('/') || session.cwd.includes('\0')) return undefined;
  return { sessionId: session.id, hostId: session.hostId, cwd: session.cwd, generation: session.generation };
}
export function terminalContextKey(context: TerminalContext): string {
  return JSON.stringify([context.sessionId, context.hostId, context.cwd, context.generation]);
}
export function sameTerminalContext(a: TerminalContext, b: TerminalContext): boolean {
  return terminalContextKey(a) === terminalContextKey(b);
}
