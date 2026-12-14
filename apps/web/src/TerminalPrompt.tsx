import { useEffect, useRef, useState } from 'react';
import { TerminalSquare } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@harnessrc/client-sdk';

/**
 * Shown when Herdr says the agent is blocked but Relay holds no question for it: the prompt was
 * asked only in the terminal (for example while Relay was down). The screen is read-only text.
 */
export function TerminalPrompt({
  sessionId,
  canEscape,
  busy,
  escape,
}: {
  sessionId: string;
  canEscape: boolean;
  busy: boolean;
  escape: () => Promise<unknown>;
}) {
  const query = useQueryClient();
  const screen = useQuery<{ text: string; readAt: string }>({
    queryKey: ['terminal-prompt', sessionId],
    queryFn: () => api(`/api/sessions/${sessionId}/terminal-prompt`),
    refetchInterval: 3000,
    retry: false,
  });
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  const [sending, setSending] = useState(false);
  const block = useRef<HTMLPreElement>(null);
  const text = screen.data?.text;
  useEffect(() => {
    // The prompt and its choices sit at the bottom of the screen.
    if (block.current) block.current.scrollTop = block.current.scrollHeight;
  }, [text]);
  if (text === undefined || screen.isError) return null;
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
      </div>
      <pre
        ref={block}
        className="terminal-prompt-screen"
        tabIndex={0}
        aria-label="Terminal screen (read-only)"
      >
        {text || '(The terminal screen is empty.)'}
      </pre>
      <div className="terminal-prompt-actions">
        <p>Press Esc, then send your answer as a normal message.</p>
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
