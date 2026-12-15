import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { api, websocketUrl } from '@harnessrc/client-sdk';
import type { SessionView } from '@harnessrc/protocol';
import { terminalContext, terminalContextKey } from '../../../packages/protocol/src/terminal-context.ts';
import { sessionLabel } from './SessionActions.tsx';
import { Maximize2, Minimize2, Minus, PanelBottom, PanelRight, X } from 'lucide-react';
import { loadLayout, updateLayout, type TerminalPlacement, type TerminalState } from './workbench-layout.ts';
import './panels-terminal.css';

const DESKTOP_QUERY = '(min-width: 850px)';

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
  const initial = loadLayout().terminal;
  const [height, setHeight] = useState(initial.height);
  const [width, setWidth] = useState(initial.width);
  const [placement, setPlacement] = useState<TerminalPlacement>(initial.placement);
  const [state, setState] = useState<TerminalState>(initial.state);
  const [desktop, setDesktop] = useState(() => matchMedia(DESKTOP_QUERY).matches);
  // Non-null while the title is being dragged; zone is the drop zone under the pointer.
  const [drag, setDrag] = useState<{ zone: TerminalPlacement | null } | null>(null);
  // 'shell' is the dedicated human shell; 'agent' mirrors the session's own Herdr pane (read-only).
  const [view, setView] = useState<'shell' | 'agent'>('shell');
  const dragStart = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const context = terminalContext(session);
  const key = context && terminalContextKey(context);
  const section = useRef<HTMLElement>(null);

  useEffect(() => {
    const query = matchMedia(DESKTOP_QUERY);
    const onChange = () => setDesktop(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  // Phones never get the right placement or drag-to-rearrange.
  const right = desktop && placement === 'right';
  const placed: TerminalPlacement = right ? 'right' : 'bottom';

  const commit = (patch: { height?: number; width?: number; placement?: TerminalPlacement; state?: TerminalState }) => {
    updateLayout({ terminal: { ...loadLayout().terminal, ...patch } });
    if (patch.height !== undefined) setHeight(patch.height);
    if (patch.width !== undefined) setWidth(patch.width);
    if (patch.placement !== undefined) setPlacement(patch.placement);
    if (patch.state !== undefined) setState(patch.state);
  };

  // Reserve the overlay's height in the main pane so the composer and conversation stay reachable above it.
  // In the right column nothing may reserve bottom space, so publish 0 there.
  useLayoutEffect(() => {
    const node = section.current, pane = node?.parentElement;
    if (!node || !pane) return;
    const sync = () => pane.style.setProperty('--workbench-terminal-height', right ? '0px' : `${Math.round(node.getBoundingClientRect().height)}px`);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => { observer.disconnect(); pane.style.removeProperty('--workbench-terminal-height'); pane.style.removeProperty('--wb-term-width'); };
  }, [right]);
  useLayoutEffect(() => {
    const pane = section.current?.parentElement;
    if (!pane) return;
    if (right) pane.style.setProperty('--wb-term-width', `${width}px`);
    else pane.style.removeProperty('--wb-term-width');
  }, [right, width]);

  const zoneAt = (x: number, y: number): TerminalPlacement | null => {
    const rect = section.current?.parentElement?.getBoundingClientRect();
    if (!rect || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;
    if (x >= rect.left + rect.width * 0.7) return 'right'; // Right wins when both zones match.
    if (y >= rect.top + rect.height * 0.7) return 'bottom';
    return null;
  };
  const cancelDrag = () => { dragStart.current = null; setDrag(null); };
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      dragStart.current = null;
      setDrag(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dragging]);

  const startDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (!desktop) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStart.current = { x: event.clientX, y: event.clientY, moved: false };
  };
  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const start = dragStart.current;
    if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    if (!start.moved) {
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 12) return;
      start.moved = true;
    }
    setDrag({ zone: zoneAt(event.clientX, event.clientY) });
  };
  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const start = dragStart.current;
    dragStart.current = null;
    if (!start?.moved) return;
    const zone = zoneAt(event.clientX, event.clientY);
    setDrag(null);
    if (zone && zone !== placement) commit({ placement: zone });
  };

  const resizeKey = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (right) {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      commit({ width: Math.min(900, Math.max(280, width + (event.key === 'ArrowLeft' ? 20 : -20))) });
    } else {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      commit({ height: Math.min(800, Math.max(160, height + (event.key === 'ArrowUp' ? 20 : -20))) });
    }
  };
  const resizePointer = (event: ReactPointerEvent<HTMLElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    if (right) {
      const edge = section.current?.getBoundingClientRect().right ?? window.innerWidth;
      commit({ width: Math.min(900, Math.max(280, edge - event.clientX)) });
    } else {
      const bottom = event.currentTarget.parentElement?.getBoundingClientRect().bottom ?? window.innerHeight;
      commit({ height: Math.min(800, Math.max(160, bottom - event.clientY)) });
    }
  };

  const pane = drag && section.current ? section.current.parentElement : null;
  return <>
    <section ref={section} className="workbench-terminal wb-terminal" aria-label="Project terminal"
      data-placement={placed} data-state={state}
      style={placed === 'bottom' && state === 'normal' ? { height: `min(${height}px,80%)` } : undefined}>
      <div className="workbench-terminal-resize" role="separator" tabIndex={0} aria-label="Resize terminal"
        aria-orientation={right ? 'vertical' : 'horizontal'}
        aria-valuemin={right ? 280 : 160} aria-valuemax={right ? 900 : 800} aria-valuenow={right ? width : height}
        onKeyDown={resizeKey}
        onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)} onPointerMove={resizePointer}
        onPointerUp={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }} />
      <header className="wb-termhead">
        <strong onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={cancelDrag}>Terminal · {sessionLabel(session)}</strong>
        <code title={session.cwd}>{session.hostId} · {session.cwd || 'CWD unavailable'}</code><span className="wb-spacer" />
        {session.paneId && <div className="wb-termview" role="group" aria-label="Terminal view">
          <button type="button" aria-pressed={view === 'shell'} onClick={() => setView('shell')}>Shell</button>
          <button type="button" aria-pressed={view === 'agent'} onClick={() => setView('agent')}>Agent pane</button>
        </div>}
        <button type="button" className="wb-icon" aria-label={state === 'minimized' ? 'Restore terminal' : 'Minimize terminal'}
          onClick={() => commit({ state: state === 'minimized' ? 'normal' : 'minimized' })}><Minus size={15} /></button>
        <button type="button" className="wb-icon" aria-label={state === 'maximized' ? 'Restore terminal size' : 'Maximize terminal'}
          onClick={() => commit({ state: state === 'maximized' ? 'normal' : 'maximized' })}>{state === 'maximized' ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
        {desktop && <button type="button" className="wb-icon" aria-label={placement === 'right' ? 'Move terminal to the bottom' : 'Move terminal to the right'}
          onClick={() => commit({ placement: placement === 'right' ? 'bottom' : 'right' })}>{placement === 'right' ? <PanelBottom size={15} /> : <PanelRight size={15} />}</button>}
        <button type="button" className="wb-icon" aria-label="Hide terminal" onClick={hide}><X size={15} /></button>
      </header>
      {!key ? <p>Native working directory unavailable. No shell was opened.</p>
        : view === 'agent' && session.paneId ? <AgentPaneConnection key={`agent:${key}`} sessionId={session.id} contextKey={key} />
        : <TerminalConnection key={key} sessionId={session.id} contextKey={key} />}
    </section>
    {pane && createPortal(<>
      <div className="wb-dropzone" data-zone="right" data-active={drag?.zone === 'right' ? 'true' : 'false'} />
      <div className="wb-dropzone" data-zone="bottom" data-active={drag?.zone === 'bottom' ? 'true' : 'false'} />
    </>, pane)}
  </>;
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

const AGENT_KEYS: { key: string; label: string; name: string }[] = [
  { key: 'up', label: '↑', name: 'Up arrow' }, { key: 'down', label: '↓', name: 'Down arrow' },
  { key: 'left', label: '←', name: 'Left arrow' }, { key: 'right', label: '→', name: 'Right arrow' },
  { key: 'tab', label: 'Tab', name: 'Tab' }, { key: 'esc', label: 'Esc', name: 'Escape' }, { key: 'enter', label: 'Enter', name: 'Enter' },
];
/** Live mirror of the agent's own Herdr pane. Observe-only: it never resizes the pane; keys go through an audited POST. */
function AgentPaneConnection({ sessionId, contextKey }: { sessionId: string; contextKey: string }) {
  const el = useRef<HTMLDivElement>(null);
  const [state, setState] = useState('Connecting…');
  const [attempt, setAttempt] = useState(0);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState('');
  useLayoutEffect(() => {
    if (!el.current) return;
    let stopped = false;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    const terminal = new Terminal({ fontFamily: 'Consolas, Menlo, monospace', fontSize: 13, cursorBlink: false, convertEol: false, disableStdin: true, theme: { background: '#16181c', foreground: '#d7dce3' }, scrollback: 2000 });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(el.current);
    terminal.parser.registerOscHandler(52, () => true);
    try { fit.fit(); } catch { /* hidden */ }
    let opened = { cols: terminal.cols, rows: terminal.rows };
    // The observer renders at a fixed size; reconnect when the panel settles at a new one.
    const observer = new ResizeObserver(() => {
      try { fit.fit(); } catch { return; }
      if (terminal.cols === opened.cols && terminal.rows === opened.rows) return;
      clearTimeout(reconnect);
      reconnect = setTimeout(() => { if (!stopped) setAttempt(n => n + 1); }, 500);
    });
    observer.observe(el.current);
    const query = new URLSearchParams({ key: contextKey, cols: String(Math.min(300, Math.max(2, terminal.cols))), rows: String(Math.min(120, Math.max(2, terminal.rows))) });
    opened = { cols: terminal.cols, rows: terminal.rows };
    const ws = new WebSocket(websocketUrl(`/api/sessions/${encodeURIComponent(sessionId)}/agent-pane/stream?${query}`));
    ws.onmessage = event => {
      if (stopped) return;
      try {
        const frame = JSON.parse(event.data);
        if (frame.type === 'ready') setState('Live · read-only');
        else if (frame.type === 'terminal.frame' && typeof frame.bytes === 'string') {
          if (frame.full) terminal.reset();
          terminal.write(Uint8Array.from(atob(frame.bytes), c => c.charCodeAt(0)));
        }
      } catch { ws.close(); if (!stopped) setState('Invalid terminal frame'); }
    };
    ws.onclose = event => { if (!stopped) setState(event.reason || 'Disconnected'); };
    ws.onerror = () => { if (!stopped) setState('Agent pane connection failed'); };
    return () => {
      stopped = true;
      clearTimeout(reconnect);
      observer.disconnect();
      ws.onmessage = ws.onclose = ws.onerror = null; ws.close();
      terminal.dispose();
    };
  }, [sessionId, contextKey, attempt]);
  const press = async (key: string) => {
    if (sending) return;
    setSending(true); setResult('');
    try {
      await api(`/api/sessions/${encodeURIComponent(sessionId)}/agent-pane/keys`, { method: 'POST', body: JSON.stringify({ key: contextKey, keys: [key] }) });
    } catch (error) { setResult(error instanceof Error ? error.message : 'Could not send the key'); }
    finally { setSending(false); }
  };
  const live = state.startsWith('Live');
  return <>
    <div className="workbench-terminal-status" role="status">{state}{!live && state !== 'Connecting…' && <button type="button" onClick={() => { setState('Connecting…'); setAttempt(n => n + 1); }}>Reconnect</button>}{result && <span> · {result}</span>}</div>
    <div className="workbench-terminal-screen" ref={el} aria-label="Agent pane (read-only)" />
    <div className="wb-agentkeys" role="group" aria-label="Send keys to the agent">
      {AGENT_KEYS.map(k => <button key={k.key} type="button" aria-label={k.name} disabled={sending || !live} onClick={() => void press(k.key)}>{k.label}</button>)}
    </div>
  </>;
}
