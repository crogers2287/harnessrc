import { redact, type Interaction, type Session } from '@harnessrc/protocol';
import type { Runtime } from './runtime.ts';

/** Most characters of screen text returned; the prompt sits at the bottom, so the tail is kept. */
export const TERMINAL_PROMPT_MAX_CHARS = 12_000;
const OPEN = ['pending', 'responding', 'answered', 'uncertain'];

/** True while Relay itself holds a question or approval the user can still act on. */
export function hasOpenInteraction(interactions: Interaction[], now = Date.now()) {
  return interactions.some((i) => OPEN.includes(i.status) && Date.parse(i.expiresAt) > now);
}

/**
 * A Claude Code question asked while the gateway was down never reaches Relay: the hook fails
 * open and the prompt exists only in the terminal. Herdr still reports the pane as blocked, so
 * show the terminal's screen (read-only) to explain what the agent is waiting on.
 */
export function terminalPromptEligible(session: Session, interactions: Interaction[]) {
  return (
    session.status === 'blocked' &&
    session.ownership === 'herdr-cli' &&
    !!session.paneId &&
    !hasOpenInteraction(interactions)
  );
}

export function cleanScreen(raw: string) {
  const text = raw
    // eslint-disable-next-line no-control-regex -- terminal escape sanitization
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    // eslint-disable-next-line no-control-regex -- terminal escape sanitization
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    // eslint-disable-next-line no-control-regex -- terminal escape sanitization
    .replace(/\u001b[@-_]/g, '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex -- keep only newline and tab controls
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n+$/, '');
  const capped =
    text.length > TERMINAL_PROMPT_MAX_CHARS
      ? text.slice(text.length - TERMINAL_PROMPT_MAX_CHARS).replace(/^[^\n]*\n/, '')
      : text;
  return String(redact(capped));
}

/** Screen text for an eligible session, or undefined when the fallback does not apply. */
export async function terminalPrompt(runtime: Runtime, id: string) {
  const session = runtime.store.session(id);
  if (!terminalPromptEligible(session, runtime.store.interactions(id))) return undefined;
  const client = runtime.clients.get(session.hostId);
  if (!client) return undefined;
  // The pane comes from the stored session and must still belong to it before it is read.
  await runtime.assertBinding(session);
  const { read } = await client.request('pane.read', {
    pane_id: session.paneId,
    source: 'visible',
    lines: 80,
  });
  return { text: cleanScreen(String(read?.text ?? '')), readAt: new Date().toISOString() };
}
