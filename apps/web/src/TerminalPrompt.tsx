import { useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, TerminalSquare } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@harnessrc/client-sdk';

type Menu = { options: string[]; selected: number };
type Key = 'up' | 'down' | 'enter' | 'ctrl+a' | 'q';
const KEYS: { key: Key; label: string; name: string }[] = [
  { key: 'up', label: '↑', name: 'Up arrow' },
  { key: 'down', label: '↓', name: 'Down arrow' },
  { key: 'enter', label: 'Enter', name: 'Enter' },
];

/**
 * A prompt that exists only in the terminal: a question asked while Relay was down, or a startup
 * menu such as a folder-trust check. The gateway returns the screen when the session is blocked
 * or a menu is on screen; a parsed menu can be answered here, which sends only arrow keys and
 * Enter after the gateway confirms the same menu is still showing.
 */
export function TerminalPrompt({
  sessionId,
  blocked,
  canEscape,
  canAnswer,
  busy,
  openTerminal,
  escape,
}: {
  sessionId: string;
  blocked: boolean;
  canEscape: boolean;
  canAnswer: boolean;
  busy: boolean;
  /** Opens the agent's own terminal at full size, where a cut-off prompt can be read. */
  openTerminal?: () => void;
  escape: () => Promise<unknown>;
}) {
  const query = useQueryClient();
  const screen = useQuery<{
    text: string;
    readAt: string;
    menu?: Menu;
    truncated?: boolean;
    pager?: boolean;
  }>({
    queryKey: ['terminal-prompt', sessionId],
    queryFn: () => api(`/api/sessions/${sessionId}/terminal-prompt`),
    refetchInterval: blocked ? 3000 : 4000,
    retry: false,
  });
  const menu = screen.data?.menu;
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  const [sending, setSending] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const truncated = screen.data?.truncated;
  const block = useRef<HTMLPreElement>(null);
  const text = screen.data?.text;
  useEffect(() => {
    // The prompt and its choices sit at the bottom of the screen.
    if (block.current) block.current.scrollTop = block.current.scrollHeight;
  }, [text]);
  if (text === undefined || screen.isError) return null;
  const answer = async (body: { choice: number; seen: Menu } | { key: Key }, done: string) => {
    setSending(true);
    setResult(undefined);
    try {
      await api(`/api/sessions/${sessionId}/terminal-prompt/answer`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setResult({ ok: true, text: done });
    } catch (error) {
      setResult({
        ok: false,
        text: error instanceof Error ? error.message : 'Not sent. Try again.',
      });
    } finally {
      setSending(false);
      void query.invalidateQueries({ queryKey: ['terminal-prompt', sessionId] });
    }
  };
  const press = async () => {
    setSending(true);
    setResult(undefined);
    try {
      await escape();
      setResult({ ok: true, text: 'Esc sent. Now send your answer below.' });
    } catch (error) {
      setResult({
        ok: false,
        text: error instanceof Error ? error.message : 'Esc was not sent. Try again.',
      });
    } finally {
      setSending(false);
      void query.invalidateQueries({ queryKey: ['terminal-prompt', sessionId] });
    }
  };
  return (
    <section className="terminal-prompt" aria-labelledby={`terminal-prompt-${sessionId}`}>
      <div className="terminal-prompt-head">
        <TerminalSquare size={16} aria-hidden="true" />
        <strong id={`terminal-prompt-${sessionId}`}>Waiting on a prompt in the terminal</strong>
        <button
          type="button"
          className="terminal-prompt-expand"
          aria-expanded={expanded}
          aria-controls={`terminal-prompt-screen-${sessionId}`}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? (
            <Minimize2 size={14} aria-hidden="true" />
          ) : (
            <Maximize2 size={14} aria-hidden="true" />
          )}
          {expanded ? 'Shrink' : 'Expand'}
        </button>
      </div>
      {screen.data?.pager && canAnswer && (
        <div className="terminal-prompt-cut" role="note">
          <span>Showing the full request. Close it to get back to the choices.</span>
          <button
            type="button"
            className="primary"
            disabled={sending || busy}
            onClick={() => void answer({ key: 'q' }, 'Closed the full request.')}
          >
            Close full request
          </button>
        </div>
      )}
      {truncated && (
        <div className="terminal-prompt-cut" role="note">
          <span>Part of this request is hidden. Read all of it before you approve.</span>
          {openTerminal && (
            <button type="button" className="primary" onClick={openTerminal}>
              Open full terminal
            </button>
          )}
          {canAnswer && (
            <button
              type="button"
              className="secondary"
              disabled={sending || busy}
              onClick={() => {
                setExpanded(true);
                void answer({ key: 'ctrl+a' }, 'Opened the full request.');
              }}
            >
              View all (Ctrl+A)
            </button>
          )}
        </div>
      )}
      {menu && canAnswer && (
        <div className="terminal-prompt-options" role="group" aria-label="Terminal options">
          {menu.options.map((option, choice) => (
            <button
              key={`${choice}-${option}`}
              type="button"
              className={choice === menu.selected ? 'primary' : 'secondary'}
              disabled={sending || busy}
              aria-describedby={
                choice === menu.selected ? `terminal-prompt-hl-${sessionId}` : undefined
              }
              onClick={() => void answer({ choice, seen: menu }, `Chose “${option}”.`)}
            >
              {option}
            </button>
          ))}
          <span id={`terminal-prompt-hl-${sessionId}`} hidden>
            Highlighted in the terminal
          </span>
        </div>
      )}
      <pre
        ref={block}
        id={`terminal-prompt-screen-${sessionId}`}
        className={`terminal-prompt-screen${expanded ? ' expanded' : ''}`}
        tabIndex={0}
        aria-label="Terminal screen (read-only)"
      >
        {text || '(The terminal screen is empty.)'}
      </pre>
      <div className="terminal-prompt-actions">
        <p>
          {menu && canAnswer
            ? 'Pick an option above, or use the keys.'
            : 'Press Esc, then send your answer as a normal message.'}
        </p>
        {canAnswer &&
          KEYS.map(({ key, label, name }) => (
            <button
              key={key}
              type="button"
              className="secondary terminal-prompt-key"
              aria-label={name}
              disabled={sending || busy}
              onClick={() => void answer({ key }, `${name} sent.`)}
            >
              {label}
            </button>
          ))}
        {openTerminal && !truncated && (
          <button type="button" className="secondary" onClick={openTerminal}>
            Open terminal
          </button>
        )}
        {canEscape && (
          <button
            type="button"
            className="secondary"
            disabled={sending || busy}
            onClick={() => void press()}
          >
            {sending ? 'Sending Esc…' : 'Esc (cancel prompt)'}
          </button>
        )}
      </div>
      <p
        role="status"
        className={`terminal-prompt-result${result && !result.ok ? ' terminal-prompt-error' : ''}`}
      >
        {result?.text}
      </p>
    </section>
  );
}
