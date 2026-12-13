import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@harnessrc/client-sdk';
import type { Event } from '@harnessrc/protocol';
import type { Subagent } from '../../../packages/adapters/src/subagents.ts';
import { conversationItems } from './conversation-items.ts';
import { agentStatus, type AgentCatalog } from './ConversationNavigation.tsx';

type Mode = 'board' | 'watch' | 'messages';
const WATCH_LIMIT = 6;
const live = (a: Subagent) => a.status === 'working' || a.status === 'blocked';

export function ago(iso: string, now = Date.now()) {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (!Number.isFinite(s)) return '';
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

/** Group agents by team or workflow run (and workflow phase), keeping plain sub-agents last. */
export function agentGroups(agents: Subagent[]) {
  const groups = new Map<
    string,
    { title: string; kind: string; phases: Map<string, Subagent[]> }
  >();
  for (const a of agents) {
    const key = a.group ? `${a.kind}:${a.group}` : 'subagent';
    const title =
      a.kind === 'teammate'
        ? `Team ${a.groupLabel ?? a.group}`
        : a.kind === 'workflow'
          ? `Workflow ${a.groupLabel ?? a.group}`
          : 'Sub-agents';
    const group = groups.get(key) ?? {
      title,
      kind: a.group ? a.kind! : 'subagent',
      phases: new Map(),
    };
    const phase = a.kind === 'workflow' ? (a.phase ?? '') : '';
    group.phases.set(phase, [...(group.phases.get(phase) ?? []), a]);
    groups.set(key, group);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => Number(a === 'subagent') - Number(b === 'subagent'))
    .map(([key, g]) => ({ key, ...g }));
}

export function TeamBoard({
  sessionId,
  catalog,
  select,
  renderEvent,
}: {
  sessionId: string;
  catalog: AgentCatalog;
  select: (id: string) => void;
  renderEvent: (event: Event) => React.ReactNode;
}) {
  const [mode, setMode] = useState<Mode>('board');
  const [picked, setPicked] = useState<string[] | undefined>();
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 15000);
    return () => clearInterval(timer);
  }, []);
  const agents = catalog.subagents;
  const messages = catalog.messages ?? [];
  const working = agents.filter(live).length;
  const finished = agents.filter((a) => ['ended', 'done', 'idle'].includes(a.status)).length;
  const watched = (picked ?? (agents.some(live) ? agents.filter(live) : agents).map((a) => a.id))
    .filter((id) => agents.some((a) => a.id === id))
    .slice(0, WATCH_LIMIT);
  const toggle = (id: string) =>
    setPicked((old) => {
      const base = old ?? watched;
      return base.includes(id) ? base.filter((x) => x !== id) : [...base, id].slice(-WATCH_LIMIT);
    });
  const byName = new Map(agents.map((a) => [a.name, a]));
  return (
    <section className="subagent-view agent-catalog team-board">
      <header className="tb-head">
        <div>
          <h2>Agents</h2>
          <p className="muted" role="status">
            {agents.length} agent{agents.length === 1 ? '' : 's'}
            {working ? ` · ${working} working` : ''}
            {finished ? ` · ${finished} finished or idle` : ''}
          </p>
        </div>
        <div className="tb-modes" role="tablist" aria-label="Agent view">
          {(
            [
              ['board', 'Board'],
              ['watch', `Watch ${watched.length}`],
              ['messages', `Messages ${messages.length}`],
            ] as [Mode, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={mode === id}
              className={mode === id ? 'active' : ''}
              onClick={() => setMode(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </header>
      {mode === 'board' &&
        agentGroups(agents).map((group) => (
          <section className="tb-group" key={group.key} aria-label={group.title}>
            <h3>
              {group.title}
              <span>
                {[...group.phases.values()].flat().length}{' '}
                {group.kind === 'teammate' ? 'teammates' : 'agents'}
              </span>
            </h3>
            {[...group.phases.entries()].map(([phase, list]) => (
              <div key={phase}>
                {phase && <h4 className="tb-phase">{phase}</h4>}
                <div className="tb-cards">
                  {list.map((a) => (
                    <AgentCard
                      key={a.id}
                      agent={a}
                      watched={watched.includes(a.id)}
                      open={() => select(a.id)}
                      toggle={() => toggle(a.id)}
                    />
                  ))}
                </div>
              </div>
            ))}
          </section>
        ))}
      {mode === 'watch' &&
        (watched.length ? (
          <div className="tb-wall">
            {watched.map((id) => {
              const a = agents.find((x) => x.id === id)!;
              return (
                <LiveTail
                  key={id}
                  sessionId={sessionId}
                  agent={a}
                  open={() => select(id)}
                  unwatch={() => toggle(id)}
                  renderEvent={renderEvent}
                />
              );
            })}
          </div>
        ) : (
          <p className="muted">Pick agents to watch with the eye button on the Board.</p>
        ))}
      {mode === 'messages' &&
        (messages.length ? (
          <ol className="tb-messages">
            {messages
              .slice()
              .reverse()
              .map((m, i) => (
                <li key={`${m.at}:${i}`}>
                  <span className="tb-route">
                    <Name name={m.from} agent={byName.get(m.from)} select={select} />
                    <span aria-label="to"> → </span>
                    <Name name={m.to} agent={byName.get(m.to)} select={select} />
                  </span>
                  <span className="tb-msg">{m.summary}</span>
                  <time dateTime={m.at}>{ago(m.at)}</time>
                </li>
              ))}
          </ol>
        ) : (
          <p className="muted">
            No messages between agents yet. Agent teams message each other here.
          </p>
        ))}
    </section>
  );
}

function Name({
  name,
  agent,
  select,
}: {
  name: string;
  agent?: Subagent;
  select: (id: string) => void;
}) {
  if (!agent) return <strong>{name}</strong>;
  return (
    <button className="tb-name" data-color={agent.color} onClick={() => select(agent.id)}>
      {name}
    </button>
  );
}

function AgentCard({
  agent: a,
  watched,
  open,
  toggle,
}: {
  agent: Subagent;
  watched: boolean;
  open: () => void;
  toggle: () => void;
}) {
  return (
    <div className="tb-card" data-status={a.status} data-color={a.color}>
      <button className="tb-open" onClick={open}>
        <span className="tb-title">
          <span className="tb-dot" aria-hidden="true" />
          <strong>{a.name}</strong>
          <span className="tb-pill">{agentStatus(a.status)}</span>
        </span>
        {a.description && a.description !== a.name && (
          <span className="tb-desc">{a.description}</span>
        )}
        <code className="tb-action">{a.lastAction || 'No tool calls yet'}</code>
        <span className="tb-meta">
          {a.model || 'Model not reported'} · <time dateTime={a.updatedAt}>{ago(a.updatedAt)}</time>
        </span>
      </button>
      <button
        className="tb-watch"
        aria-pressed={watched}
        aria-label={watched ? `Stop watching ${a.name}` : `Watch ${a.name}`}
        title={watched ? 'Watching — click to stop' : 'Watch live'}
        onClick={toggle}
      >
        {watched ? <Eye size={17} aria-hidden="true" /> : <EyeOff size={17} aria-hidden="true" />}
      </button>
    </div>
  );
}

const quiet = new Set(['assistant.delta']);
function LiveTail({
  sessionId,
  agent,
  open,
  unwatch,
  renderEvent,
}: {
  sessionId: string;
  agent: Subagent;
  open: () => void;
  unwatch: () => void;
  renderEvent: (event: Event) => React.ReactNode;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const tail = useQuery({
    queryKey: ['subagent-tail', agent.id],
    queryFn: () =>
      api<{ events: Event[] }>(`/api/sessions/${sessionId}/subagents/${agent.id}/events?limit=40`),
    refetchInterval: live(agent) ? 2000 : 8000,
  });
  const items = conversationItems(
    (tail.data?.events ?? []).filter((e) => !quiet.has(e.kind)),
    'grouped',
  ).slice(-25);
  useLayoutEffect(() => {
    if (following.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [items.length, items.at(-1)?.id]);
  return (
    <article className="tb-tail" data-status={agent.status} data-color={agent.color}>
      <header>
        <span className="tb-dot" aria-hidden="true" />
        <strong>{agent.name}</strong>
        <span className="tb-pill">{agentStatus(agent.status)}</span>
        <button onClick={open}>Open</button>
        <button aria-label={`Stop watching ${agent.name}`} onClick={unwatch}>
          ✕
        </button>
      </header>
      <code className="tb-action">{agent.lastAction || 'No tool calls yet'}</code>
      <div
        className="tb-tail-body"
        ref={scroll}
        onScroll={() => {
          const el = scroll.current;
          if (el) following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {tail.isPending && <p role="status">Loading…</p>}
        {tail.error && <p role="alert">{tail.error.message}</p>}
        {!tail.isPending && !items.length && <p className="muted">Nothing recorded yet.</p>}
        {items.map((e) => (
          <div key={e.id}>{renderEvent(e)}</div>
        ))}
      </div>
    </article>
  );
}
