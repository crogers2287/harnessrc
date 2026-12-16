import type { HerdrClient } from '@harnessrc/herdr';
import { HerdrError } from '@harnessrc/herdr';
import { isClaudeAccountSwitch } from './claude-account-switch.ts';

type Start = { name: string; kind: string; pane_id: string; args: string[]; timeout_ms: number };
const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

export class HarnessStartupBlocked extends Error {
  constructor() {
    super(
      "Claude is waiting at a Settings Warning. Fix invalid rules in the project's .claude settings, then continue or close that startup in Herdr before launching again.",
    );
  }
}

export function isClaudeSettingsWarning(screen: string) {
  const compact = screen.replace(/\s/g, '');
  return (
    compact.includes('SettingsWarning') &&
    compact.includes('1.Continue') &&
    compact.includes('2.FixwithClaude') &&
    compact.includes('3.Exitandfixmanually') &&
    compact.includes('Entertoconfirm')
  );
}

// Herdr agent.start only accepts canonical executables. CFR launches instead
// use the new pane's shell, then verify detection before assigning the name.
export async function startHarness(client: HerdrClient, provider: string, start: Start) {
  if (provider.toLowerCase() !== 'cfrproxy') return client.request('agent.start', start, 35000);
  const { process_info: p } = await client.request('pane.process_info', { pane_id: start.pane_id });
  if (
    !p?.shell_pid ||
    p.foreground_process_group_id !== p.shell_pid ||
    !p.foreground_processes?.length ||
    p.foreground_processes.some((v: any) => v.pid !== p.shell_pid)
  )
    throw new HerdrError('agent_pane_busy', 'New session shell is still initializing');
  const command = ['cfrproxy', start.kind, ...start.args].map(quote).join(' ');
  // One submission only. A timeout after this point is ambiguous, never retried.
  await client.request('pane.send_input', {
    pane_id: start.pane_id,
    text: command,
    keys: ['enter'],
  });
  const deadline = Date.now() + start.timeout_ms;
  while (Date.now() < deadline) {
    try {
      const { agent } = await client.request('agent.get', { target: start.pane_id });
      if (agent?.agent === start.kind) {
        await client.request('agent.rename', { target: start.pane_id, name: start.name });
        return;
      }
    } catch (e) {
      if (!(e instanceof HerdrError) || e.code !== 'agent_not_found') throw e;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('CFRproxy launch was not confirmed; check the session before retrying');
}

// Herdr's OSC detection can omit interactive_ready even when Claude or Codex has
// rendered its input prompt (Herdr 0.9.5 never sets it for Codex). Require both native identity
// and idle state, then check the actual bottom-of-screen prompt.
export async function harnessReady(client: HerdrClient, agent: any) {
  if (agent.agent === 'claude' && !agent.agent_session && agent.agent_status === 'blocked') {
    const { read } = await client.request('pane.read', {
      pane_id: agent.pane_id,
      source: 'visible',
    });
    // Report the bootstrap blocker without accepting settings, permissions or tool prompts.
    if (isClaudeSettingsWarning(read?.text ?? '')) throw new HarnessStartupBlocked();
  }
  if (agent.agent === 'claude' && agent.interactive_ready === true) {
    // Herdr reports the account-switch question as interactive-ready; it is not a prompt.
    const { read } = await client.request('pane.read', {
      pane_id: agent.pane_id,
      source: 'visible',
    });
    if (isClaudeAccountSwitch(read?.text ?? '')) return false;
  }
  if (agent.interactive_ready !== undefined) return agent.interactive_ready === true;
  if (
    !['claude', 'codex'].includes(agent.agent) ||
    !agent.agent_session?.value ||
    !['idle', 'done'].includes(agent.agent_status)
  )
    return false;
  const { read } = await client.request('pane.read', {
    pane_id: agent.pane_id,
    source: 'visible',
    lines: 12,
  });
  // Newer Claude builds fill the empty prompt with a dimmed `Try "…"` suggestion.
  // Codex shows `›` followed by a dimmed placeholder such as "Ask Codex to do anything".
  const prompt = agent.agent === 'codex' ? /^\s*›(?:\s|$)/m : /^\s*❯\s*(?:Try "[^"\n]*")?\s*$/m;
  if (!prompt.test(read?.text ?? '')) return false;
  const { agent: fresh } = await client.request('agent.get', { target: agent.pane_id });
  return (
    fresh.terminal_id === agent.terminal_id &&
    fresh.agent_session?.value === agent.agent_session.value &&
    ['idle', 'done'].includes(fresh.agent_status)
  );
}
