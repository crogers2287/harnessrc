import type { ReactNode } from 'react';
import type { SessionView } from '@harnessrc/protocol';
import {
  Archive,
  Bell,
  FileText,
  Folder,
  MessagesSquare,
  PanelLeft,
  PanelRight,
  Search,
  Settings,
  SquareTerminal,
} from 'lucide-react';
import { isSaved } from './session-filters.ts';
import { ProviderUsageButton } from './ProviderUsage.tsx';

/** Status dot tone shared by the explorer, tabs and headers. */
export function dotTone(session: Pick<SessionView, 'status' | 'pendingCount'>) {
  if (session.pendingCount > 0 || session.status === 'blocked') return 'wait';
  if (session.status === 'working') return 'run';
  if (session.status === 'offline' || session.status === 'ended') return 'fail';
  return 'idle';
}
export const projectName = (session: Pick<SessionView, 'cwd' | 'project'>) =>
  session.cwd?.split('/').filter(Boolean).at(-1) || session.project || 'No directory';

export type RailTarget = 'projects' | 'attention' | 'files' | 'terminal' | 'cleanup' | 'settings';

/** Approved Relay Workbench frame: titlebar, rail, explorer, editor column, dock, terminal, status bar. */
export function WorkbenchShell({
  mobile,
  sidebarHidden,
  toggleSidebar,
  openDrawer,
  openPalette,
  openCleanup,
  terminal,
  workbench,
  rail,
  explorer,
  dock,
  dockMode,
  terminalPanel,
  status,
  mainInert,
  children,
}: {
  mobile: boolean;
  sidebarHidden: boolean;
  toggleSidebar: () => void;
  openDrawer: () => void;
  openPalette: () => void;
  openCleanup: () => void;
  terminal?: { open: boolean; toggle: () => void };
  workbench?: { open: boolean; toggle: () => void };
  rail: { active: RailTarget; select: (target: RailTarget) => void; attention: number };
  explorer: ReactNode;
  dock?: ReactNode;
  dockMode: 'dock' | 'overlay';
  terminalPanel?: ReactNode;
  status: ReactNode;
  mainInert?: boolean;
  children: ReactNode;
}) {
  const railButton = (target: RailTarget, label: string, icon: ReactNode, badge?: number) => (
    <button
      type="button"
      className={rail.active === target ? 'active' : undefined}
      aria-label={label}
      title={label}
      aria-current={rail.active === target ? 'true' : undefined}
      onClick={() => rail.select(target)}
    >
      {icon}
      {!!badge && <span className="wb-rail-badge" aria-hidden="true" />}
    </button>
  );
  return (
    <div
      className={`wb ${dock ? (dockMode === 'dock' ? 'docked' : 'overlay') : ''} ${sidebarHidden && !mobile ? 'leftclosed' : ''}`}
    >
      <header className="wb-top">
        {mobile ? (
          <button type="button" className="wb-icon" aria-label="Open sessions" onClick={openDrawer}>
            <PanelLeft size={16} aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            className="wb-icon"
            aria-label="Toggle project tree"
            title="Toggle project tree (Ctrl+B)"
            aria-pressed={!sidebarHidden}
            onClick={toggleSidebar}
          >
            <PanelLeft size={16} aria-hidden="true" />
          </button>
        )}
        <div className="wb-brand">
          <MessagesSquare size={16} aria-hidden="true" /> Relay <small>WORKBENCH</small>
        </div>
        <span className="wb-divider" />
        <button
          type="button"
          className="wb-command"
          aria-label="Find a project, session or action"
          onClick={openPalette}
        >
          <Search size={14} aria-hidden="true" />
          <span className="wb-searchtext">Find a project, session or action</span>
          <span className="wb-spacer" />
          <kbd>Ctrl K</kbd>
        </button>
        <span className="wb-spacer" />
        <div className="wb-topright">
          <ProviderUsageButton />
          <button
            type="button"
            className="wb-cleanup-top"
            title="Workspace cleanup"
            onClick={openCleanup}
          >
            <Archive size={14} aria-hidden="true" /> Cleanup
          </button>
          {terminal && (
            <button
              type="button"
              title="Toggle terminal"
              aria-label="Terminal"
              aria-pressed={terminal.open}
              onClick={terminal.toggle}
            >
              <SquareTerminal size={14} aria-hidden="true" />
              <span className="wb-desktoponly"> Terminal</span>
            </button>
          )}
          {workbench && (
            <button
              type="button"
              className="wb-outline"
              title="Toggle workbench"
              aria-pressed={workbench.open}
              onClick={workbench.toggle}
            >
              <PanelRight size={14} aria-hidden="true" /> Workbench
            </button>
          )}
        </div>
      </header>
      <div className="wb-workspace">
        {explorer}
        <nav className="wb-rail" aria-label="Workbench areas">
          {railButton('projects', 'Projects', <Folder size={16} aria-hidden="true" />)}
          {railButton(
            'attention',
            'Needs attention',
            <Bell size={16} aria-hidden="true" />,
            rail.attention,
          )}
          {railButton('files', 'Files', <FileText size={16} aria-hidden="true" />)}
          {terminal &&
            railButton(
              'terminal',
              'Project terminal',
              <SquareTerminal size={16} aria-hidden="true" />,
            )}
          <span className="wb-spacer" />
          {railButton('cleanup', 'Workspace cleanup', <Archive size={16} aria-hidden="true" />)}
          {railButton('settings', 'Settings', <Settings size={16} aria-hidden="true" />)}
        </nav>
        <main className="wb-main" inert={mainInert}>
          {children}
        </main>
        {dock}
        {terminalPanel}
      </div>
      <footer className="wb-statusbar">{status}</footer>
    </div>
  );
}

/** Real connection state and per-host agent counts. */
export function WorkbenchStatus({
  connection,
  sessions,
  terminal,
}: {
  connection: 'connected' | 'reconnecting';
  sessions: SessionView[];
  terminal?: () => void;
}) {
  const hosts = new Map<string, number>();
  for (const s of sessions) if (!isSaved(s)) hosts.set(s.hostId, (hosts.get(s.hostId) ?? 0) + 1);
  const [first, ...others] = [...hosts.entries()].sort((a, b) => b[1] - a[1]);
  const agents = (n: number) => `${n} agent${n === 1 ? '' : 's'}`;
  return (
    <>
      <span className={connection === 'connected' ? 'wb-live' : 'wb-offline'}>
        ● {connection === 'connected' ? 'Connected' : 'Reconnecting'}
      </span>
      {first && (
        <span>
          {first[0]} · {agents(first[1])}
        </span>
      )}
      {others.map(([host, n]) => (
        <span key={host} className="wb-desktoponly">
          {host} · {agents(n)}
        </span>
      ))}
      <span className="wb-spacer" />
      {terminal && (
        <button type="button" className="wb-desktoponly" onClick={terminal}>
          Terminal Ctrl `
        </button>
      )}
      <span>Relay / workbench</span>
    </>
  );
}
