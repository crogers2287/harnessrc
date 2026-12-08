import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Plus, X } from 'lucide-react';
import { dotTone, projectName } from './WorkbenchShell.tsx';
import type { SessionView } from '@harnessrc/protocol';
import { sessionLabel } from './SessionActions.tsx';
import { updateLayout } from './workbench-layout.ts';
import './panels-tabs.css';

const storageKey = 'relay-workbench-tabs-v1';
const desktopQuery = '(min-width: 850px)';
const isDesktop = () => window.matchMedia(desktopQuery).matches;

export function useWorkspaceTabs(activeId?: string) {
  const [ids, setIds] = useState<string[]>(() => {
    try {
      const value: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]');
      return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').slice(0, 60) : [];
    } catch { return []; }
  });
  useEffect(() => {
    if (activeId) setIds((old) => old.includes(activeId) ? old : [...old, activeId].slice(-60));
  }, [activeId]);
  useEffect(() => {
    try { sessionStorage.setItem(storageKey, JSON.stringify(ids)); } catch { /* storage unavailable */ }
  }, [ids]);
  return { ids, setIds };
}

export function WorkspaceTabs({ ids, sessions, activeId, select, close, add, reorder }: {
  ids: string[];
  sessions: SessionView[];
  activeId?: string;
  select: (id: string) => void;
  close: (id: string) => void;
  add?: () => void;
  reorder?: (ids: string[]) => void;
}) {
  const open = [...new Set([...ids, ...(activeId ? [activeId] : [])])]
    .map((id) => sessions.find((s) => s.id === id))
    .filter((s): s is SessionView => !!s);
  const navRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef(new Map<string, HTMLDivElement>());
  const labelRefs = useRef(new Map<string, HTMLButtonElement>());
  const justDraggedRef = useRef(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropX, setDropX] = useState<number | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);

  useEffect(() => {
    if (!focusId) return;
    labelRefs.current.get(focusId)?.focus();
    setFocusId(null);
  }, [focusId]);

  const commit = (next: string[]) => {
    reorder?.(next);
    updateLayout({ tabOrder: next });
  };

  const insertionIndex = (clientX: number, others: string[]) => {
    for (let i = 0; i < others.length; i++) {
      const el = tabRefs.current.get(others[i]);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2) return i;
    }
    return others.length;
  };

  const startPress = (e: ReactPointerEvent<HTMLButtonElement>, id: string) => {
    justDraggedRef.current = false;
    if (e.button !== 0 || !isDesktop()) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const others = open.filter((s) => s.id !== id).map((s) => s.id);
    let dragging = false;
    let insert = others.length;
    const move = (ev: PointerEvent) => {
      if (!dragging) {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (dx * dx + dy * dy < 64) return;
        dragging = true;
        setDragId(id);
      }
      insert = insertionIndex(ev.clientX, others);
      const nav = navRef.current;
      if (!nav) return;
      const target = insert < others.length ? tabRefs.current.get(others[insert]) : undefined;
      const anchor = target ?? (others.length ? tabRefs.current.get(others[others.length - 1]) : undefined);
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const navRect = nav.getBoundingClientRect();
      setDropX((target ? rect.left : rect.right) - navRect.left + nav.scrollLeft);
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setDragId(null);
      setDropX(null);
      if (!dragging) return;
      justDraggedRef.current = true;
      if (ev.type === 'pointercancel') return;
      insert = insertionIndex(ev.clientX, others);
      const next = [...others.slice(0, insert), id, ...others.slice(insert)];
      if (next.join('\u0000') !== open.map((s) => s.id).join('\u0000')) commit(next);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const moveByKeyboard = (e: ReactKeyboardEvent<HTMLButtonElement>, id: string) => {
    if (!e.altKey || !e.shiftKey) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (!isDesktop()) return;
    e.preventDefault();
    const order = open.map((s) => s.id);
    const from = order.indexOf(id);
    const to = from + (e.key === 'ArrowLeft' ? -1 : 1);
    if (from < 0 || to < 0 || to >= order.length) return;
    const next = [...order];
    next.splice(from, 1);
    next.splice(to, 0, id);
    setFocusId(id);
    commit(next);
  };

  return (
    <nav className="wb-tabs" aria-label="Open conversations" ref={navRef}>
      {open.map((s) => (
        <div
          className={'wb-tab' + (s.id === activeId ? ' active' : '')}
          key={s.id}
          data-selected={s.id === activeId}
          data-dragging={s.id === dragId}
          ref={(el) => { if (el) tabRefs.current.set(s.id, el); else tabRefs.current.delete(s.id); }}
        >
          <button type="button" className="wb-tab-label" title={s.hostId + ' · ' + s.cwd}
            aria-current={s.id === activeId ? 'page' : undefined}
            ref={(el) => { if (el) labelRefs.current.set(s.id, el); else labelRefs.current.delete(s.id); }}
            onPointerDown={(e) => startPress(e, s.id)}
            onKeyDown={(e) => moveByKeyboard(e, s.id)}
            onClick={() => { if (justDraggedRef.current) return; select(s.id); }}>
            <span className={'wb-dot ' + dotTone(s)} aria-hidden="true" />
            <span>{projectName(s)} / {sessionLabel(s)}</span>
          </button>
          <button type="button" className="wb-tab-close" aria-label={'Close tab ' + sessionLabel(s)}
            onClick={() => close(s.id)}><X size={13} /></button>
        </div>
      ))}
      {dropX !== null && <span className="wb-tab-drop" aria-hidden="true" style={{ left: dropX }} />}
      {add && <button type="button" className="wb-tab-add" aria-label="Open another conversation" title="Open another conversation" onClick={add}><Plus size={14} /></button>}
    </nav>
  );
}