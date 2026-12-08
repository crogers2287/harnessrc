import { useLayoutEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { api, websocketUrl } from '@harnessrc/client-sdk';
import type { SessionView } from '@harnessrc/protocol';
import { terminalContext, terminalContextKey } from '../../../packages/protocol/src/terminal-context.ts';
import { sessionLabel } from './SessionActions.tsx';
import { X } from 'lucide-react';

const pending = new Map<string, Promise<{ key: string }>>();
function provision(sessionId: string, key: string) {
  const existing = pending.get(key);
  if (existing) return existing;
  const promise = api<{ key: string }>(`/api/sessions/${encodeURIComponent(sessionId)}/workbench-terminal`, {
    method: 'POST', body: JSON.stringify({ key }),
  });
  pending.set(key, promise);
  void promise.then(() => pending.delete(key), () => pending.delete(key));
  return promise;
}
export function WorkbenchTerminal({ session, hide }: { session: SessionView; hide: () => void }) {
  const [height, setHeight] = useState(260);
  const context = terminalContext(session);
  const key = context && terminalContextKey(context);
  const section = useRef<HTMLElement>(null);
  // Reserve the overlay's height in the main pane so the composer and conversation stay reachable above it.
  useLayoutEffect(() => {
    const node = section.current, pane = node?.parentElement;
    if (!node || !pane) return;
    const sync = () => pane.style.setProperty('--workbench-terminal-height', `${Math.round(node.getBoundingClientRect().height)}px`);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => { observer.disconnect(); pane.style.removeProperty('--workbench-terminal-height'); };
  }, []);
  return <section ref={section} className="workbench-terminal wb-terminal" aria-label="Project terminal" style={{height:`min(${height}px,80%)`}}>
    <div className="workbench-terminal-resize" role="separator" tabIndex={0} aria-label="Resize terminal" aria-orientation="horizontal" aria-valuemin={160} aria-valuemax={800} aria-valuenow={height}
      onKeyDown={e=>{if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();setHeight(h=>Math.max(160,Math.min(800,h+(e.key==='ArrowUp'?20:-20))));}}}
      onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)} onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId)){const bottom=e.currentTarget.parentElement?.getBoundingClientRect().bottom??window.innerHeight;setHeight(Math.max(160,Math.min(800,bottom-e.clientY)));}}} onPointerUp={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);}}/>
    <header className="wb-termhead"><strong>Terminal · {sessionLabel(session)}</strong><code title={session.cwd}>{session.hostId} · {session.cwd || 'CWD unavailable'}</code><span className="wb-spacer"/>
      <button type="button" className="wb-icon" aria-label="Hide terminal" onClick={hide}><X size={15}/></button></header>
    {key ? <TerminalConnection key={key} sessionId={session.id} contextKey={key}/> : <p>Native working directory unavailable. No shell was opened.</p>}
  </section>;
}
function TerminalConnection({ sessionId, contextKey }: { sessionId: string; contextKey: string }) {
  const el = useRef<HTMLDivElement>(null);
  const [state, setState] = useState('Connecting…');
  const [attempt, setAttempt] = useState(0);
  useLayoutEffect(() => {
    if (!el.current) return;
    let stopped = false;
    let ready = false;
    let ws: WebSocket | undefined;
    const terminal = new Terminal({ fontFamily: 'Consolas, Menlo, monospace', fontSize: 13, cursorBlink: false, convertEol: false, disableStdin: true, theme: { background: '#16181c', foreground: '#d7dce3' }, scrollback: 5000 });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(el.current);
    // Do not allow generated escape sequences to modify the browser clipboard.
    terminal.parser.registerOscHandler(52, () => true);
    const size = () => {
      if (stopped) return;
      try {
        fit.fit();
        if (ready && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'terminal.resize', cols: Math.min(300, Math.max(2, terminal.cols)), rows: Math.min(120, Math.max(2, terminal.rows)) }));
      } catch { /* hidden or zero-size container */ }
    };
    size();
    const observer = new ResizeObserver(size);
    observer.observe(el.current);
    const input = terminal.onData((data) => {
      if (stopped || !ready || ws?.readyState !== WebSocket.OPEN) return;
      const bytes = new TextEncoder().encode(data);
      // Bound paste batches so the server can enforce backpressure.
      for (let offset = 0; offset < bytes.length; offset += 8192) {
        if (ws.bufferedAmount > 256 * 1024) { ws.close(); return; }
        ws.send(JSON.stringify({ type: 'terminal.input', bytes: btoa(String.fromCharCode(...bytes.slice(offset, offset + 8192))) }));
      }
    });
    const disconnected = (message: string) => {
      if (stopped) return;
      ready = false;
      terminal.options.disableStdin = true;
      setState(message);
    };
    void (async () => {
      try {
        const response = await provision(sessionId, contextKey);
        if (stopped) return;
        if (response.key !== contextKey) throw new Error('Terminal context mismatch');
        const query = new URLSearchParams({ key: contextKey, cols: String(Math.min(300, Math.max(2, terminal.cols))), rows: String(Math.min(120, Math.max(2, terminal.rows))) });
        ws = new WebSocket(websocketUrl(`/api/sessions/${encodeURIComponent(sessionId)}/workbench-terminal/stream?${query}`));
        ws.onmessage = event => {
          if (stopped) return;
          try {
            const frame = JSON.parse(event.data);
            if (frame.type === 'ready') {
              ready = true;
              terminal.options.disableStdin = false;
              setState('Connected');
              size();
            } else if (frame.type === 'terminal.frame' && typeof frame.bytes === 'string') {
              if (frame.full) terminal.reset();
              terminal.write(Uint8Array.from(atob(frame.bytes), c => c.charCodeAt(0)));
            }
          } catch { ws?.close(); disconnected('Invalid terminal frame'); }
        };
        ws.onclose = event => disconnected(event.reason || 'Disconnected — reconnect without replaying input');
        ws.onerror = () => disconnected('Terminal connection failed');
      } catch (error) { disconnected(error instanceof Error ? error.message : 'Could not connect terminal'); }
    })();
    return () => {
      stopped = true; ready = false;
      observer.disconnect(); input.dispose();
      if (ws) { ws.onmessage = ws.onclose = ws.onerror = null; ws.close(); }
      terminal.dispose();
    };
  }, [sessionId, contextKey, attempt]);
  return <><div className="workbench-terminal-status" role="status">{state}{state !== 'Connected' && <button type="button" onClick={() => { setState('Connecting…'); setAttempt(n => n + 1); }}>Reconnect</button>}</div><div className="workbench-terminal-screen" ref={el}/></>;
}
