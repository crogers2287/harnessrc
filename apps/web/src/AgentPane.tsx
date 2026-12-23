import { useLayoutEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { websocketUrl } from '@harnessrc/client-sdk';
import type { SessionView } from '@harnessrc/protocol';
import { Keyboard } from 'lucide-react';
import { controlByte } from './agent-keys.ts';

const KEYS: { label: string; name: string; data: string }[] = [
  { label: 'Esc', name: 'Escape', data: '\u001b' },
  { label: 'Tab', name: 'Tab', data: '\t' },
  { label: '↑', name: 'Up arrow', data: '\u001b[A' },
  { label: '↓', name: 'Down arrow', data: '\u001b[B' },
  { label: '←', name: 'Left arrow', data: '\u001b[D' },
  { label: '→', name: 'Right arrow', data: '\u001b[C' },
  { label: 'PgUp', name: 'Page up', data: '\u001b[5~' },
  { label: 'PgDn', name: 'Page down', data: '\u001b[6~' },
  { label: 'Enter', name: 'Enter', data: '\r' },
  { label: 'Ctrl+C', name: 'Control C, interrupt', data: '\u0003' },
];
const TAKEN = 4409;
type Refusal = 'approval-open' | 'prompt-open';

/**
 * The agent's own terminal, live. One device at a time has the keyboard and sizes the pane to its
 * panel; others watch until they take control. The gateway decides what may be typed while a
 * permission request is open.
 */
export function AgentPane({ session, contextKey }: { session: SessionView; contextKey: string }) {
  const el = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal>(undefined);
  const sendRef = useRef<(message: unknown) => void>(undefined);
  const ctrlRef = useRef(false);
  const [ctrl, setCtrl] = useState(false);
  const [connection, setConnection] = useState<{
    mode: 'control' | 'observe';
    takeover?: boolean;
    attempt: number;
  }>({ mode: 'control', attempt: 0 });
  const [state, setState] = useState<'connecting' | 'live' | 'closed'>('connecting');
  const [problem, setProblem] = useState('');
  const [refused, setRefused] = useState<Refusal>();
  const { mode, takeover, attempt } = connection;
  const sessionId = session.id;
  const connect = (next: 'control' | 'observe', take = false) => {
    setState('connecting');
    setProblem('');
    setRefused(undefined);
    setConnection((old) => ({ mode: next, takeover: take, attempt: old.attempt + 1 }));
  };
  const holdCtrl = (on: boolean) => {
    ctrlRef.current = on;
    setCtrl(on);
  };

  useLayoutEffect(() => {
    const host = el.current;
    if (!host) return;
    let stopped = false;
    let ready = false;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let clear: ReturnType<typeof setTimeout> | undefined;
    const terminal = new Terminal({
      fontFamily: 'Consolas, Menlo, monospace',
      fontSize: 13,
      cursorBlink: false,
      disableStdin: true,
      theme: { background: '#1b1826', foreground: '#d7dce3' },
      scrollback: 2000,
    });
    terminalRef.current = terminal;
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host);
    // Do not allow generated escape sequences to modify the browser clipboard.
    terminal.parser.registerOscHandler(52, () => true);
    const measure = () => {
      // A minimized panel must not shrink the agent's screen to nothing.
      if (host.clientHeight < 40 || host.clientWidth < 80) return false;
      try {
        fit.fit();
      } catch {
        return false;
      }
      return true;
    };
    const size = () => ({
      cols: Math.min(300, Math.max(2, terminal.cols)),
      rows: Math.min(120, Math.max(2, terminal.rows)),
    });
    measure();
    const opened = size();
    const ws = new WebSocket(
      websocketUrl(
        `/api/sessions/${encodeURIComponent(sessionId)}/agent-pane/stream?${new URLSearchParams({
          key: contextKey,
          mode,
          cols: String(opened.cols),
          rows: String(opened.rows),
          ...(takeover ? { takeover: '1' } : {}),
        })}`,
      ),
    );
    const send = (message: unknown) => {
      if (!stopped && ready && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    };
    const type = (data: string) => {
      const bytes = new TextEncoder().encode(data);
      for (let offset = 0; offset < bytes.length; offset += 8192) {
        if (ws.bufferedAmount > 256 * 1024) return ws.close();
        send({
          type: 'terminal.input',
          bytes: btoa(String.fromCharCode(...bytes.slice(offset, offset + 8192))),
        });
      }
    };
    sendRef.current = send;
    const input = terminal.onData((data) => {
      const chord = ctrlRef.current ? controlByte(data) : undefined;
      if (ctrlRef.current) holdCtrl(false);
      type(chord ?? data);
    });
    const observer = new ResizeObserver(() => {
      clearTimeout(settle);
      settle = setTimeout(() => {
        if (stopped || !measure()) return;
        if (mode === 'control') send({ type: 'terminal.resize', ...size() });
        // A watcher's stream has a fixed size, so it reconnects at the new one.
        else if (size().cols !== opened.cols || size().rows !== opened.rows)
          setConnection((old) => ({ ...old, attempt: old.attempt + 1 }));
      }, 150);
    });
    observer.observe(host);
    ws.onmessage = (event) => {
      if (stopped) return;
      try {
        const frame = JSON.parse(event.data);
        if (frame.type === 'ready') {
          ready = true;
          setState('live');
          if (mode === 'control') {
            terminal.options.disableStdin = false;
            // Touch devices would pop up the on-screen keyboard over the prompt.
            if (matchMedia('(pointer: fine)').matches) terminal.focus();
          }
        } else if (frame.type === 'refused') {
          setRefused(frame.reason);
          clearTimeout(clear);
          clear = setTimeout(() => setRefused(undefined), 10_000);
        } else if (frame.type === 'terminal.frame' && typeof frame.bytes === 'string') {
          if (frame.full) terminal.reset();
          terminal.write(Uint8Array.from(atob(frame.bytes), (c) => c.charCodeAt(0)));
        }
      } catch {
        ws.close();
      }
    };
    ws.onclose = (event) => {
      if (stopped) return;
      ready = false;
      terminal.options.disableStdin = true;
      if (event.code === TAKEN) {
        // Keep watching; taking the keyboard back is the user's choice.
        setState('connecting');
        setConnection((old) => ({ mode: 'observe', attempt: old.attempt + 1 }));
        return;
      }
      setState('closed');
      setProblem(event.reason || 'Disconnected');
    };
    return () => {
      stopped = true;
      clearTimeout(settle);
      clearTimeout(clear);
      observer.disconnect();
      input.dispose();
      ws.onmessage = ws.onclose = null;
      ws.close();
      sendRef.current = undefined;
      terminalRef.current = undefined;
      terminal.dispose();
    };
  }, [sessionId, contextKey, mode, takeover, attempt]);

  const live = state === 'live';
  const typing = live && mode === 'control';
  const press = (data: string) => {
    sendRef.current?.({ type: 'terminal.input', bytes: btoa(data) });
    if (matchMedia('(pointer: fine)').matches) terminalRef.current?.focus();
  };
  return (
    <>
      <div className="workbench-terminal-status wb-agentstatus">
        <span role="status">
          {state === 'connecting'
            ? 'Connecting to the agent’s terminal…'
            : state === 'closed'
              ? problem
              : typing
                ? `Live · your keys go to ${session.harness}`
                : 'Watching · another device has the keyboard'}
        </span>
        {state === 'closed' && (
          <button type="button" onClick={() => connect('control')}>
            Reconnect
          </button>
        )}
        {live && mode === 'observe' && (
          <button type="button" onClick={() => connect('control', true)}>
            Take control
          </button>
        )}
        {typing && <span className="wb-agenthint">Ctrl+` leaves the terminal</span>}
      </div>
      <div
        className="workbench-terminal-screen"
        ref={el}
        role="group"
        aria-label={typing ? 'Agent terminal' : 'Agent terminal (watching)'}
      />
      <div className="wb-agentkeys" role="group" aria-label="Send keys to the agent">
        {refused && (
          <p role="alert">
            {refused === 'approval-open'
              ? 'Not typed: a permission request is waiting, and a letter could approve it. Use the arrows, Enter or Esc here, or answer the card in the chat.'
              : 'Not typed: a prompt is open, and a letter could answer it.'}
            {refused === 'prompt-open' && (
              <button
                type="button"
                onClick={() => {
                  sendRef.current?.({ type: 'agent.type-anyway' });
                  setRefused(undefined);
                  terminalRef.current?.focus();
                }}
              >
                Type anyway
              </button>
            )}
          </p>
        )}
        <button
          type="button"
          className="wb-viewall"
          disabled={!typing}
          onClick={() => press('\u0001')}
        >
          View all <kbd>Ctrl+A</kbd>
        </button>
        <button
          type="button"
          aria-pressed={ctrl}
          aria-label="Control, applies to the next letter"
          disabled={!typing}
          onClick={() => {
            holdCtrl(!ctrlRef.current);
            terminalRef.current?.focus();
          }}
        >
          Ctrl
        </button>
        {KEYS.map((k) => (
          <button
            key={k.label}
            type="button"
            aria-label={k.name}
            disabled={!typing}
            onClick={() => press(k.data)}
          >
            {k.label}
          </button>
        ))}
        <button
          type="button"
          className="wb-softkeys"
          aria-label="Show keyboard"
          disabled={!typing}
          onClick={() => terminalRef.current?.focus()}
        >
          <Keyboard size={16} aria-hidden="true" />
        </button>
      </div>
    </>
  );
}
