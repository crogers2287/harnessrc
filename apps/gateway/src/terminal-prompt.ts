import { hasTerminal, redact, type Interaction, type Session } from '@harnessrc/protocol';
import type { Runtime } from './runtime.ts';

/** Most characters of screen text returned; the prompt sits at the bottom, so the tail is kept. */
export const TERMINAL_PROMPT_MAX_CHARS = 12_000;
const OPEN = ['pending', 'responding', 'answered', 'uncertain'];

/** True while Relay itself holds a question or approval the user can still act on. */
export function hasOpenInteraction(interactions: Interaction[], now = Date.now()) {
  return interactions.some((i) => OPEN.includes(i.status) && Date.parse(i.expiresAt) > now);
}

/** A just-answered prompt can stay on screen this long before the agent redraws. */
const SETTLE_MS = 5000;
/** Longest an answered prompt may explain a "blocked" status that never cleared. */
const LEFTOVER_MS = 120_000;

/**
 * True when "blocked" is left over from a request already answered in Relay: either the answer was
 * given moments ago, or the agent has worked since and never became unblocked in between. A block
 * that began after the answer is a new prompt and is always shown.
 */
export function answeredBlock(
  interactions: Interaction[],
  blockedSince: number | undefined,
  lastProgress: number,
  now = Date.now(),
) {
  const answered = Math.max(
    0,
    ...interactions.map((i) =>
      ['answered', 'resolved'].includes(i.status) ? Date.parse(i.respondedAt ?? '') || 0 : 0,
    ),
  );
  if (!answered || now - answered > LEFTOVER_MS) return false;
  if (blockedSince === undefined || blockedSince > answered) return false;
  return now - answered < SETTLE_MS || lastProgress > answered;
}

/** When the agent last reported activity of its own, ignoring Relay's approval bookkeeping. */
export function lastProgress(runtime: Runtime, id: string) {
  const row = runtime.store.db
    .prepare(
      `SELECT MAX(json_extract(body,'$.timestamp')) AS at FROM (
        SELECT body FROM events WHERE session_id=? ORDER BY sequence DESC LIMIT 50
      ) WHERE json_extract(body,'$.kind') NOT IN ('approval.request','approval.response','question','task.queued')`,
    )
    .get(id);
  return Date.parse(String(row?.at ?? '')) || 0;
}

/**
 * Some prompts exist only in the terminal: a Claude Code question asked while the gateway was
 * down (the hook fails open), or a startup menu such as Claude's folder-trust check or Codex's
 * trust prompt, which Herdr reports as idle. Relay shows the screen and, where it can parse a
 * menu, lets the user pick an option from the chat.
 */
export function terminalPromptEligible(session: Session, interactions: Interaction[]) {
  return (
    hasTerminal(session) &&
    !!session.paneId &&
    !['ended', 'offline', 'done'].includes(session.status) &&
    !hasOpenInteraction(interactions)
  );
}

export type TerminalMenu = { options: string[]; selected: number };
const FOOTER =
  /\b(?:enter|return) to (?:confirm|select|continue|submit|choose)\b|\besc to (?:cancel|go back|exit)\b|\bpress enter to continue\b|↑\/?↓ to (?:navigate|select|move)/i;
const CURSOR = /^(\s*)([❯›▶➤>])\s+(\S.*)$/;

/**
 * A terminal selection menu: option lines at one indent, exactly one marked by a cursor glyph,
 * followed by a key hint footer. Anything less certain is not a menu; the screen still shows.
 */
export function parseMenu(screen: string): TerminalMenu | undefined {
  const lines = screen.split('\n').slice(-60);
  let footer = -1;
  for (let i = lines.length - 1; i >= 0 && footer < 0; i--) if (FOOTER.test(lines[i])) footer = i;
  if (footer < 0) return undefined;
  let cursor = -1;
  for (let i = footer - 1; i >= Math.max(0, footer - 30) && cursor < 0; i--)
    if (CURSOR.test(lines[i])) cursor = i;
  if (cursor < 0) return undefined;
  const [, lead, glyph] = lines[cursor].match(CURSOR)!;
  const column = lines[cursor].indexOf(glyph, lead.length) + 1;
  const textColumn = column + lines[cursor].slice(column).search(/\S/);
  const indentOf = (line: string) => line.search(/\S/);
  const optionText = (line: string) => {
    const marked = line.match(CURSOR);
    if (marked && marked[1].length === column - 1) return marked[3].trim();
    return indentOf(line) === textColumn ? line.trim() : undefined;
  };
  let start = cursor;
  while (start > 0 && lines[start - 1].trim() && optionText(lines[start - 1]) !== undefined)
    start--;
  let end = cursor;
  while (
    end + 1 < footer &&
    lines[end + 1].trim() &&
    (optionText(lines[end + 1]) !== undefined || indentOf(lines[end + 1]) > textColumn)
  )
    end++;
  const options: string[] = [];
  let selected = -1;
  for (let i = start; i <= end; i++) {
    const text = optionText(lines[i]);
    if (text === undefined) continue; // a deeper-indented description line under an option
    if (i === cursor) selected = options.length;
    options.push(text.slice(0, 200));
  }
  if (selected < 0 || options.length < 2 || options.length > 12) return undefined;
  return { options, selected };
}

