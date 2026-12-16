import { WorkspacePalette } from './WorkspacePalette.tsx';
import { WorkbenchInspector, type WorkbenchTab } from './WorkbenchInspector.tsx';
import { WorkspaceCleanup, cleanupCandidates } from './WorkspaceCleanup.tsx';
import { WorkbenchShell, WorkbenchStatus, dotTone, projectName, type RailTarget } from './WorkbenchShell.tsx';
import { WorkbenchTerminal } from './WorkbenchTerminal.tsx';
import { useWorkspaceTabs } from './WorkspaceTabs.tsx';
import { conversationItems } from './conversation-items.ts';
import { ProviderSwap } from './ProviderSwap.tsx';
import { ReadingPreferences, usePreferences, feedback } from './preferences.tsx';
import { Subagents } from './Subagents.tsx';
import { TerminalPrompt } from './TerminalPrompt.tsx';
import { ConversationNavigation } from './ConversationNavigation.tsx';
import { RichActionContext } from './rich-context.ts';
import { Fragment, lazy, Suspense } from 'react';
const LazyRichResponse = lazy(() => import('./RichResponse.tsx'));
function RichResponse(props: import('./RichResponse.tsx').RichProps) {
  return (
    <Suspense fallback={<p role="status">Loading interactive response…</p>}>
      <LazyRichResponse {...props} />
    </Suspense>
  );
}
import { activeToolCalls, toolCommand, responseParts } from '@harnessrc/protocol';
import { SessionPermissions } from './SessionPermissions.tsx';
import { watchMobileBack } from './navigation.ts';
import { NativeMediaGallery, MediaPreviewProvider, ToolMediaStrip } from './NativeMedia.tsx';
import { GalleryProvider } from './ImageGallery.tsx';
import { notifyEvent } from './notifications.ts';
import { DshQuestions } from './DshQuestions.tsx';
import { SessionActions, SessionRow, sessionLabel } from './SessionActions.tsx';
import { Popover, pointerMenu } from './Popover.tsx';
import { useVoiceInput } from './voice.tsx';
import { SessionFilters } from './SessionFilters.tsx';
import {
  agentLabel,
  defaultFilters,
  filterSessions,
  groupByCwd,
  isSaved,
  sessionRecency,
  successorSession,
  type SessionFilters as FilterState,
} from './session-filters.ts';
import { InstallApp } from './InstallApp.tsx';
import { SessionModel } from './SessionModel.tsx';
import { ComposerInput } from './ComposerInput.tsx';
import { presentUserMessage, toolLabel } from '@harnessrc/protocol';
import { OutgoingMessages, useOutgoing } from './outgoing.tsx';
import { NewSession } from './NewSession.tsx';
import { SessionDrawer } from './SessionDrawer.tsx';
import { HelperDrawer } from './HelperDrawer.tsx';
import { useComposerStatus } from './ComposerStatus.tsx';
import { useEffect, useRef, useState, useMemo, type FormEvent, type ReactNode } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { GoalPanel } from './GoalPanel.tsx';
import { MessageMarkdown } from './MessageMarkdown.tsx';
import {
  Archive,
  Bell,
  ChevronDown,
  ChevronsLeft,
  Folder,
  History as HistoryIcon,
  Plus,
  Keyboard,
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  CircleHelp,
  Info,
  Users,
  ListTodo,
  MessageSquare,
  MoreHorizontal,
  Settings,
  ShieldCheck,
  Wifi,
  WifiOff,
  X,
  Pause,
  Play,
  Copy,
  Download,
  Square,
} from 'lucide-react';
import {
  AttachmentPicker,
  AttachmentTray,
  useAttachments,
  SentAttachment,
} from './attachments.tsx';
import { api, ApiError, Connection } from '@harnessrc/client-sdk';
import type { SessionView, Event, Interaction, Task } from '@harnessrc/protocol';
import { Status, IconButton, Empty } from '@harnessrc/ui';
type AgentPlan = { steps: { text: string; status: string }[]; text: string; updatedAt: string };
type Detail = {
  terminalOutput?: string;
  plan?: AgentPlan | null;
  session: SessionView;
  interactions: Interaction[];
  tasks: Task[];
  commands?: { name: string }[];
};
type Route = {
  session?: string;
  view?: string;
  interaction?: string;
  agent?: string;
  tab?: string;
};
const getRoute = (): Route => Object.fromEntries(new URLSearchParams(location.search));
const scrollPositions = new Map<string, number>();
const drafts = new Map<string, string>();
function restoreDraft(id: string) {
  try {
    return drafts.get(id) ?? sessionStorage.getItem(`relay-draft:${id}`) ?? '';
  } catch {
    return drafts.get(id) ?? '';
  }
}
function when(value: string) {
  const ms = Date.now() - Date.parse(value);
  if (ms < 60000) return 'Just now';
  if (ms < 3600000) return `${Math.floor(ms / 60000)}m ago`;
  if (ms < 86400000) return `${Math.floor(ms / 3600000)}h ago`;
  return new Date(value).toLocaleDateString();
}
function Mark({ text, event, plain = false }: { text: string; event?: Event; plain?: boolean }) {
  if (!plain && event && event.kind !== 'user.message') {
    const parts = responseParts(text);
    if (parts.some((p) => p.kind === 'openui'))
      return (
        <>
          {parts.map((p, index) =>
            p.kind === 'openui' ? (
              <RichResponse
                key={index}
                source={p.text}
                id={`${event.id}:${index}`}
                sessionId={event.sessionId}
                streaming={event.kind === 'assistant.delta'}
              />
            ) : (
              <Mark key={index} text={p.text} event={event} plain />
            ),
          )}
        </>
      );
  }
  return <MessageMarkdown text={text} event={event} />;
}
export function App() {
  const query = useQueryClient();
  const [route, setRoute] = useState(getRoute);
  const workspaceTabs = useWorkspaceTabs(route.session);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [paletteOpen,setPaletteOpen] = useState(false);
  const [sidebarHidden,setSidebarHidden] = useState(() => localStorage.getItem('relay-sidebar-hidden') === '1');
  useEffect(() => {
    localStorage.setItem('relay-sidebar-hidden', sidebarHidden ? '1' : '0');
  }, [sidebarHidden]);
  const [inspectorTab, setInspectorTab] = useState<WorkbenchTab>('preview');
  const [inspectorMode, setInspectorMode] = useState<'dock' | 'overlay'>('dock');
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==='k' && !event.repeat) {
        event.preventDefault(); setPaletteOpen(open=>!open); return;
      }
      // Ctrl/Cmd+B hides or shows the project pane, as in VS Code.
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.code === 'KeyB' && !event.repeat) {
        event.preventDefault();
        setSidebarHidden(hidden => !hidden);
        return;
      }
      if (event.ctrlKey && event.code === 'Backquote' && !event.repeat) {
        event.preventDefault();
        setTerminalOpen(open => !open);
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, []);
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([]);
  const [connection, setConnection] = useState<'connected' | 'reconnecting'>('reconnecting');
  const [filters, setFilters] = useState<FilterState>(() => {
    try {
      return {
        ...defaultFilters,
        ...JSON.parse(sessionStorage.getItem('relay-session-filters') ?? '{}'),
      };
    } catch {
      return defaultFilters;
    }
  });
  useEffect(() => {
    try {
      sessionStorage.setItem('relay-session-filters', JSON.stringify(filters));
    } catch {
      /* Optional storage. */
    }
  }, [filters]);
  const [groupByDir, setGroupByDir] = useState(() => {
    try {
      return localStorage.getItem('relay-group-by-cwd') !== '0';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('relay-group-by-cwd', groupByDir ? '1' : '0');
    } catch {
      /* Optional storage. */
    }
  }, [groupByDir]);
  const [drawerOpen, setDrawerOpen] = useState(() => !!history.state?.relayDrawer);
  const [helperOpen, setHelperOpen] = useState(false);
  const showHelper = () => {
    setInspectorOpen(false);
    setDrawerOpen(false);
    if (!history.state?.relayHelper)
      history.pushState({ ...history.state, relayHelper: true }, '', location.href);
    setHelperOpen(true);
  };
  const closeHelper = () => {
    if (history.state?.relayHelper) history.back();
    else setHelperOpen(false);
  };
  useEffect(() => {
    const popped = () => setHelperOpen(!!history.state?.relayHelper);
    window.addEventListener('popstate', popped);
    return () => window.removeEventListener('popstate', popped);
  }, []);
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    watchMobileBack(mobile && !drawerOpen && !route.view);
    return () => watchMobileBack(false);
  }, [mobile, drawerOpen, route.view]);
  const openDrawer = () => {
    if (matchMedia('(max-width: 767px)').matches && !history.state?.relayDrawer)
      history.pushState({ relayDrawer: true }, '', location.href);
    setDrawerOpen(true);
  };
  const closeDrawer = () => {
    if (history.state?.relayDrawerBase) {
      history.pushState({ relayChat: true }, '', location.href);
      setDrawerOpen(false);
    } else if (history.state?.relayDrawer) history.back();
    else setDrawerOpen(false);
  };
  useEffect(() => {
    const media = matchMedia('(max-width: 767px)');
    const changed = () => setMobile(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  const [read, setRead] = useState<Record<string, string>>({});
  const auth = useQuery({ queryKey: ['me'], queryFn: () => api('/api/auth/me') });
  const inbox = useQuery<{ sessions: SessionView[] }>({
    queryKey: ['sessions'],
    queryFn: () => api('/api/sessions'),
    enabled: !!auth.data,
  });
  const sessions = inbox.data?.sessions ?? [];
  const [lastOpened, setLastOpened] = useState<Record<string, string>>(() => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem('relay-session-opened') ?? '{}');
      return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, string>)
        : {};
    } catch {
      return {};
    }
  });
  useEffect(() => {
    if (!route.session) return;
    const openedAt = new Date().toISOString();
    setLastOpened((previous) => {
      const recent = Object.fromEntries(
        Object.entries({ ...previous, [route.session!]: openedAt })
          .sort((a, b) => Date.parse(b[1]) - Date.parse(a[1]))
          .slice(0, 500),
      );
      try {
        localStorage.setItem('relay-session-opened', JSON.stringify(recent));
      } catch {
        /* Best effort on devices with storage disabled. */
      }
      return recent;
    });
  }, [route.session]);
  const successor = successorSession(sessions, route.session);
  useEffect(() => {
    if (!successor) return;
    // Swap in place so Back does not return to the ended run.
    const params = new URLSearchParams(location.search);
    params.set('session', successor);
    history.replaceState(history.state, '', `/?${params}`);
    setRoute((r) => ({ ...r, session: successor }));
    localStorage.setItem('relay-last-session', successor);
  }, [successor]);
  const navigate = (next: Route) => {
    const params = new URLSearchParams(
      Object.entries(next).filter(([, v]) => v !== undefined) as [string, string][],
    );
    const url = params.size ? `/?${params}` : '/';
    if (mobile && next.session && !next.view) {
      // The drawer is the parent of a mobile conversation, including deep links.
      if (history.state?.relayDrawer)
        history.replaceState({ relayDrawer: true, relayDrawerBase: true }, '', url);
      else history.pushState({ relayDrawer: true, relayDrawerBase: true }, '', url);
      history.pushState({ relayChat: true }, '', url);
    } else if (history.state?.relayDrawer && !history.state?.relayDrawerBase)
      history.replaceState({}, '', url);
    else history.pushState({}, '', url);
    setRoute(next);
    setDrawerOpen(false);
    if (next.session) localStorage.setItem('relay-last-session', next.session);
  };
  useEffect(() => {
    const handler = () => {
      setRoute(getRoute());
      setDrawerOpen(!!history.state?.relayDrawer);
    };
    window.addEventListener('popstate', handler);
    return () => window.removeEventListener('popstate', handler);
  }, []);
  useEffect(() => {
    if (!auth.data) return;
    const channel = new Connection(
      (items) => {
        query.setQueryData(['sessions'], { sessions: items });
        void query.invalidateQueries({ queryKey: ['detail'] });
      },
      (state) => {
        setConnection(state);
        // Replay on reconnect; ordinary stream events are appended in place.
        if (state === 'connected') void query.invalidateQueries({ queryKey: ['events'] });
      },
      (event) => {
        const session = query
          .getQueryData<{ sessions: SessionView[] }>(['sessions'])
          ?.sessions.find((s) => s.id === event.sessionId);
        void notifyEvent(event, session);
        const key = ['events', event.sessionId];
        if (!query.getQueryData(key)) return;
        query.setQueryData<{ events: Event[] }>(key, (old) => ({
          events: [...new Map([...(old?.events ?? []), event].map((e) => [e.id, e])).values()]
            .sort((a, b) => a.sequence - b.sequence)
            .slice(-100),
        }));
      },
    );
    channel.start();
    return () => channel.stop();
  }, [auth.data, query]);
  useEffect(() => {
    if (!route.session) return;
    const current = sessions.find((s) => s.id === route.session);
    if (current) setRead((old) => ({ ...old, [current.id]: current.lastActivity }));
  }, [route.session, sessions]);
  useEffect(() => {
    const old = sessions.find((s) => s.id === route.session);
    if (!old?.nativeSessionId.startsWith('unbound:') || old.status !== 'ended') return;
    const bound = sessions.find(
      (s) =>
        s.hostId === old.hostId &&
        s.terminalId === old.terminalId &&
        s.connected &&
        !s.nativeSessionId.startsWith('unbound:'),
    );
    if (!bound) return;
    const next = { ...route, session: bound.id };
    const url = new URL(window.location.href);
    url.searchParams.set('session', bound.id);
    window.history.replaceState({}, '', url);
    setRoute(next);
  }, [route, sessions]);
  useEffect(() => {
    const open = () => {
      if (!history.state?.relayDrawer) history.pushState({ relayDrawer: true }, '', location.href);
      setDrawerOpen(true);
    };
    window.addEventListener('relay-open-sessions', open);
    return () => window.removeEventListener('relay-open-sessions', open);
  }, []);
  useEffect(() => {
    if (route.session || route.view || !sessions.length) return;
    const live = sessions.filter((s) => !isSaved(s));
    const saved = localStorage.getItem('relay-last-session');
    const session =
      live.find((s) => s.id === saved) ??
      [...live].sort((a, b) => Date.parse(b.lastActivity) - Date.parse(a.lastActivity))[0];
    if (!session) return;
    history.replaceState(history.state, '', `/?session=${session.id}`);
    setRoute({ session: session.id });
  }, [sessions, route]);
  useEffect(() => {
    if (
      !mobile ||
      !auth.data ||
      !route.session ||
      route.view ||
      history.state?.relayChat ||
      history.state?.relayDrawer
    )
      return;
    history.replaceState({ relayDrawer: true, relayDrawerBase: true }, '', location.href);
    history.pushState({ relayChat: true }, '', location.href);
  }, [mobile, auth.data, route]);
  if (auth.isPending)
    return (
      <main className="pairing">
        <p role="status">Connecting to your gateway…</p>
      </main>
    );
  if (!auth.data) return <Pair onPaired={() => void query.invalidateQueries()} />;
  const selected = sessions.find((s) => s.id === route.session);
  const matching = filterSessions(sessions, filters, lastOpened);
  const shown = matching.filter(
    (s) => !s.parentSessionId || !matching.some((parent) => parent.id === s.parentSessionId),
  );
  const admin = !!auth.data.device.admin;
  const view = route.view === 'cleanup' ? undefined : route.view;
  const attention = sessions.reduce((n, s) => n + s.pendingCount, 0);
  const archivedCount = sessions.filter(isSaved).length;
  const staleCount = cleanupCandidates(sessions, workspaceTabs.ids, lastOpened).length;
  const backToChat = () => navigate(selected ? { session: selected.id } : {});
  const showTerminal = admin && !!selected && !view && !helperOpen;
  const showDock = inspectorOpen && !!selected && !view && !helperOpen;
  const railActive: RailTarget =
    route.view === 'attention'
      ? 'attention'
      : route.view === 'cleanup'
        ? 'cleanup'
        : route.view === 'settings'
          ? 'settings'
          : showDock && inspectorTab === 'files'
            ? 'files'
            : terminalOpen && showTerminal
              ? 'terminal'
              : 'projects';
  const selectRail = (target: RailTarget) => {
    if (target === 'projects') {
      if (mobile) openDrawer();
      else if (route.view) {
        setSidebarHidden(false);
        backToChat();
      } else setSidebarHidden((hidden) => !hidden);
    } else if (target === 'attention') navigate({ view: 'attention' });
    else if (target === 'cleanup') navigate({ ...(selected ? { session: selected.id } : {}), view: 'cleanup' });
    else if (target === 'settings') navigate({ view: 'settings' });
    else if (target === 'terminal') {
      if (route.view) backToChat();
      setTerminalOpen((open) => !open);
    } else if (selected) {
      if (route.view) backToChat();
      setInspectorTab('files');
      setInspectorOpen(true);
    }
  };
  return (
    <WorkbenchShell
      mobile={mobile}
      sidebarHidden={sidebarHidden}
      toggleSidebar={() => setSidebarHidden((hidden) => !hidden)}
      openDrawer={openDrawer}
      openPalette={() => setPaletteOpen(true)}
      openCleanup={() => selectRail('cleanup')}
      terminal={
        admin && selected ? { open: terminalOpen, toggle: () => selectRail('terminal') } : undefined
      }
      workbench={
        selected
          ? {
              open: inspectorOpen,
              toggle: () => {
                if (route.view) backToChat();
                setInspectorOpen((open) => !open);
              },
            }
          : undefined
      }
      rail={{ active: railActive, select: selectRail, attention }}
      mainInert={(drawerOpen && mobile) || (helperOpen && mobile)}
      dockMode={inspectorMode}
      status={
        <WorkbenchStatus
          connection={connection}
          sessions={sessions}
          terminal={admin && selected ? () => selectRail('terminal') : undefined}
        />
      }
      explorer={
        <SessionDrawer open={drawerOpen} close={closeDrawer}>
          <div className="wb-sidehead">
            <h2>Projects</h2>
            <span className="wb-count">{shown.length}</span>
            <span className="wb-spacer" />
            {admin && (
              <button
                type="button"
                className="wb-icon"
                aria-label="New session"
                title="New session"
                onClick={() => navigate({ view: 'new' })}
              >
                <Plus size={16} aria-hidden="true" />
              </button>
            )}
            {!mobile && (
              <button
                type="button"
                className="wb-icon"
                aria-label="Hide project pane"
                title="Hide project pane (Ctrl+B)"
                onClick={() => setSidebarHidden(true)}
              >
                <ChevronsLeft size={16} aria-hidden="true" />
              </button>
            )}
          </div>
          <label className="wb-filter">
            <span className="sr-only">Search sessions</span>
            <input
              type="search"
              placeholder="Filter projects or sessions"
              value={filters.search}
              onChange={(e) => setFilters({ ...filters, search: e.target.value })}
            />
          </label>
          <SessionFilters
            sessions={sessions}
            value={filters}
            onChange={setFilters}
            count={shown.length}
            groupByDir={groupByDir}
            onGroupByDir={setGroupByDir}
          />
          <div className="wb-treelist">
            <div className="wb-grouphead">
              {filters.scope === 'history' ? 'Archived sessions' : 'Active workspaces'}
              <span className="wb-spacer" />
              <span>{shown.length}</span>
            </div>
            {(groupByDir ? groupByCwd(shown) : [{ cwd: undefined, sessions: shown }]).map((group) => (
              <Fragment key={group.cwd ?? ''}>
                {group.cwd !== undefined && (
                  <button
                    type="button"
                    className="wb-project"
                    title={group.cwd || undefined}
                    aria-expanded={!collapsedGroups.includes(group.cwd)}
                    onClick={() => {
                      const cwd = group.cwd!;
                      setCollapsedGroups((old) =>
                        old.includes(cwd) ? old.filter((id) => id !== cwd) : [...old, cwd],
                      );
                    }}
                  >
                    {collapsedGroups.includes(group.cwd) ? (
                      <ChevronRight size={14} aria-hidden="true" />
                    ) : (
                      <ChevronDown size={14} aria-hidden="true" />
                    )}
                    <Folder size={14} aria-hidden="true" />
                    <span>{group.cwd.split('/').filter(Boolean).at(-1) ?? 'No directory'}</span>
                    <small>{group.sessions.length}</small>
                  </button>
                )}
                {(group.cwd !== undefined && collapsedGroups.includes(group.cwd)
                  ? []
                  : group.sessions
                ).map((s) => {
                  const recent = sessionRecency(s, lastOpened);
                  return (
                    <SessionRow
                      session={s}
                      selected={selected?.id === s.id}
                      key={s.id}
                      open={() => navigate({ session: s.id })}
                    >
                      <span
                        className={`wb-dot ${dotTone(s)}`}
                        role="img"
                        aria-label={isSaved(s) ? 'Saved' : s.status}
                      />
                      <span className="wb-info">
                        <span className="wb-name">
                          {s.pinned ? '★ ' : ''}
                          {sessionLabel(s)}
                        </span>
                        <span className="wb-meta">
                          {isSaved(s) ? 'Saved session · ' : ''}
                          {s.hostId} · {s.model || agentLabel(s.harness)}
                          {s.agentPreset ? ` · ${s.agentPreset}` : ''}
                        </span>
                        <time
                          className="sr-only"
                          dateTime={recent.timestamp}
                        >{`${recent.source} ${when(recent.timestamp).toLowerCase()}`}</time>
                      </span>
                      {s.pendingCount > 0 && (
                        <span className="wb-flag" title={`${s.pendingCount} waiting`}>
                          !<span className="sr-only"> {s.pendingCount} waiting</span>
                        </span>
                      )}
                      {s.queuedCount > 0 && (
                        <span className="sr-only">{s.queuedCount} queued</span>
                      )}
                      {!isSaved(s) && read[s.id] !== s.lastActivity && (
                        <span className="unread" aria-label="Unread activity" />
                      )}
                    </SessionRow>
                  );
                })}
              </Fragment>
            ))}
            {shown.length === 0 && (
              <Empty title={sessions.length ? 'No matching sessions' : 'No sessions yet'}>
                {sessions.length
                  ? 'Change filters or switch between Live and History.'
                  : 'Existing Herdr sessions appear here automatically. Check host connectivity in Settings.'}
              </Empty>
            )}
          </div>
          <div className="wb-sidefoot">
            <button type="button" onClick={() => navigate({ view: 'attention' })}>
              <Bell size={14} aria-hidden="true" /> Needs attention
              <span className="wb-spacer" />
              <span className="wb-amber">{attention}</span>
            </button>
            <button type="button" onClick={() => selectRail('cleanup')}>
              <Archive size={14} aria-hidden="true" /> Workspace cleanup
              <span className="wb-spacer" />
              <small>{staleCount}</small>
            </button>
            <button
              type="button"
              aria-pressed={filters.scope === 'history'}
              onClick={() =>
                setFilters({
                  ...filters,
                  scope: filters.scope === 'history' ? 'live' : 'history',
                  status: 'all',
                  host: 'all',
                  cwd: 'all',
                })
              }
            >
              <HistoryIcon size={14} aria-hidden="true" /> Archived sessions
              <span className="wb-spacer" />
              <small>{archivedCount}</small>
            </button>
            {mobile && (
              <button type="button" onClick={() => navigate({ view: 'settings' })}>
                <Settings size={14} aria-hidden="true" /> Settings
              </button>
            )}
          </div>
        </SessionDrawer>
      }
      dock={
        showDock && selected ? (
          <WorkbenchSessionInspector
            key={selected.id}
            session={selected}
            tab={inspectorTab}
            setTab={setInspectorTab}
            mode={inspectorMode}
            setMode={setInspectorMode}
            close={() => setInspectorOpen(false)}
            showHelper={admin ? showHelper : undefined}
          />
        ) : undefined
      }
      terminalPanel={
        terminalOpen && showTerminal && selected ? (
          <WorkbenchTerminal session={selected} hide={() => setTerminalOpen(false)} />
        ) : undefined
      }
    >
      {helperOpen && mobile ? null : view === 'new' ? (
        <NewSession
          sessions={sessions}
          back={() => navigate(selected ? { session: selected.id } : {})}
          opened={(id) => navigate({ session: id })}
        />
      ) : view === 'settings' ? (
        <SettingsView admin={admin} back={() => navigate({})} />
      ) : view === 'attention' ? (
        <Attention sessions={sessions} navigate={navigate} />
      ) : view === 'workspace-empty' ? (
        <div className="wb-welcome">
          <h2>No open conversations</h2>
          {!mobile && (
            <button className="wb-primary" onClick={openDrawer}>
              Open sessions
            </button>
          )}
        </div>
      ) : selected ? (
        <Conversation
          key={selected.id}
          session={selected}
          connection={connection}
          route={route}
          navigate={navigate}
          showHelper={admin ? showHelper : undefined}
        />
      ) : (
        <div className="wb-welcome">
          <MessageSquare size={28} aria-hidden="true" />
          <h2>Your work, within reach.</h2>
          {!mobile && (
            <button className="wb-primary" onClick={openDrawer}>
              Open sessions
            </button>
          )}
          <p>
            Open a session to follow the conversation, answer a question, or queue what comes next.
          </p>
          <p className="wb-muted">
            <ShieldCheck size={14} aria-hidden="true" /> Private connection. Your agents keep
            running.
          </p>
          {inbox.error && <p role="alert">{inbox.error.message}</p>}
        </div>
      )}
      {route.view === 'cleanup' && (
        <WorkspaceCleanup
          sessions={sessions}
          openIds={workspaceTabs.ids}
          lastOpened={lastOpened}
          close={backToChat}
        />
      )}
      {paletteOpen && (
        <WorkspacePalette
          sessions={sessions}
          choose={(id) => navigate({ session: id })}
          close={() => setPaletteOpen(false)}
          actions={[
            { label: 'New session', run: () => navigate({ view: 'new' }) },
            { label: 'Workspace cleanup', run: () => selectRail('cleanup') },
            { label: 'Needs attention', run: () => navigate({ view: 'attention' }) },
            { label: 'Settings', run: () => navigate({ view: 'settings' }) },
            ...(selected
              ? [
                  {
                    label: 'Open workbench',
                    run: () => {
                      navigate({ session: selected.id });
                      setInspectorOpen(true);
                    },
                  },
                ]
              : []),
            ...(selected && admin
              ? [
                  {
                    label: 'Open project terminal',
                    run: () => {
                      navigate({ session: selected.id });
                      setTerminalOpen(true);
                    },
                  },
                ]
              : []),
            ...(admin ? [{ label: 'Open assistant', run: showHelper }] : []),
          ].filter((action) => action.label !== 'New session' || admin)}
        />
      )}
      {admin && (
        <HelperDrawer
          open={helperOpen}
          show={showHelper}
          close={closeHelper}
          openSession={(sessionId, interactionId) => {
            history.replaceState({ relayChat: true }, '', location.href);
            setHelperOpen(false);
            navigate({ session: sessionId, interaction: interactionId });
          }}
        />
      )}
    </WorkbenchShell>
  );
}
function WorkbenchSessionInspector({session, tab, setTab, mode, setMode, close, showHelper}: {session: SessionView; tab: WorkbenchTab; setTab:(tab:WorkbenchTab)=>void; mode:'dock'|'overlay'; setMode:(mode:'dock'|'overlay')=>void; close:()=>void; showHelper?: () => void}) {
  const [child,setChild] = useState<string>();
  const detail = useQuery<Detail>({queryKey:['detail',session.id],queryFn:()=>api('/api/sessions/'+session.id),enabled:tab==='plan'||tab==='queue'});
  const state = detail.isPending ? <p role="status">Loading session details…</p> : detail.error ? <p role="alert">{detail.error.message}</p> : undefined;
  return <MediaPreviewProvider><WorkbenchInspector session={session} tab={tab} setTab={setTab} mode={mode} setMode={setMode} close={close}
    renderEvent={event=><EventCard event={event}/>}
    plan={state ?? (detail.data?.plan ? <section className="page-content"><h3>Agent plan</h3><p>{detail.data.plan.text}</p><ol>{detail.data.plan.steps.map((step,i)=><li key={i}><strong>{step.status}</strong> — {step.text}</li>)}</ol></section>:<p>No structured plan reported.</p>)}
    queue={state ?? <QueueView session={session} tasks={detail.data?.tasks??[]}/>}
    agents={<>{child && <button className="secondary" onClick={()=>setChild(undefined)}>Back to agents</button>}<Subagents sessionId={session.id} childId={child} select={setChild} renderEvent={event=><EventCard event={event}/>}/></>}
    assistant={<section><h3>Assistant</h3><p className="wb-muted">Ask the Relay assistant about this workspace, launch sessions or route instructions. It runs in its own drawer and keeps this conversation in place.</p>{showHelper ? <button type="button" className="wb-primary" onClick={showHelper}>Open assistant</button> : <p className="wb-muted">The assistant is available to administrator devices.</p>}</section>}
  /></MediaPreviewProvider>;
}
function Pair({ onPaired }: { onPaired: () => void }) {
  const [key, setKey] = useState('');
  const [name, setName] = useState('My device');
  const mutation = useMutation({
    mutationFn: () =>
      api('/api/auth/pair', { method: 'POST', body: JSON.stringify({ key, name }) }),
    onSuccess: () => {
      setKey('');
      onPaired();
    },
  });
  return (
    <main className="pairing">
      <div className="pair-card">
        <div className="brand-mark">
          <MessageSquare size={26} aria-hidden="true" />
        </div>
        <h1>Connect to Relay</h1>
        <p>Pair this device with your private agent gateway.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate();
          }}
        >
          <label>
            Device name
            <input
              autoComplete="nickname"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={80}
            />
          </label>
          <label>
            Pairing key
            <input
              type="password"
              autoComplete="current-password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              required
              minLength={32}
            />
          </label>
          <p className="helper">
            Use the gateway’s initial pairing key or a new key from an authorized device.
          </p>
          {mutation.error && (
            <p role="alert" className="error">
              {mutation.error.message}
            </p>
          )}
          <button className="primary" disabled={mutation.isPending || !name || key.length < 32}>
            {mutation.isPending ? 'Connecting…' : 'Connect device'}
          </button>
        </form>
        <div className="privacy-note">
          <ShieldCheck size={17} aria-hidden="true" />
          Credentials stay in secure, HttpOnly cookies.
        </div>
      </div>
    </main>
  );
}
function PageHeader({
  title,
  back,
  children,
}: {
  title: string;
  back: () => void;
  children?: ReactNode;
}) {
  return (
    <header className="page-header">
      <IconButton label="Back to sessions" onClick={back}>
        <ArrowLeft size={22} />
      </IconButton>
      <h2>{title}</h2>
      {children}
    </header>
  );
}
function Conversation({
  session,
  connection,
  route,
  navigate,
  showHelper,
}: {
  session: SessionView;
  connection: string;
  route: Route;
  navigate: (route: Route) => void;
  showHelper?: () => void;
}) {
  const query = useQueryClient();
  const detail = useQuery<Detail>({
    queryKey: ['detail', session.id],
    refetchInterval: session.harness === 'dsh' && session.status === 'working' ? 3000 : false,
    queryFn: () => api(`/api/sessions/${session.id}`),
  });
  const events = useQuery<{ events: Event[] }>({
    queryKey: ['events', session.id],
    // Recover missed frames even when the socket remains healthy.
    refetchInterval: 10000,
    queryFn: async () => {
      const snapshot = await api<{ events: Event[] }>(
        `/api/sessions/${session.id}/events?before=${Number.MAX_SAFE_INTEGER}&limit=100&conversation=1`,
      );
      // A streamed frame can arrive while the history request is in flight.
      const latest = snapshot.events.at(-1)?.sequence ?? 0;
      const live = query.getQueryData<{ events: Event[] }>(['events', session.id]);
      return {
        events: [...snapshot.events, ...(live?.events.filter((e) => e.sequence > latest) ?? [])],
      };
    },
  });
  const [history, setHistory] = useState<Event[]>([]);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [draft, setDraft] = useState(restoreDraft(session.id));
  const attachments = useAttachments(session.id);
  const voice = useVoiceInput(session.id, (text) =>
    setDraft((current) => (current ? `${current.trimEnd()}\n${text}` : text)),
  );
  const [behavior, setBehavior] = useState('auto');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [questionsOpen, setQuestionsOpen] = useState(false);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const mode =
    behavior === 'queue'
      ? 'queue'
      : ['working', 'blocked'].includes(session.status) && session.capabilities.steerActiveTurn
        ? 'steer'
        : 'send';
  const busyWithoutSteering = mode === 'send' && !['idle', 'done'].includes(session.status);
  const [notice, setNotice] = useState('');
  const [receiptId, setReceiptId] = useState<string>();
  const [atBottom, setAtBottom] = useState(true);
  const scroll = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  const composerArea = useRef<HTMLDivElement>(null);
  const followFrame = useRef(0);
  const followLatest = () => {
    if (!followFrame.current)
      followFrame.current = requestAnimationFrame(() => {
        followFrame.current = 0;
        if (pinned.current && restored.current && scroll.current)
          scroll.current.scrollTop = Math.max(
            0,
            scroll.current.scrollHeight - scroll.current.clientHeight,
          );
      });
  };
  useEffect(() => () => cancelAnimationFrame(followFrame.current), []);
  useEffect(() => {
    const area = composerArea.current;
    const pane = area?.closest<HTMLElement>('.main-pane');
    if (!area || !pane) return;
    const observer = new ResizeObserver(() => {
      pane.style.setProperty('--composer-height', `${area.getBoundingClientRect().height}px`);
      followLatest();
    });
    observer.observe(area);
    return () => observer.disconnect();
  }, [route.view]);
  const restored = useRef(false);
  const pinned = useRef(true);
  // Latest messages explicitly resumes following after the reader pauses it.
  const transcript = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const pauseForSelection = () => {
      const selection = window.getSelection();
      const element = transcript.current;
      if (
        element &&
        selection &&
        !selection.isCollapsed &&
        ((selection.anchorNode && element.contains(selection.anchorNode)) ||
          (selection.focusNode && element.contains(selection.focusNode)))
      ) {
        pinned.current = false;
        setAtBottom(false);
      }
    };
    document.addEventListener('selectionchange', pauseForSelection);
    return () => document.removeEventListener('selectionchange', pauseForSelection);
  }, []);
  const submission = useRef<
    | { prompt: string; key: string; attachments: string[]; mode: string; voiceToken?: number }
    | undefined
  >(undefined);
  const lastCount = useRef(0);
  const merged = useMemo(() => {
    const all = new Map([...history, ...(events.data?.events ?? [])].map((e) => [e.id, e]));
    return [...all.values()].sort((a, b) => a.sequence - b.sequence);
  }, [history, events.data]);
  const preferences = usePreferences();
  const visible = useMemo(
    () =>
      route.tab === 'activity'
        ? conversationItems(merged, 'everything').filter(
            (e) =>
              ![
                'user.message',
                'assistant.message',
                'assistant.delta',
                'artifact.created',
              ].includes(e.kind),
          )
        : conversationItems(merged, preferences.activity),
    [merged, preferences.activity, route.tab],
  );
  useEffect(() => {
    drafts.set(session.id, draft);
    try {
      sessionStorage.setItem(`relay-draft:${session.id}`, draft);
    } catch {
      /* Storage unavailable. */
    }
  }, [draft, session.id]);
  useEffect(() => {
    if (!events.data) return;
    setHistory((old) => {
      const all = new Map([...old, ...events.data!.events].map((e) => [e.id, e]));
      return [...all.values()];
    });
  }, [events.data]);
  useEffect(() => {
    if (route.view) {
      restored.current = false;
      return;
    }
    if (!visible.length) return;
    if (!restored.current) {
      const offset = scrollPositions.get(session.id);
      if (offset !== undefined) {
        pinned.current = false;
        setAtBottom(false);
        if (scroll.current) scroll.current.scrollTop = offset;
      } else if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
      restored.current = true;
    }
    if (pinned.current && visible.length !== lastCount.current) followLatest();
    lastCount.current = visible.length;
  }, [visible.length, session.id, route.view]);
  useEffect(() => {
    const element = transcript.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      followLatest();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [route.view]);
  const outgoing = useOutgoing(session.id, merged);
  const send = useMutation({
    mutationFn: (value: {
      prompt: string;
      key: string;
      attachments: string[];
      mode: string;
      voiceToken?: number;
    }) =>
      api(`/api/sessions/${session.id}/${value.mode === 'queue' ? 'tasks' : 'messages'}`, {
        method: 'POST',
        body: JSON.stringify({
          prompt: value.prompt,
          idempotencyKey: value.key,
          attachments: value.attachments,
        }),
      }),
    onSuccess: (_result, submitted) => {
      setReceiptId(_result?.task?.id);
      feedback();
      if (submitted.voiceToken !== undefined) voice.clearResult(submitted.voiceToken);
      if (submitted.mode === 'queue')
        setDraft((current) => (current === submitted.prompt ? '' : current));
      else
        outgoing.finish(
          submitted.key,
          'confirmed',
          _result?.task?.id,
          ['dsh', 'claude'].includes(session.harness) && _result?.mode === 'steer'
            ? 'next-step'
            : undefined,
        );
      attachments.clear(submitted.attachments);
      submission.current = undefined;
      setNotice(
        _result?.mode === 'steer'
          ? session.harness === 'dsh'
            ? 'Steering accepted. DSH will apply it at the next step.'
            : session.harness === 'claude'
              ? 'Steering accepted. Waiting for Claude’s next tool step.'
              : 'Active turn updated.'
          : submitted.mode === 'queue'
            ? 'Queued for a later turn.'
            : 'Message sent.',
      );
      void query.invalidateQueries({ queryKey: ['detail', session.id] });
    },
    onError: (_error, submitted) => {
      if (submitted.mode !== 'queue') {
        if (_error instanceof ApiError && [400, 401, 403, 413, 422, 429].includes(_error.status)) {
          outgoing.dismiss(submitted.key);
          setDraft((current) => current || submitted.prompt);
          submission.current = undefined;
          setNotice(_error.message);
        } else {
          outgoing.finish(submitted.key, 'uncertain');
          setNotice('Delivery was not confirmed. Your message is preserved above.');
        }
      } else
        setNotice(
          'Your draft is preserved. Check the queue before retrying if delivery is uncertain.',
        );
    },
  });
  const command = useMutation({
    mutationFn: async (input: string | { line: string; preserveDraft: true }) => {
      const line = typeof input === 'string' ? input : input.line;
      const key = `relay-command:${session.id}`;
      const prior = JSON.parse(sessionStorage.getItem(key) || 'null');
      const value =
        prior?.line === line && prior.generation === session.generation
          ? prior
          : { line, generation: session.generation, requestId: crypto.randomUUID() };
      sessionStorage.setItem(key, JSON.stringify(value));
      const result = await api<{ action?: string; message: string }>(
        `/api/sessions/${session.id}/commands`,
        { method: 'POST', body: JSON.stringify(value) },
      );
      sessionStorage.removeItem(key);
      return result;
    },
    onSuccess: (result, input) => {
      if (typeof input === 'string')
        setDraft((current) => (current.trim() === input ? '' : current));
      setNotice(result.message);
      setShortcutsOpen(result.action === 'help');
      if (result.action && result.action !== 'help')
        navigate({
          session: session.id,
          view: result.action === 'tasks' ? 'queue' : result.action,
        });
      void query.invalidateQueries({ queryKey: ['detail', session.id] });
      void query.invalidateQueries({ queryKey: ['goal', session.id] });
    },
  });
  // Compact now: stop the running turn if needed, then run /compact (one gateway request).
  const compactNow = useMutation({
    mutationFn: async () => {
      const key = `relay-compact:${session.id}`;
      const prior = JSON.parse(sessionStorage.getItem(key) || 'null');
      const value =
        prior?.generation === session.generation
          ? prior
          : { generation: session.generation, requestId: crypto.randomUUID() };
      sessionStorage.setItem(key, JSON.stringify(value));
      const result = await api<{ message: string }>(`/api/sessions/${session.id}/compact-now`, {
        method: 'POST',
        body: JSON.stringify(value),
      });
      sessionStorage.removeItem(key);
      return result;
    },
    onSuccess: (result) => {
      setNotice(result.message);
      void query.invalidateQueries({ queryKey: ['detail', session.id] });
    },
    onError: (error) => setNotice(error instanceof Error ? error.message : 'Compaction failed.'),
  });
  const shortcuts = detail.data?.commands?.map((c) => c.name) ?? [
    'help',
    'model',
    'permissions',
    'tasks',
    'agents',
  ];
  const canEscape =
    session.connected &&
    (session.capabilities.sendEscape || session.capabilities.interruptTurn) &&
    (session.capabilities.sendMessage || session.capabilities.steerActiveTurn);
  const showStop =
    canEscape &&
    ['working', 'blocked'].includes(session.status) &&
    !draft.trim() &&
    !attachments.files.length;
  const sendLabel = showStop
    ? 'Stop turn'
    : mode === 'steer'
      ? 'Steer active turn'
      : mode === 'queue'
        ? 'Queue instruction'
        : 'Send message';
  useEffect(() => {
    if (route.view || !canEscape) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') ||
        (event.target instanceof Element && event.target.closest('select'))
      )
        return;
      event.preventDefault();
      if (!command.isPending && !send.isPending)
        command.mutate({ line: '/esc', preserveDraft: true });
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [route.view, canEscape, command.isPending, command.mutate, send.isPending]);
  const quickReply = (text: string) => {
    const key = crypto.randomUUID();
    if (!outgoing.begin(key, text, [])) {
      setNotice('Could not save delivery recovery. Nothing was sent.');
      return;
    }
    setShortcutsOpen(false);
    send.mutate({ prompt: text, key, attachments: [], mode: 'send' });
  };
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (!session.connected || command.isPending) return;
    if (/^\/[a-zA-Z][\w:-]*(?: |$)/.test(draft.trim())) {
      if (mode === 'queue') {
        setNotice('Slash commands cannot be queued. Choose Send to run the command.');
        return;
      }
      if (attachments.files.length) {
        setNotice('Send slash commands without attachments.');
        return;
      }
      if (!command.isPending) command.mutate(draft.trim());
      return;
    }
    if (
      (!draft.trim() && !attachments.files.length) ||
      send.isPending ||
      busyWithoutSteering ||
      voice.busy ||
      attachments.busy ||
      attachments.invalid
    )
      return;
    const ids = attachments.files.flatMap((f) => (f.id ? [f.id] : []));
    const prompt = draft || 'Please review the attached files.';
    if (
      submission.current?.prompt !== prompt ||
      JSON.stringify(submission.current?.attachments) !== JSON.stringify(ids) ||
      submission.current?.mode !== mode
    )
      submission.current = {
        prompt,
        key: crypto.randomUUID(),
        attachments: ids,
        mode,
        voiceToken: voice.token,
      };
    if (mode !== 'queue') {
      setReceiptId(undefined);
      setNotice('');
      const saved = outgoing.begin(
        submission.current.key,
        prompt,
        attachments.files
          .filter((f) => f.id)
          .map((f) => ({ id: f.id!, name: f.name, mime: f.mime })),
      );
      if (!saved) {
        setNotice(
          'Could not save delivery recovery. Nothing was sent. Free browser storage and try again.',
        );
        return;
      }
      setDraft('');
      composer.current?.focus({ preventScroll: true });
      if (composer.current) composer.current.style.height = 'auto';
      pinned.current = true;
      setAtBottom(true);
      requestAnimationFrame(() =>
        scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: 'instant' }),
      );
    }
    send.mutate(submission.current);
  };
  const pending =
    detail.data?.interactions.filter(
      (i) =>
        ['pending', 'responding', 'uncertain'].includes(i.status) &&
        Date.parse(i.expiresAt) > clock,
    ) ?? [];
  const receipt = detail.data?.tasks.find((t) => t.id === receiptId);
  const receiptStatus = receipt
    ? {
        pending: 'Instruction queued. It will run when your agent is ready.',
        dispatching: 'Sending to your agent…',
        running: 'Sent. Your agent is working.',
        completed: 'Last instruction completed.',
        failed: 'Instruction failed. Open the queue for details.',
        cancelled: 'Instruction cancelled.',
        uncertain: 'Delivery uncertain. Check the queue before retrying.',
      }[receipt.status]
    : undefined;
  const loadOlder = async () => {
    if (loadingMore) return;
    setLoadingMore(true);
    pinned.current = false;
    setAtBottom(false);
    try {
      const first = merged[0]?.sequence ?? Number.MAX_SAFE_INTEGER;
      const result = await api<{ events: Event[] }>(
        `/api/sessions/${session.id}/events?before=${first}&limit=100&conversation=1`,
      );
      setHistory((old) => [...result.events, ...old]);
      setHasMore(result.events.length === 100);
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : 'Could not load earlier messages. Try again.',
      );
    } finally {
      setLoadingMore(false);
    }
  };
  const composerStatus = useComposerStatus(session);
  // Desktop: the header's tasks and ⋯ buttons open small menus instead of full pages.
  const [tasksAt, setTasksAt] = useState<DOMRect | null>(null);
  const [moreAt, setMoreAt] = useState<{ x: number; y: number } | null>(null);
  const conversationNavigation = (
    <ConversationNavigation
      sessionId={session.id}
      title={sessionLabel(session)}
      agentId={route.agent}
      activity={route.tab === 'activity'}
      select={(agent) =>
        navigate({ session: session.id, ...(agent ? { view: 'subagents', agent } : {}) })
      }
      tab={(activity) => navigate({ ...route, tab: activity ? 'activity' : undefined })}
      board={
        route.view === 'subagents' && !route.agent
          ? undefined
          : () => navigate({ session: session.id, view: 'subagents' })
      }
    />
  );
  if (route.view === 'subagents')
    return (
      <MediaPreviewProvider>
        <GalleryProvider events={[]}>
          <header className="wb-chathead conversation-header">
            <button className="parent-breadcrumb" onClick={() => navigate({ session: session.id })}>
              <ArrowLeft size={17} aria-hidden="true" />
              <span>{sessionLabel(session)}</span>
            </button>
            <IconButton
              label="Session details"
              onClick={() => navigate({ session: session.id, view: 'details' })}
            >
              <MoreHorizontal size={23} />
            </IconButton>
          </header>
          {conversationNavigation}
          <Subagents
            sessionId={session.id}
            childId={route.agent}
            activity={route.tab === 'activity'}
            select={(agent) => navigate({ session: session.id, view: 'subagents', agent })}
            openSession={(id) => navigate({ session: id })}
            renderEvent={(event) => <EventCard event={event} />}
          />
        </GalleryProvider>
      </MediaPreviewProvider>
    );
  const tasksBody = (
    <>
        <GoalPanel
          sessionId={session.id}
          cliReady={['idle', 'done', 'working'].includes(session.status)}
          canControl={
            session.connected &&
            (session.capabilities.sendMessage || session.capabilities.steerActiveTurn)
          }
          pending={command.isPending}
          command={(line) => command.mutate({ line, preserveDraft: true })}
        />
        {command.error && (
          <p className="error" role="alert">
            {command.error.message}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        <section className="plan-card" aria-label="Agent plan">
          {detail.data?.plan ? (
            <>
              <h2>
                {detail.data.plan.steps.filter((s) => s.status === 'completed').length} of{' '}
                {detail.data.plan.steps.length} completed
              </h2>
              <progress
                aria-label="Task progress"
                value={detail.data.plan.steps.filter((s) => s.status === 'completed').length}
                max={Math.max(1, detail.data.plan.steps.length)}
              />
              {detail.data.plan.text && <p>{detail.data.plan.text}</p>}
              <ol>
                {detail.data.plan.steps.map((step, index) => (
                  <li key={index} style={{ paddingBlock: 8 }}>
                    <strong>
                      {step.status === 'completed'
                        ? 'Completed'
                        : step.status === 'in_progress'
                          ? 'In progress'
                          : 'Pending'}
                    </strong>{' '}
                    — {step.text}
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <>
              <h2>No task list shared yet</h2>
              <p>The agent’s structured plan will appear here when it shares one.</p>
            </>
          )}
        </section>
        <details className="plan-card">
          <summary style={{ minHeight: 48 }}>Queued messages</summary>
          <QueueView session={session} tasks={detail.data?.tasks ?? []} />
        </details>
    </>
  );
  if (route.view === 'queue')
    return (
      <>
        <PageHeader title="Agent tasks" back={() => navigate({ session: session.id })} />
        <p className="muted">
          {session.sessionName || session.project} · {agentLabel(session.harness)}
        </p>
        <button
          className="secondary"
          onClick={() => navigate({ session: session.id, view: 'subagents' })}
        >
          Sub-agent conversations
        </button>
        {tasksBody}
      </>
    );
  if (route.view === 'details')
    return (
      <>
        <PageHeader title="Session command center" back={() => navigate({ session: session.id })} />
        <SessionDetails
          session={session}
          detail={detail.data}
          connection={connection}
          navigate={navigate}
          onContinue={() => {
            setDraft((current) => current || 'Continue');
            navigate({ session: session.id });
          }}
        />
      </>
    );
  return (
    <MediaPreviewProvider>
      <GalleryProvider events={merged}>
      <header className="wb-chathead">
        <button
          className="wb-titlebutton"
          aria-label="Show session information"
          onClick={() => navigate({ session: session.id, view: 'details' })}
        >
          <h1 title={sessionLabel(session)}>{sessionLabel(session)}</h1>
          <span className="wb-crumb">
            {projectName(session)} / {session.hostId} / {agentLabel(session.harness)}
            {session.agentPreset ? ` · ${session.agentPreset}` : ''}
            {session.model ? ` · ${session.model}` : ''}
          </span>
        </button>
        <span className="wb-spacer" />
        <div className="wb-buttonrow">
          {conversationNavigation}
          <span className="wb-chatstatus">
            <Status status={session.status} />
          </span>
          {showHelper && (
            <button type="button" className="wb-icon" aria-label="Open Relay helper" title="Open Relay helper" onClick={showHelper}>
              <MessageSquare size={16} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="wb-icon"
            aria-label="Agent tasks"
            title="Agent tasks"
            onClick={(e) =>
              pointerMenu()
                ? setTasksAt(e.currentTarget.getBoundingClientRect())
                : navigate({ session: session.id, view: 'queue' })
            }
          >
            <ListTodo size={16} aria-hidden="true" />
            {session.queuedCount > 0 && <span className="icon-badge wb-badge">{session.queuedCount}</span>}
          </button>
          <button
            type="button"
            className="wb-icon"
            aria-label="Export loaded conversation"
            title="Export loaded conversation"
            onClick={() => {
              const blob = new Blob(
                [
                  merged
                    .map(
                      (e) =>
                        `## ${e.kind} · ${e.timestamp}\n\n${String(e.data.text ?? JSON.stringify(e.data))}`,
                    )
                    .join('\n\n'),
                ],
                { type: 'text/markdown' },
              );
              const url = URL.createObjectURL(blob);
              const link = document.createElement('a');
              link.href = url;
              link.download = 'conversation.md';
              link.click();
              URL.revokeObjectURL(url);
            }}
          >
            <Download size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="wb-icon"
            aria-label="Session details"
            title="Session details"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              if (pointerMenu()) setMoreAt({ x: r.right - 248, y: r.bottom + 4 });
              else navigate({ session: session.id, view: 'details' });
            }}
          >
            <MoreHorizontal size={16} aria-hidden="true" />
          </button>
        </div>
      </header>
      {tasksAt && (
        <Popover anchor={tasksAt} label="Agent tasks" width={400} close={() => setTasksAt(null)}>
          <div className="popover-tasks">{tasksBody}</div>
        </Popover>
      )}
      {moreAt && (
        <SessionActions
          session={session}
          at={moreAt}
          close={() => setMoreAt(null)}
          extra={
            <>
              <button
                onClick={() => {
                  setMoreAt(null);
                  navigate({ session: session.id, view: 'subagents' });
                }}
              >
                <Users size={20} /> Sub-agent conversations
              </button>
              <button
                onClick={() => {
                  setMoreAt(null);
                  navigate({ session: session.id, view: 'details' });
                }}
              >
                <Info size={20} /> All session details
              </button>
            </>
          }
        />
      )}
      {connection !== 'connected' && (
        <div className="connection-banner" role="status">
          <WifiOff size={16} aria-hidden="true" />
          Reconnecting. Your agent keeps running.
        </div>
      )}
      <div
        className="wb-transcript"
        ref={scroll}
        onPointerDown={() => {
          pinned.current = false;
          setAtBottom(false);
        }}
        onWheel={(e) => {
          if (e.deltaY !== 0) {
            pinned.current = false;
            setAtBottom(false);
          }
        }}
        onTouchMove={() => {
          pinned.current = false;
          setAtBottom(false);
        }}
        onKeyDown={(e) => {
          if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) {
            pinned.current = false;
            setAtBottom(false);
          }
        }}
        onScroll={() => {
          if (scroll.current) {
            scrollPositions.set(session.id, scroll.current.scrollTop);
            const gap =
              scroll.current.scrollHeight - scroll.current.scrollTop - scroll.current.clientHeight;
            // Scroll events can also come from layout shifts during history recovery.
            // Only Latest messages may resume following.
            if (gap >= 4) pinned.current = false;
            setAtBottom(pinned.current);
          }
        }}
      >
        <div className="wb-content">
        {hasMore && merged.length >= 100 && (
          <button className="load-older" onClick={() => void loadOlder()} disabled={loadingMore}>
            {loadingMore ? 'Loading…' : 'Load earlier messages'}
          </button>
        )}
        {events.isPending && (
          <p className="loading" role="status">
            Loading conversation…
          </p>
        )}
        {events.error && (
          <p className="error" role="alert">
            {events.error.message}
          </p>
        )}
        {visible.length === 0 && !events.isPending && !events.error && (
          <Empty
            title={
              !session.capabilities.readConversation
                ? 'Chat is not connected'
                : session.status === 'working'
                  ? 'Your agent is working'
                  : 'Send your first message'
            }
          >
            {!session.capabilities.readConversation
              ? 'The agent is running, but Relay has not connected its conversation yet. Open session details for the connection issue.'
              : session.status === 'working'
                ? 'Waiting for conversation updates. You can queue your next instruction below.'
                : 'Ask a question, describe a change, or attach a file to get started.'}
          </Empty>
        )}
        <div className="transcript wb-messages" ref={transcript}>
          {visible.map((event) => (
            <div key={event.id} data-event-id={event.id}>
              <RichActionContext.Provider
                value={(text) => setDraft((current) => (current ? `${current}\n${text}` : text))}
              >
                <EventCard
                  event={event}
                  deliveryLabel={
                    event.kind === 'user.message'
                      ? merged.some(
                          (e) =>
                            e.sequence > event.sequence &&
                            ['assistant.message', 'assistant.delta'].includes(e.kind),
                        )
                        ? 'Delivered · Agent responded'
                        : 'Delivered'
                      : undefined
                  }
                />
              </RichActionContext.Provider>
            </div>
          ))}
        </div>
        <OutgoingMessages
          sessionId={session.id}
          items={outgoing.items}
          restore={(text) => setDraft((current) => (current ? `${current}\n${text}` : text))}
          dismiss={outgoing.dismiss}
          retry={outgoing.retry}
        />
        {session.capabilities.readConversation &&
          session.status === 'working' &&
          connection === 'connected' && (
            <WorkingIndicator
              harness={session.agentPreset || agentLabel(session.harness)}
              events={merged}
              canStop={session.capabilities.interruptTurn}
              stopping={command.isPending}
              stop={() => command.mutate('/stop')}
              now={clock}
              terminalOutput={detail.data?.terminalOutput ?? ''}
              sessionId={session.ownership === 'herdr-cli' ? session.id : undefined}
            />
          )}
        <div className="interaction-stack">
          {detail.data?.interactions
            .filter(
              (i) =>
                ['pending', 'responding', 'uncertain'].includes(i.status) ||
                i.id === route.interaction,
            )
            .map((i) => (
              <InteractionCard
                key={i.id}
                interaction={i}
                canRespond={
                  i.type.endsWith('approval')
                    ? session.capabilities.approveAction || session.capabilities.rejectAction
                    : session.capabilities.answerQuestion
                }
              />
            ))}
        </div>
        </div>
      </div>
      {!atBottom && pending.length === 0 && (
        <button
          className="jump-latest"
          onClick={() => {
            followLatest();
            pinned.current = true;
            setAtBottom(true);
          }}
        >
          <ArrowDown size={17} aria-hidden="true" />
          Latest messages
        </button>
      )}
      <div className="wb-composerregion" ref={composerArea}>
        <div className="wb-composerwrap">
        {!!detail.data?.tasks.some((t) => t.status === 'pending') && (
          <button
            type="button"
            className="queue-peek"
            onClick={() => navigate({ session: session.id, view: 'queue' })}
          >
            <ListTodo size={18} />
            <span>
              <strong>Queued next</strong>{' '}
              {detail.data.tasks.find((t) => t.status === 'pending')?.prompt}
            </span>
            <ChevronRight size={18} />
          </button>
        )}
        {pending.length > 0 && (
          <button type="button" className="answer-tray" onClick={() => setQuestionsOpen(true)}>
            <CircleHelp size={22} aria-hidden="true" />
            <span>
              <strong>Needs your answer · {pending.length}</strong>
              <small>Questions and approvals</small>
            </span>
            <ChevronRight size={20} />
          </button>
        )}
        {session.ownership === 'herdr-cli' &&
          !['ended', 'offline', 'done'].includes(session.status) &&
          pending.length === 0 && (
            <TerminalPrompt
              sessionId={session.id}
              blocked={session.status === 'blocked'}
              canEscape={canEscape}
              canAnswer={
                session.connected &&
                (session.capabilities.sendMessage || session.capabilities.steerActiveTurn)
              }
              busy={command.isPending || send.isPending}
              escape={() => command.mutateAsync({ line: '/esc', preserveDraft: true })}
            />
          )}
        {questionsOpen && (
          <Dialog title="Needs your answer" close={() => setQuestionsOpen(false)}>
            {pending.length ? (
              pending.map((i) => (
                <InteractionCard
                  key={i.id}
                  idPrefix="tray-"
                  interaction={i}
                  canRespond={
                    i.type.endsWith('approval')
                      ? session.capabilities.approveAction || session.capabilities.rejectAction
                      : session.capabilities.answerQuestion
                  }
                />
              ))
            ) : (
              <p>No unanswered requests. You’re all caught up.</p>
            )}
          </Dialog>
        )}
        {session.capabilities.queueTask ? (
          <>
            <div className="wb-contextrow">
              {composerStatus.usage}
              {session.connected && detail.data?.commands?.some((c) => c.name === 'compact') && (
                <button
                  type="button"
                  className="wb-context-button wb-compact-now"
                  disabled={compactNow.isPending || command.isPending}
                  title={
                    ['working', 'blocked'].includes(session.status)
                      ? 'Stop the current turn and run /compact now'
                      : 'Run /compact now'
                  }
                  onClick={() => compactNow.mutate()}
                >
                  {compactNow.isPending ? 'Compacting…' : 'Compact'}
                </button>
              )}
              <span className="wb-spacer" />
              {composerStatus.permissions}
              {composerStatus.mode}
            </div>
            <form
              className="wb-composer"
              onSubmit={submit}
              onDragOver={(e) => {
                if (session.capabilities.attachFiles) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (session.capabilities.attachFiles)
                  attachments.add(Array.from(e.dataTransfer.files));
              }}
            >
              {voice.panel}
              {draft.startsWith('/') && (
                <div className="slash-suggestions" aria-label="Slash commands">
                  {shortcuts.map((name) => (
                    <button
                      type="button"
                      key={name}
                      disabled={command.isPending}
                      onClick={() => command.mutate('/' + name)}
                    >
                      /{name}
                    </button>
                  ))}
                </div>
              )}
              <AttachmentTray value={attachments} />
              <ComposerInput
                ref={composer}
                allowFiles={session.capabilities.attachFiles}
                onFiles={attachments.add}
                placeholder={
                  session.status === 'working' || pending.length
                    ? 'What should happen next?'
                    : 'Message your agent…'
                }
                value={draft}
                onChange={setDraft}
                onSubmit={submit}
              />
              <div className="wb-composerbar">
                {session.capabilities.attachFiles && (
                  <AttachmentPicker
                    disabled={attachments.files.length >= 10}
                    add={attachments.add}
                  />
                )}
                {voice.button}
                {composerStatus.model}
                {composerStatus.thinking}
                <span className="wb-spacer" />
                <button
                  type="button"
                  className="wb-icon"
                  aria-label="Quick shortcuts"
                  title="Quick shortcuts"
                  onClick={() => setShortcutsOpen(true)}
                >
                  <Keyboard size={15} />
                </button>
                <label className="sr-only" htmlFor="mode">
                  Instruction behavior
                </label>
                <select
                  id="mode"
                  className="wb-mode"
                  value={behavior}
                  onChange={(e) => setBehavior(e.target.value)}
                >
                  <option value="auto">{mode === 'steer' ? 'Steer active turn' : 'Send message'}</option>
                  <option value="queue">Queue for later</option>
                </select>
                <button
                  className={`wb-send wb-primary${showStop ? ' is-stop' : ''}`}
                  type={showStop ? 'button' : 'submit'}
                  aria-busy={showStop ? command.isPending : send.isPending}
                  onClick={
                    showStop
                      ? () => command.mutate({ line: '/esc', preserveDraft: true })
                      : undefined
                  }
                  disabled={
                    showStop
                      ? command.isPending || send.isPending
                      : (!draft.trim() && !attachments.files.length) ||
                        voice.busy ||
                        attachments.busy ||
                        attachments.invalid ||
                        (busyWithoutSteering && !draft.startsWith('/')) ||
                        command.isPending ||
                        send.isPending ||
                        !session.connected
                  }
                  aria-label={sendLabel}
                  title={
                    showStop
                      ? command.isPending
                        ? 'Stopping…'
                        : 'Stop turn (Esc)'
                      : send.isPending
                        ? 'Sending…'
                        : sendLabel
                  }
                >
                  {showStop ? (
                    <Square size={13} fill="currentColor" aria-hidden="true" />
                  ) : (
                    <ArrowUp size={17} strokeWidth={2.4} aria-hidden="true" />
                  )}
                </button>
                            </div>
            </form>
            {composerStatus.dialog}
          </>
        ) : (
          <div className="readonly-note">
            <Info size={18} aria-hidden="true" />
            <span>
              {session.diagnostic ||
                'Waiting for a verified agent connection before sending messages.'}
              {pending.length > 0 ? ' Pending approvals can be answered above.' : ''}
            </span>
          </div>
        )}
        {shortcutsOpen && (
          <Dialog title="Quick shortcuts" close={() => setShortcutsOpen(false)}>
            <div className="quick-shortcuts">
              <button
                disabled={
                  !session.capabilities.interruptTurn ||
                  !['working', 'blocked'].includes(session.status) ||
                  command.isPending
                }
                onClick={() => command.mutate('/stop')}
              >
                Stop · Ctrl+C
              </button>
              <button
                disabled={
                  !session.capabilities.interruptTurn ||
                  !['working', 'blocked'].includes(session.status) ||
                  command.isPending
                }
                onClick={() => command.mutate('/esc')}
              >
                Escape · Esc
              </button>
              {['Yes', 'Continue', 'No'].map((text) => (
                <button
                  key={text}
                  disabled={
                    pending.length > 0 ||
                    session.status === 'blocked' ||
                    busyWithoutSteering ||
                    send.isPending ||
                    command.isPending ||
                    !session.connected
                  }
                  onClick={() => quickReply(text)}
                >
                  {text}
                </button>
              ))}
              {(pending.length > 0 || session.status === 'blocked') && (
                <button
                  onClick={() => {
                    setShortcutsOpen(false);
                    setQuestionsOpen(true);
                  }}
                >
                  Answer current question
                </button>
              )}
              {shortcuts
                .filter((name) => !['help', 'stop', 'esc'].includes(name))
                .map((name) => (
                  <button
                    key={name}
                    disabled={command.isPending}
                    onClick={() => command.mutate('/' + name)}
                  >
                    /{name}
                  </button>
                ))}
            </div>
          </Dialog>
        )}
        {command.error && (
          <p className="error" role="alert">
            {command.error.message}
          </p>
        )}
        {send.error && (
          <p className="error" role="alert">
            {send.error.message}
          </p>
        )}
        <div className="wb-delivery">
        <p className="composer-footer" role="status">
          {pending.length > 0
            ? 'Answer the question above to continue.'
            : busyWithoutSteering
              ? 'This agent cannot be steered yet. Choose Queue to schedule a follow-up.'
              : (send.isPending
                  ? send.variables?.mode === 'steer'
                    ? 'Sending to the active turn…'
                    : 'Sending your instruction…'
                  : '') ||
                receiptStatus ||
                notice ||
                (!session.capabilities.queueTask
                  ? 'Chat control is waiting for a verified connection.'
                  : '')}
        </p>
        <span className="wb-spacer" />
        {session.capabilities.queueTask && <span className="wb-desktoponly">Enter to send · Shift Enter for new line</span>}
        </div>
        </div>
      </div>
      </GalleryProvider>
    </MediaPreviewProvider>
  );
}
function WorkingIndicator({
  harness,
  events,
  canStop,
  stopping,
  stop,
  now,
  terminalOutput,
  sessionId,
}: {
  harness: string;
  events: Event[];
  canStop: boolean;
  stopping: boolean;
  stop: () => void;
  now: number;
  terminalOutput: string;
  /** A Herdr terminal session: its screen shows work the transcript does not, such as compaction. */
  sessionId?: string;
}) {
  const active = activeToolCalls(events);
  const screen = useQuery<{ activity: { kind: 'compacting'; elapsed?: string } | null }>({
    queryKey: ['terminal-activity', sessionId],
    queryFn: () => api(`/api/sessions/${sessionId}/terminal-activity`),
    enabled: !!sessionId,
    refetchInterval: 3000,
    retry: false,
  });
  const compacting = screen.data?.activity?.kind === 'compacting' ? screen.data.activity : undefined;

  const latest = [...events]
    .reverse()
    .find(
      (e) =>
        !e.data.nativeMeta &&
        [
          'tool.invocation',
          'tool.output',
          'tool.completion',
          'assistant.delta',
          'assistant.message',
        ].includes(e.kind),
    );
  const detail = compacting
    ? `Compacting conversation…${compacting.elapsed ? ` ${compacting.elapsed}` : ''}`
    : latest?.kind === 'tool.invocation'
      ? `Using ${String(latest.data.tool ?? 'a tool')}`
      : latest?.kind === 'assistant.delta'
        ? 'Writing a response'
        : 'Working on your request';
  return (
    <div className="working-indicator" aria-label={`${harness} is working`}>
      <span className="working-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span>
        <strong role="status" aria-label={`${harness} is ${compacting ? 'compacting' : 'working'}`}>
          {harness} is {compacting ? 'compacting' : 'working'}
        </strong>
        <span className="working-detail">{detail}</span>
      </span>
      {active.length > 0 && (
        <div className="active-tools" aria-label="Current tool activity">
          {active.map((event) => {
            const seconds = Math.max(0, Math.floor((now - Date.parse(event.timestamp)) / 1000));
            const elapsed = `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
            const commandText = toolCommand(event);
            return (
              <section key={event.id} className="active-tool">
                <strong>
                  {String(event.data.tool ?? 'Tool')} · {elapsed}
                </strong>
                {commandText && <pre tabIndex={0}>{commandText}</pre>}
                <p>No tool result received yet.</p>
                {terminalOutput && (
                  <pre aria-label="Live terminal output" tabIndex={0}>
                    {terminalOutput}
                  </pre>
                )}
                {seconds >= 30 && !terminalOutput && (
                  <p className="tool-wait-note">
                    The tool may still be running or waiting for terminal input. Live terminal
                    output is not available here. You can stop the turn to regain control.
                  </p>
                )}
              </section>
            );
          })}
          {canStop && (
            <button disabled={stopping} onClick={stop}>
              {stopping ? 'Stopping…' : 'Stop current turn'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
function EventCard({ event, deliveryLabel }: { event: Event; deliveryLabel?: string }) {
  const data = event.data;
  const nativeText = String(data.text ?? '');
  const presentation =
    event.kind === 'user.message'
      ? presentUserMessage(nativeText, data.compactSummary === true)
      : { text: nativeText };
  const text = presentation.text;
  const [copyError, setCopyError] = useState('');
  const [copied, setCopied] = useState(false);
  if (event.kind === 'artifact.created')
    return (
      <article className="artifact-card" aria-label="Generated artifact">
        <h3>{String(data.title ?? 'Generated file')}</h3>
        {text && <Mark text={text} />}
        {typeof data.openui === 'string' && (
          <RichResponse source={data.openui} id={event.id} sessionId={event.sessionId} />
        )}
        {Array.isArray(data.nativeFiles) && <NativeMediaGallery event={event} />}
        <div className="artifact-files">
          {Array.isArray(data.attachments) &&
            (data.attachments as { id: string; name: string; mime?: string }[]).map((file) => (
              <SentAttachment artifact key={file.id} sessionId={event.sessionId} file={file} />
            ))}
        </div>
      </article>
    );
  if (presentation.activity) {
    const activity = presentation.activity;
    return (
      <details className="native-activity">
        <summary>
          <ChevronRight size={18} aria-hidden="true" />
          <span>
            <strong>{activity.title}</strong>
            <span className="native-activity-preview">{activity.summary}</span>
          </span>
        </summary>
        <div className="native-activity-body">
          <p>{activity.summary}</p>
          {activity.details.length > 0 && (
            <dl>
              {activity.details.map(({ label, value }) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </details>
    );
  }
  if (data.activityGroup) {
    const activities = data.activities as Event[];
    const calls = activities.filter((e) => e.kind === 'tool.invocation');
    const names = [...new Set(calls.map((e) => toolLabel(String(e.data.tool ?? 'Tool'))))];
    return (
      <>
        <details className="activity-group">
          <summary>
            <ChevronRight size={16} aria-hidden="true" />
            <span>
              {calls.length
                ? `${calls.length} ${calls.length === 1 ? 'action' : 'actions'}`
                : 'Agent activity'}
              {names.length ? ` · ${names.slice(0, 3).join(', ')}` : ''}
            </span>
          </summary>
          {activities.map((e) => (
            <EventCard key={e.id} event={e} />
          ))}
        </details>
        <ToolMediaStrip events={calls} />
      </>
    );
  }
  if (['user.message', 'assistant.message', 'assistant.delta'].includes(event.kind))
    return (
      <article
        className={`message ${event.kind === 'user.message' ? 'user-message' : 'assistant-message'}`}
      >
        <div className="message-author wb-msgmeta">
          <span
            className={`wb-avatar ${event.kind === 'user.message' ? '' : 'agent'}`}
            aria-hidden="true"
          >
            {event.kind === 'user.message' ? 'Y' : 'A'}
          </span>
          <strong>{event.kind === 'user.message' ? 'You' : 'Agent'}</strong>
          <time dateTime={event.timestamp}>
            {new Date(event.timestamp).toLocaleTimeString([], {
              hour: 'numeric',
              minute: '2-digit',
            })}
          </time>
          {event.kind === 'assistant.delta' && <span className="streaming-label">Writing…</span>}
        </div>
        <div className="message-content">
          {presentation.replies?.map((reply, index) => (
            <div className="reply-context" key={index}>
              <span>Replying to</span>
              <p>{reply.question}</p>
            </div>
          ))}
          {presentation.command && <div className="message-command">{presentation.command}</div>}
          <Mark text={text} event={event} />
          {Array.isArray(data.attachments) && (
            <div className="sent-attachments">
              {(data.attachments as { id: string; name: string; mime?: string }[]).map((file) => (
                <SentAttachment key={file.id} sessionId={event.sessionId} file={file} />
              ))}
            </div>
          )}
        </div>
        <div className="message-actions">
          <button
            type="button"
            aria-label="Copy message"
            onClick={() =>
              void navigator.clipboard
                .writeText([presentation.command, text].filter(Boolean).join('\n'))
                .then(() => {
                  setCopyError('');
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                })
                .catch(() => setCopyError('Copy unavailable. Select the message text to copy it.'))
            }
          >
            <Copy size={15} />
            {copied ? 'Copied' : 'Copy'}
          </button>
          {copyError && <span role="status">{copyError}</span>}
          {deliveryLabel && <span>{deliveryLabel}</span>}
        </div>
      </article>
    );
  if (event.kind.startsWith('tool.') || event.kind === 'file.change' || event.kind === 'diff')
    return (
      <div className="tool-wrap">
        <details className="tool-card">
          <summary>
            <span className="tool-icon" aria-hidden="true">
              {event.kind === 'tool.completion' ? <Check size={16} /> : <ChevronRight size={16} />}
            </span>
            <span>
              {String(
                data.tool ??
                  (event.kind === 'diff'
                    ? 'Review diff'
                    : event.kind === 'file.change'
                      ? 'File changes'
                      : 'Tool output'),
              )}
            </span>
            <span className="tool-state">{event.kind.split('.')[1]}</span>
          </summary>
          <pre>{text || JSON.stringify(data, null, 2)}</pre>
        </details>
      </div>
    );
  if (event.kind === 'reasoning.summary')
    return (
      <div className="tool-wrap">
        <details className="tool-card">
          <summary>Reasoning summary</summary>
          {presentation.replies?.map((reply, index) => (
            <div className="reply-context" key={index}>
              <span>Replying to</span>
              <p>{reply.question}</p>
            </div>
          ))}
          <Mark text={text} />
        </details>
      </div>
    );
  if (event.kind === 'plan')
    return (
      <div className="plan-card">
        <h3>Plan</h3>
        <Mark text={text} />
        <pre>{JSON.stringify(data.steps, null, 2)}</pre>
      </div>
    );
  return (
    <p className={`timeline-event ${event.kind === 'turn.failed' ? 'error' : ''}`}>
      <span aria-hidden="true" className="timeline-dot" />
      {text || event.kind.replaceAll('.', ' ')}
      {event.kind === 'turn.failed' && data.error ? `: ${JSON.stringify(data.error)}` : ''}
    </p>
  );
}
function InteractionCard({
  interaction: i,
  canRespond,
  idPrefix = '',
}: {
  interaction: Interaction;
  canRespond: boolean;
  idPrefix?: string;
}) {
  const query = useQueryClient();
  const [answer, setAnswer] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [multiple, setMultiple] = useState<string[]>([]);
  const questions = i.metadata.questions as
    | { id: string; question: string; options?: { label: string; description: string }[] }[]
    | undefined;
  const mutation = useMutation({
    mutationFn: (response: unknown) =>
      api(`/api/interactions/${i.id}/respond`, {
        method: 'POST',
        body: JSON.stringify({ response }),
      }),
    onSuccess: () => void query.invalidateQueries({ queryKey: ['detail', i.sessionId] }),
  });
  const active = canRespond && i.status === 'pending' && Date.parse(i.expiresAt) > Date.now();
  const approval = i.type.endsWith('approval');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const response = questions
      ? {
          answers: Object.fromEntries(
            questions.map((q) => [q.id, { answers: [answers[q.id] ?? ''] }]),
          ),
        }
      : i.type === 'multiple-choice'
        ? multiple
        : answer;
    mutation.mutate(response);
  };
  return (
    <section
      id={`${idPrefix}interaction-${i.id}`}
      className={`interaction-card ${!active ? 'inactive' : ''}`}
      aria-labelledby={`${idPrefix}question-${i.id}`}
    >
      <div className="interaction-label">
        <ShieldCheck size={18} aria-hidden="true" />
        {approval ? 'Permission request' : 'Your input is needed'}
        <span>{active ? 'Pending' : i.status}</span>
      </div>
      <h3 id={`${idPrefix}question-${i.id}`}>{i.prompt}</h3>
      {!!(i.metadata.input || i.metadata.command) && (
        <pre className="approval-preview">
          {typeof i.metadata.command === 'string'
            ? i.metadata.command
            : JSON.stringify(i.metadata.input, null, 2)}
        </pre>
      )}
      {i.route === 'dsh-native' || i.metadata.questionFormat === 'choice-batch' ? (
        <DshQuestions
          questions={i.metadata.dshQuestions as any}
          disabled={!active}
          submitting={mutation.isPending}
          submit={(response) => mutation.mutate(response)}
        />
      ) : approval ? (
        <div className="approval-actions">
          {i.choices.map((c) => (
            <button
              key={c.id}
              className={['allow', 'accept'].includes(c.id) ? 'primary' : 'secondary'}
              disabled={!active || mutation.isPending}
              onClick={() => mutation.mutate(c.id)}
            >
              {mutation.isPending ? 'Submitting…' : c.label}
            </button>
          ))}
        </div>
      ) : (
        <form onSubmit={submit}>
          {questions ? (
            questions.map((q) => (
              <fieldset key={q.id}>
                <legend>{q.question}</legend>
                {q.options?.map((o) => (
                  <label className="choice" key={o.label}>
                    <input
                      type="radio"
                      name={`${idPrefix}${i.id}-${q.id}`}
                      value={o.label}
                      checked={answers[q.id] === o.label}
                      disabled={!active}
                      onChange={() => setAnswers((old) => ({ ...old, [q.id]: o.label }))}
                    />
                    <span>
                      {o.label}
                      <small>{o.description}</small>
                    </span>
                  </label>
                ))}
                <label>
                  Response
                  <input
                    value={answers[q.id] ?? ''}
                    onChange={(e) => setAnswers((old) => ({ ...old, [q.id]: e.target.value }))}
                    required
                    disabled={!active}
                  />
                </label>
              </fieldset>
            ))
          ) : i.choices.length ? (
            <fieldset>
              <legend className="sr-only">Choose a response</legend>
              {i.choices.map((c) => (
                <label className="choice" key={c.id}>
                  <input
                    type={i.type === 'multiple-choice' ? 'checkbox' : 'radio'}
                    name={`${idPrefix}${i.id}`}
                    checked={
                      i.type === 'multiple-choice' ? multiple.includes(c.id) : answer === c.id
                    }
                    onChange={() =>
                      i.type === 'multiple-choice'
                        ? setMultiple((old) =>
                            old.includes(c.id) ? old.filter((v) => v !== c.id) : [...old, c.id],
                          )
                        : setAnswer(c.id)
                    }
                    disabled={!active}
                  />
                  {c.label}
                </label>
              ))}
            </fieldset>
          ) : (
            <label>
              Your response
              <textarea
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
                required
                disabled={!active}
              />
            </label>
          )}
          <button
            className="primary"
            disabled={
              !active || mutation.isPending || (!questions && !answer && multiple.length === 0)
            }
          >
            {mutation.isPending ? 'Submitting…' : 'Send response'}
          </button>
        </form>
      )}
      {mutation.error && (
        <p className="error" role="alert">
          {mutation.error.message}
        </p>
      )}
      <p className="helper">
        {active
          ? 'This resolves this request only. It does not start another turn.'
          : 'This request is no longer available. Check the agent’s latest state.'}
      </p>
    </section>
  );
}
function QueueView({ session, tasks }: { session: SessionView; tasks: Task[] }) {
  const query = useQueryClient();
  const [editing, setEditing] = useState<Task>();
  const [prompt, setPrompt] = useState('');
  const mutation = useMutation({
    mutationFn: ({
      url,
      method = 'POST',
      body,
    }: {
      url: string;
      method?: string;
      body?: unknown;
    }) => api(url, { method, body: body === undefined ? undefined : JSON.stringify(body) }),
    onSuccess: () => {
      setEditing(undefined);
      void query.invalidateQueries({ queryKey: ['detail', session.id] });
    },
  });
  const base = `/api/sessions/${session.id}`;
  const pending = tasks.filter((t) => t.status === 'pending');
  const reorder = (id: string, direction: number) => {
    const ids = pending.map((t) => t.id);
    const index = ids.indexOf(id);
    const target = index + direction;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    mutation.mutate({ url: `${base}/queue`, body: { order: ids } });
  };
  return (
    <div className="page-content">
      <div className="section-intro">
        <div>
          <h3>Next in line</h3>
          <p>Tasks run one at a time after the agent is ready and pending requests are resolved.</p>
        </div>
        {session.capabilities.queueTask && (
          <button
            className="secondary"
            disabled={mutation.isPending}
            onClick={() =>
              mutation.mutate({ url: `${base}/queue`, body: { paused: !session.queuePaused } })
            }
          >
            {session.queuePaused ? <Play size={17} /> : <Pause size={17} />}{' '}
            {session.queuePaused ? 'Resume' : 'Pause'}
          </button>
        )}
      </div>
      {session.queuePaused && (
        <p className="connection-banner">Dispatch is paused. Pending work stays saved.</p>
      )}
      {tasks.length === 0 && (
        <Empty title="Nothing queued">
          Add an instruction from the conversation. It stays saved even if this device disconnects.
        </Empty>
      )}
      {tasks.map((t, index) => (
        <article className="task-card" key={t.id}>
          <div className="task-heading">
            <span className="task-number">{index + 1}</span>
            <span className={`task-status ${t.status}`}>{t.status}</span>
            <time>{when(t.createdAt)}</time>
          </div>
          <p>{t.prompt}</p>
          {t.error && <p className="error">{t.error}</p>}
          {t.status === 'pending' && session.capabilities.queueTask && (
            <div className="task-actions">
              <button
                onClick={() => {
                  setEditing(t);
                  setPrompt(t.prompt);
                }}
              >
                Edit
              </button>
              <IconButton
                label="Move task up"
                disabled={pending[0]?.id === t.id || mutation.isPending}
                onClick={() => reorder(t.id, -1)}
              >
                <ArrowUp size={18} />
              </IconButton>
              <IconButton
                label="Move task down"
                disabled={pending.at(-1)?.id === t.id || mutation.isPending}
                onClick={() => reorder(t.id, 1)}
              >
                <ArrowDown size={18} />
              </IconButton>
              <button
                className="danger-text"
                disabled={mutation.isPending}
                onClick={() => mutation.mutate({ url: `${base}/tasks/${t.id}`, method: 'DELETE' })}
              >
                Cancel task
              </button>
            </div>
          )}
        </article>
      ))}
      {mutation.error && (
        <p role="alert" className="error">
          {mutation.error.message}
        </p>
      )}
      {editing && (
        <Dialog title="Edit queued task" close={() => setEditing(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              mutation.mutate({
                url: `${base}/tasks/${editing.id}`,
                method: 'PATCH',
                body: { prompt },
              });
            }}
          >
            <label>
              Instruction
              <textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                rows={5}
                required
              />
            </label>
            <button className="primary" disabled={mutation.isPending}>
              Save task
            </button>
          </form>
        </Dialog>
      )}
    </div>
  );
}
function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={close} className="dialog">
      <header>
        <h2>{title}</h2>
        <IconButton label="Close dialog" onClick={close}>
          <X size={22} />
        </IconButton>
      </header>
      {children}
    </dialog>
  );
}
function SessionDetails({
  session: s,
  detail,
  connection,
  navigate,
  onContinue,
}: {
  session: SessionView;
  detail?: Detail;
  connection: string;
  navigate: (route: Route) => void;
  onContinue: () => void;
}) {
  const provider = useQuery<{ currentProvider?: string }>({
    queryKey: ['provider-swap', s.id],
    queryFn: () => api(`/api/sessions/${s.id}/provider-swap`),
  });
  const [swap, setSwap] = useState(false);
  const currentTask = detail?.plan?.steps.find((step) => step.status === 'in_progress');
  const pendingCount =
    detail?.interactions.filter(
      (i) => i.status === 'pending' && Date.parse(i.expiresAt) > Date.now(),
    ).length ?? 0;
  const mutation = useMutation({
    mutationFn: () =>
      api(`/api/sessions/${s.id}/interrupt`, {
        method: 'POST',
        body: JSON.stringify({ confirm: true }),
      }),
  });
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="page-content">
      <h3>{sessionLabel(s)}</h3>
      <section className="command-summary" aria-label="Session overview">
        <p>
          <strong>
            {connection === 'connected' && s.connected ? 'Connected' : 'Reconnecting'}
          </strong>{' '}
          · {agentLabel(s.harness)}
        </p>
        <p>
          {currentTask?.text ||
            (s.status === 'working' ? 'Agent is working' : 'Ready for your next instruction')}
        </p>
        <div className="command-actions">
          <button onClick={() => navigate({ session: s.id, view: 'queue' })}>
            Tasks & progress
          </button>
          <button onClick={() => navigate({ session: s.id, view: 'subagents' })}>
            Sub-agent conversations
          </button>
          {pendingCount > 0 && (
            <button
              onClick={() =>
                navigate({
                  session: s.id,
                  interaction: detail?.interactions.find((i) => i.status === 'pending')?.id,
                })
              }
            >
              {pendingCount} needs your answer
            </button>
          )}
          {s.canManage && (
            <button aria-expanded={swap} onClick={() => setSwap((v) => !v)}>
              Switch provider or harness
            </button>
          )}
          {['idle', 'done'].includes(s.status) && s.capabilities.queueTask && (
            <button onClick={onContinue}>Continue in chat</button>
          )}
        </div>
      </section>
      {swap && (
        // Inline, not a modal: details is already a pane, and stacked windows were the main complaint.
        <section className="details-inline" aria-label="Switch provider or harness">
          <h3>Switch provider or harness</h3>
          <ProviderSwap session={s} close={() => setSwap(false)} />
        </section>
      )}
      {isSaved(s) ? (
        <span className="saved-session-label">Saved session</span>
      ) : (
        <Status status={s.status} />
      )}
      {s.capabilities.changeModel && <SessionModel key={s.id} session={s} />}
      <SessionPermissions key={`${s.id}:permissions`} sessionId={s.id} />
      <SessionPermissions key={`${s.id}:mode`} sessionId={s.id} kind="mode" />
      <dl className="details-list">
        {[
          ['Agent', s.harness],
          ...(s.agentPreset ? [['Agent profile', s.agentPreset]] : []),
          ['Model', s.model],
          ['Provider', provider.data?.currentProvider],
          ['Host', s.hostId],
          ['Workspace', s.workspaceId],
          ['Working directory', s.cwd],
          ['Connection', s.connected ? 'Connected' : 'Disconnected'],
          [
            'Control mode',
            s.harness === 'dsh'
              ? 'Existing DSH web session'
              : s.ownership === 'gateway-native'
                ? 'Native bridge'
                : s.ownership === 'herdr-cli'
                  ? 'Existing Herdr session'
                  : 'Observation',
          ],
          ['Native session', s.nativeSessionId],
        ]
          // A blank field says nothing; leave it out instead of printing "not reported".
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
      </dl>
      {s.diagnostic && (
        <p className="diagnostic">
          <Info size={18} aria-hidden="true" />
          {s.diagnostic}
        </p>
      )}
      <h3>Available actions</h3>
      <ul className="capability-list">
        {Object.entries(s.capabilities)
          .filter(([, v]) => v)
          .map(([key]) => (
            <li key={key}>
              <Check size={17} aria-hidden="true" />
              {key.replace(/([A-Z])/g, ' $1').toLowerCase()}
            </li>
          ))}
      </ul>
      {s.capabilities.interruptTurn && (
        <button className="danger" onClick={() => setConfirm(true)}>
          Interrupt active turn
        </button>
      )}
      {confirm && (
        <Dialog title="Interrupt this turn?" close={() => setConfirm(false)}>
          <p>The agent will stop its current work. Pending queued tasks remain saved.</p>
          <button
            className="danger"
            disabled={mutation.isPending}
            onClick={() => mutation.mutate(undefined, { onSuccess: () => setConfirm(false) })}
          >
            Interrupt turn
          </button>
          {mutation.error && (
            <p className="error" role="alert">
              {mutation.error.message}
            </p>
          )}
        </Dialog>
      )}
    </div>
  );
}
function Attention({
  sessions,
  navigate,
}: {
  sessions: SessionView[];
  navigate: (route: Route) => void;
}) {
  return (
    <>
      <PageHeader title="Needs attention" back={() => navigate({})} />
      <div className="page-content">
        {sessions
          .filter((s) => s.pendingCount > 0)
          .map((s) => (
            <button
              key={s.id}
              className="attention-session"
              onClick={() => navigate({ session: s.id })}
            >
              <CircleHelp size={24} aria-hidden="true" />
              <span>
                <strong>{s.project}</strong>
                <small>
                  {s.pendingCount} request{s.pendingCount > 1 ? 's' : ''} waiting · {s.harness}
                </small>
              </span>
              <ChevronRight aria-hidden="true" />
            </button>
          ))}
        {!sessions.some((s) => s.pendingCount > 0) && (
          <Empty title="You’re all caught up">
            Questions and approvals appear here when an agent needs you.
          </Empty>
        )}
      </div>
    </>
  );
}
function SettingsView({ admin, back }: { admin: boolean; back: () => void }) {
  const query = useQueryClient();
  const hosts = useQuery({
    queryKey: ['hosts'],
    queryFn: () => api('/api/hosts'),
    refetchInterval: 5000,
  });
  const devices = useQuery({ queryKey: ['devices'], queryFn: () => api('/api/devices') });
  const sessions = useQuery<{ sessions: SessionView[] }>({
    queryKey: ['sessions'],
    queryFn: () => api('/api/sessions'),
  });
  const [pairing, setPairing] = useState('');
  const [notifications, setNotifications] = useState(
    localStorage.getItem('relay-notifications') === 'on',
  );
  const [theme, setTheme] = useState(localStorage.getItem('relay-theme') ?? 'workbench');
  const [accent, setAccent] = useState(localStorage.getItem('relay-accent') ?? 'teal');
  const [revoke, setRevoke] = useState<string>();
  const mutation = useMutation({
    mutationFn: ({ url, method, body }: { url: string; method: string; body?: unknown }) =>
      api(url, { method, body: body ? JSON.stringify(body) : undefined }),
    onSuccess: () => void query.invalidateQueries({ queryKey: ['devices'] }),
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('relay-theme', theme);
  }, [theme]);
  useEffect(() => {
    document.documentElement.dataset.accent = accent;
    localStorage.setItem('relay-accent', accent);
  }, [accent]);
  const enableNotifications = async () => {
    if (!('Notification' in window)) return;
    const permission = await Notification.requestPermission();
    const enabled = permission === 'granted';
    setNotifications(enabled);
    localStorage.setItem('relay-notifications', enabled ? 'on' : 'off');
  };
  return (
    <>
      <PageHeader title="Settings" back={back} />
      <div className="page-content settings-content">
        <section>
          <h3>Hosts & connection</h3>
          <p>Your gateway discovers existing Herdr sessions automatically.</p>
          {hosts.data?.hosts.map((h: any) => (
            <div className="host-row" key={h.id}>
              {h.connected ? (
                <Wifi size={20} aria-hidden="true" />
              ) : (
                <WifiOff size={20} aria-hidden="true" />
              )}
              <div>
                <strong>{h.name}</strong>
                <small>
                  {h.connected ? 'Connected' : 'Disconnected'}
                  {h.version ? ` · Herdr ${h.version}` : ''}
                </small>
                {h.diagnostic && <p className="error">{h.diagnostic}</p>}
              </div>
            </div>
          ))}
          <p className="helper">
            Hosts are configured on the gateway. Use your private HTTPS address when connecting from
            your phone.
          </p>
        </section>
        <section>
          <h3>Appearance</h3>
          <label>
            Theme
            <select aria-label="Theme" value={theme} onChange={(e) => setTheme(e.target.value)}>
              <option value="workbench">Workbench Dark</option>
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
              <option value="amoled">AMOLED black</option>
            </select>
          </label>
          <fieldset className="accent-picker">
            <legend>Color theme</legend>
            <div className="accent-options">
              {[
                ['teal', 'Relay teal', '#246b60'],
                ['blue', 'Ocean blue', '#1759a6'],
                ['violet', 'Soft violet', '#6542a6'],
                ['amber', 'Warm amber', '#8a4f00'],
              ].map(([value, label, color]) => (
                <button
                  key={value}
                  type="button"
                  className="accent-option"
                  aria-label={label}
                  aria-pressed={accent === value}
                  onClick={() => setAccent(value)}
                >
                  <span className="accent-swatch" style={{ background: color }} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </fieldset>
        </section>
        <ReadingPreferences />
        <InstallApp />
        <section>
          <h3>Notifications</h3>
          <p>Get a notification when an agent needs input, a task completes, or a session fails.</p>
          <button
            className="secondary"
            onClick={() =>
              notifications
                ? (setNotifications(false), localStorage.setItem('relay-notifications', 'off'))
                : void enableNotifications()
            }
          >
            {notifications ? 'Turn notifications off' : 'Enable browser notifications'}
          </button>
          <p className="helper">
            Available while Relay is open and your browser permits notifications. Closed-app push
            delivery is not implemented.
          </p>
        </section>
        <section>
          <h3>Devices & permissions</h3>
          {admin && (
            <button
              className="secondary"
              onClick={() =>
                mutation.mutate(
                  { url: '/api/devices/pairing', method: 'POST' },
                  { onSuccess: (data) => setPairing(data.key) },
                )
              }
            >
              Create pairing key
            </button>
          )}
          {pairing && (
            <div className="pair-key">
              <p>One use. Expires in 5 minutes.</p>
              <input aria-label="New device pairing key" value={pairing} readOnly />
              <button
                onClick={() => {
                  void navigator.clipboard.writeText(pairing);
                }}
              >
                Copy key
              </button>
            </div>
          )}
          {devices.data?.devices.map((d: any) => (
            <div className="device-row" key={d.id}>
              <div>
                <strong>{d.name}</strong>
                <small>
                  {d.revoked ? 'Revoked' : d.admin ? 'Administrator' : 'Registered device'}
                </small>
                {admin &&
                  !d.admin &&
                  !d.revoked &&
                  sessions.data?.sessions.map((s) => (
                    <label className="grant-row" key={s.id}>
                      {s.project}
                      <select
                        aria-label={`Permission for ${d.name} on ${s.project}`}
                        value={
                          devices.data.grants?.find(
                            (g: any) => g.device_id === d.id && g.session_id === s.id,
                          )?.control === 1
                            ? 'control'
                            : devices.data.grants?.some(
                                  (g: any) => g.device_id === d.id && g.session_id === s.id,
                                )
                              ? 'read'
                              : 'none'
                        }
                        onChange={(e) => {
                          if (e.target.value !== 'none')
                            mutation.mutate({
                              url: `/api/devices/${d.id}/grants/${s.id}`,
                              method: 'PUT',
                              body: { control: e.target.value === 'control' },
                            });
                        }}
                      >
                        <option value="none" disabled>
                          No access
                        </option>
                        <option value="read">Read only</option>
                        <option value="control">Read & control</option>
                      </select>
                    </label>
                  ))}
              </div>
              {!d.revoked && (
                <button className="danger-text" onClick={() => setRevoke(d.id)}>
                  Revoke
                </button>
              )}
            </div>
          ))}
        </section>
        {mutation.error && (
          <p className="error" role="alert">
            {mutation.error.message}
          </p>
        )}
        <button
          className="secondary"
          onClick={() =>
            void api('/api/auth/logout', { method: 'POST' }).then(() => location.reload())
          }
        >
          Sign out
        </button>
        {revoke && (
          <Dialog title="Revoke this device?" close={() => setRevoke(undefined)}>
            <p>This device will lose access immediately.</p>
            <button
              className="danger"
              onClick={() =>
                mutation.mutate(
                  { url: `/api/devices/${revoke}`, method: 'DELETE' },
                  { onSuccess: () => setRevoke(undefined) },
                )
              }
            >
              Revoke device
            </button>
          </Dialog>
        )}
      </div>
    </>
  );
}
