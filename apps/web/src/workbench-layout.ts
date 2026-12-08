// Workbench layout persistence: one localStorage key, read once at start-up,
// written on change. Invalid or missing values fall back to defaults silently.
export type TerminalPlacement = 'bottom' | 'right';
export type TerminalState = 'normal' | 'minimized' | 'maximized';
export type WorkbenchLayout = {
  terminal: { placement: TerminalPlacement; state: TerminalState; height: number; width: number };
  side: number;
  dockCollapsed: boolean;
  tabOrder: string[];
};

const KEY = 'relay.workbench.layout';
export const LAYOUT_DEFAULTS: WorkbenchLayout = {
  terminal: { placement: 'bottom', state: 'normal', height: 260, width: 360 },
  side: 252,
  dockCollapsed: false,
  tabOrder: [],
};

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;
const number = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
const flag = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);
const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').slice(0, 60) : [];

function sanitize(value: unknown): WorkbenchLayout {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const terminal =
    record.terminal && typeof record.terminal === 'object'
      ? (record.terminal as Record<string, unknown>)
      : {};
  return {
    terminal: {
      placement: oneOf(terminal.placement, ['bottom', 'right'] as const, LAYOUT_DEFAULTS.terminal.placement),
      state: oneOf(terminal.state, ['normal', 'minimized', 'maximized'] as const, LAYOUT_DEFAULTS.terminal.state),
      height: number(terminal.height, 160, 800, LAYOUT_DEFAULTS.terminal.height),
      width: number(terminal.width, 280, 900, LAYOUT_DEFAULTS.terminal.width),
    },
    side: number(record.side, 180, 480, LAYOUT_DEFAULTS.side),
    dockCollapsed: flag(record.dockCollapsed, LAYOUT_DEFAULTS.dockCollapsed),
    tabOrder: strings(record.tabOrder),
  };
}

let cache: WorkbenchLayout | null = null;
export function loadLayout(): WorkbenchLayout {
  if (!cache) {
    try {
      cache = sanitize(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
    } catch {
      cache = { ...LAYOUT_DEFAULTS, terminal: { ...LAYOUT_DEFAULTS.terminal }, tabOrder: [] };
    }
  }
  return cache;
}
export function updateLayout(patch: Partial<WorkbenchLayout>) {
  const current = loadLayout();
  cache = {
    ...current,
    ...patch,
    terminal: { ...current.terminal, ...(patch.terminal ?? {}) },
  };
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    /* Storage unavailable; keep the in-memory layout. */
  }
}