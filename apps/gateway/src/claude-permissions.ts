import type { PermissionSettings, Session } from '@harnessrc/protocol';
import type { Runtime } from './runtime.ts';
import { cleanScreen } from './terminal-prompt.ts';

/**
 * Claude Code 2.1 permission modes, in the order Shift+Tab cycles them. Which modes are in a
 * session's cycle depends on how it was launched (bypass only with skip-permissions), so the
 * menu lists them all and a mode that never comes round is reported, not guessed.
 */
export const CLAUDE_MODES = [
  {
    value: 'manual',
    name: 'Manual',
    label: /\bmanual mode on\b/,
    description: 'Ask before edits and commands.',
  },
  {
    value: 'acceptEdits',
    name: 'Accept edits',
    label: /\baccept edits on\b/,
    description: 'Apply file edits without asking; still ask for commands.',
  },
  {
    value: 'plan',
    name: 'Plan',
    label: /\bplan mode on\b/,
    description: 'Read and plan only; no edits or commands.',
  },
  {
    value: 'auto',
    name: 'Auto',
    label: /\bauto mode on\b/,
    description: 'A safety classifier approves actions instead of asking.',
  },
  {
    value: 'bypassPermissions',
    name: 'Bypass permissions',
    label: /\bbypass permissions on\b/,
    description: 'Run everything without asking.',
  },
] as const;

/**
 * The mode Claude Code shows in its footer (`⏵⏵ auto mode on (shift+tab to cycle)`,
 * `⏸ plan mode on`). Only lines that start with Claude's own ⏵⏵/⏸ glyphs count, so a status
 * line plugin printing similar words is ignored. Manual mode can also show no indicator at all
 * in older builds; that reads as manual only when the input box is on screen.
 */
export function claudeMode(screen: string): string | undefined {
  const lines = screen.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!/^\s*(?:⏵⏵|⏸)\s/.test(lines[i])) continue;
    return CLAUDE_MODES.find((m) => m.label.test(lines[i]))?.value;
  }
  return undefined;
}

/** Live permission-mode changes for Herdr-owned Claude Code sessions, by cycling Shift+Tab. */
export class ClaudePermissions {
  constructor(
    private runtime: Runtime,
    private wait = (ms: number) => new Promise((r) => setTimeout(r, ms)),
  ) {}
  private client(s: Session) {
    const client = this.runtime.clients.get(s.hostId);
    if (!client || s.ownership !== 'herdr-cli' || !s.paneId)
      throw new Error('Native permission control unavailable.');
    return client;
  }
  private async screen(s: Session) {
    const { read } = await this.client(s).request('pane.read', {
      pane_id: s.paneId,
      source: 'visible',
      lines: 80,
    });
    return cleanScreen(String(read?.text ?? ''));
  }
  private settings(current: string | undefined): PermissionSettings {
    const mode = CLAUDE_MODES.find((m) => m.value === current);
    return {
      supported: !!mode,
      current: mode?.value,
      currentName: mode?.name,
      reason: mode
        ? undefined
        : 'Claude Code is not showing its permission mode. Open the Agent pane to check.',
      note: 'Changes apply right away. During a turn, a change that would pass through a looser mode has to wait until the turn ends. Bypass permissions is only offered by Claude Code when the session was started with it allowed.',
      options: CLAUDE_MODES.map(({ value, name, description }) => ({ value, name, description })),
    };
  }
  async permissions(s: Session): Promise<PermissionSettings> {
    this.client(s);
    return this.settings(claudeMode(await this.screen(s)));
  }
  async setPermissions(s: Session, value: string, expected: string) {
    const client = this.client(s);
    if (!CLAUDE_MODES.some((m) => m.value === value))
      throw Object.assign(new Error('Permission mode is not available.'), { statusCode: 400 });
    await this.runtime.assertBinding(s);
    if (
      this.runtime.store
        .interactions(s.id)
        .some((i) => ['pending', 'responding', 'answered', 'uncertain'].includes(i.status))
    )
      throw new Error('Answer the pending question before changing permissions.');
    const start = claudeMode(await this.screen(s));
    if (!start || start !== expected)
      throw Object.assign(
        new Error('Permissions changed. Reload the current settings before applying.'),
        { statusCode: 409 },
      );
    if (start === value) return this.settings(start);
    if (crossesLooserMode(start, value)) {
      const state = await this.runtime.adapters.get(s.id)?.turnState?.(s);
      if (!['idle', 'done'].includes(state ?? ''))
        throw new Error(
          'Claude Code reaches that mode by passing a looser one. Change it when this turn finishes.',
        );
    }
    const seen = [start];
    // One full cycle at most: five modes, so a target that has not come round in five presses
    // is not in this session's cycle, and five more lands back where it started.
    for (let press = 0; press < CLAUDE_MODES.length; press++) {
      await client.request('agent.send_keys', { target: s.paneId, keys: ['shift+tab'] });
      let now: string | undefined;
      for (let i = 0; i < 8 && (!now || now === seen.at(-1)); i++) {
        await this.wait(150);
        now = claudeMode(await this.screen(s));
      }
      if (!now || now === seen.at(-1))
        throw new Error(
          'Claude Code did not show a new permission mode. Check the Agent pane before retrying.',
        );
      if (now === value) return this.settings(now);
      if (now === start) break;
      seen.push(now);
    }
    const label = (v: string) => CLAUDE_MODES.find((m) => m.value === v)!.name;
    throw new Error(
      `${label(value)} is not available in this session (it offers ${seen.map(label).join(', ')}). It stays on ${label(start)}. Restart with new settings to launch it with that mode.`,
    );
  }
}

/** Shift+Tab order observed in Claude Code 2.1.345: bypass → auto → manual → accept edits → plan. */
export const CLAUDE_CYCLE = ['bypassPermissions', 'auto', 'manual', 'acceptEdits', 'plan'];
/** How much each mode allows, to judge whether a mid-turn cycle passes a looser mode. */
const RANK: Record<string, number> = {
  plan: 0,
  manual: 1,
  acceptEdits: 2,
  auto: 3,
  bypassPermissions: 4,
};
/** True when cycling from `from` to `to` passes a mode looser than both ends. */
export function crossesLooserMode(from: string, to: string) {
  const ceiling = Math.max(RANK[from] ?? 0, RANK[to] ?? 0);
  for (let i = CLAUDE_CYCLE.indexOf(from) + 1, n = 0; n < CLAUDE_CYCLE.length; i++, n++) {
    const mode = CLAUDE_CYCLE[i % CLAUDE_CYCLE.length];
    if (mode === to) return false;
    if ((RANK[mode] ?? 0) > ceiling) return true;
  }
  return false;
}