/** Arrow keys from the highlighted option to the chosen one, then Enter. */
export function menuKeys(menu: TerminalMenu, choice: number) {
  const step = choice - menu.selected;
  return [...Array<string>(Math.abs(step)).fill(step > 0 ? 'down' : 'up'), 'enter'];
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

async function readScreen(runtime: Runtime, id: string) {
  const session = runtime.store.session(id);
  if (!terminalPromptEligible(session, runtime.store.interactions(id))) return undefined;
  const client = runtime.clients.get(session.hostId);
  if (!client) return undefined;
  if (runtime.blockAnswered(id)) return undefined;
  // The pane comes from the stored session and must still belong to it before it is read.
  await runtime.assertBinding(session);
  const { read } = await client.request('pane.read', {
    pane_id: session.paneId,
    source: 'visible',
    lines: 80,
  });
  const visible = cleanScreen(String(read?.text ?? ''));
  let text = visible;
  // A pane only a few rows high shows the key hint and not the question. Add the lines above it to
  // read; options still come only from what is on screen, since older lines may be stale.
  if (visible.split('\n').length < 8) {
    const { read: recent } = await client.request('pane.read', {
      pane_id: session.paneId,
      source: 'recent',
      lines: 40,
    });
    text = cleanScreen(String(recent?.text ?? '')) || visible;
  }
  return { session, client, text, menu: parseMenu(visible) };
}

/**
 * Screen text when the session is blocked, or when the screen shows a selection menu (startup
 * trust prompts leave the session idle). Undefined when there is nothing to answer.
 */
export async function terminalPrompt(runtime: Runtime, id: string) {
  const read = await readScreen(runtime, id);
  if (!read || (read.session.status !== 'blocked' && !read.menu)) return undefined;
  return {
    text: read.text,
    menu: read.menu,
    // Codex cuts a long command to fit the pane: "[… 21 lines] ^a view all".
    // The full-screen reader that key opens; `q` closes it.
    pager: PAGER.test(read.text),
    truncated: /(?:\^|ctrl[ +-]?)a\b[^\n]{0,20}\bview all\b/i.test(read.text),
    readAt: new Date().toISOString(),
  };
}

const PAGER = /\bq\b[^\n]{0,12}\bto (?:quit|close)\b/i;
const KEYS = ['up', 'down', 'enter', 'esc', 'ctrl+a', 'q'] as const;
const answering = new Set<string>();
export class TerminalPromptChanged extends Error {
  statusCode = 409;
}

/**
 * Answer a terminal menu, or press one navigation key. The option is chosen against the menu the
 * user saw: the screen is read again and must still show the same options and highlight, so a
 * double tap or a prompt that already moved on never sends keys to whatever replaced it.
 */
export async function answerTerminalPrompt(
  runtime: Runtime,
  id: string,
  deviceId: string,
  body: { choice: number; seen: TerminalMenu } | { key: (typeof KEYS)[number] },
) {
  if (answering.has(id)) throw new TerminalPromptChanged('Another answer is being sent.');
  answering.add(id);
  try {
    const read = await readScreen(runtime, id);
    if (!read || (read.session.status !== 'blocked' && !read.menu))
      throw new TerminalPromptChanged('The terminal prompt is gone.');
    let keys: string[];
    if ('key' in body) {
      if (!KEYS.includes(body.key)) throw new Error('Key not allowed');
      if (body.key === 'q' && !PAGER.test(read.text))
        throw new TerminalPromptChanged('The full view is already closed.');
      keys = [body.key];
    } else {
      const { menu } = read;
      if (
        !menu ||
        menu.selected !== body.seen.selected ||
        menu.options.length !== body.seen.options.length ||
        menu.options.some((o, i) => o !== body.seen.options[i])
      )
        throw new TerminalPromptChanged('The terminal prompt changed. Check it and try again.');
      if (!Number.isInteger(body.choice) || body.choice < 0 || body.choice >= menu.options.length)
        throw new Error('Option out of range');
      keys = menuKeys(menu, body.choice);
    }
    await read.client.request('agent.send_keys', { target: read.session.paneId, keys });
    runtime.store.audit(deviceId, 'session.terminal_prompt.keys', id, { keys });
    return { sent: keys };
  } finally {
    answering.delete(id);
  }
}

/**
 * Work the agent reports only on its screen. Today that is compaction: Claude Code shows
 * "· Compacting conversation… (4m 39s · ↓ 14.2k tokens)" above its input box while the session
 * still reads as working. Only a spinner-led status line near the bottom counts, so a quoted or
 * finished ("Compacted") compaction in the scrollback never does.
 */
export function parseActivity(screen: string) {
  for (const line of screen.split('\n').slice(-16).reverse()) {
    const match = line.match(/^\s*[^\w\s]{1,2}\s+Compacting (?:conversation|context)\b(.*)$/i);
    if (!match) continue;
    const elapsed = match[1].match(/\((\d+h )?(\d+m )?\d+s\b/)?.[0].slice(1);
    return { kind: 'compacting' as const, ...(elapsed ? { elapsed } : {}) };
  }
  return undefined;
}

export async function terminalActivity(runtime: Runtime, id: string) {
  const session = runtime.store.session(id);
  if (session.status !== 'working') return undefined;
  const read = await readScreen(runtime, id);
  return read ? parseActivity(read.text) : undefined;
}
