import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { SessionView } from '@harnessrc/protocol';
import { sessionLabel } from './SessionActions.tsx';

const storageKey = 'relay-workbench-tabs-v1';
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

export function WorkspaceTabs({ ids, sessions, activeId, select, close }: {
  ids: string[];
  sessions: SessionView[];
  activeId?: string;
  select: (id: string) => void;
  close: (id: string) => void;
}) {
  const open = [...new Set([...ids, ...(activeId ? [activeId] : [])])]
    .map((id) => sessions.find((s) => s.id === id))
    .filter((s): s is SessionView => !!s);
  return (
    <nav className="workbench-tabs" aria-label="Open conversations">
      {open.map((s) => (
        <div className="workbench-tab" key={s.id} data-selected={s.id === activeId}>
          <button type="button" className="workbench-tab-label" title={s.hostId + ' · ' + s.cwd}
            aria-current={s.id === activeId ? 'page' : undefined}
            onClick={() => select(s.id)}>
            <span className={'agent-dot ' + s.status} aria-hidden="true" />
            <span>{sessionLabel(s)}</span>
          </button>
          <button type="button" className="workbench-tab-close" aria-label={'Close tab ' + sessionLabel(s)}
            onClick={() => close(s.id)}><X size={14} /></button>
        </div>
      ))}
    </nav>
  );
}
