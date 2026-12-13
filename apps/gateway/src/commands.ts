import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Runtime } from './runtime.ts';
import { CodexDaemon } from '../../../packages/adapters/src/codex-daemon.ts';

export const commandInput = z.object({
  requestId: z.uuid(),
  generation: z.string(),
  line: z
    .string()
    .trim()
    .max(4096)
    // eslint-disable-next-line no-control-regex -- reject terminal control characters
    .regex(/^\/[a-zA-Z][\w:-]*(?:[ \n\t][^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*)?$/),
});
const screens: Record<string, string> = {
  help: 'help',
  model: 'details',
  permissions: 'details',
  permission: 'details',
  approvals: 'details',
  status: 'details',
  tasks: 'tasks',
  agents: 'subagents',
};
export const compactNowInput = z.object({ requestId: z.uuid(), generation: z.string() });
/** A stable child request ID per step, so a retried Compact-now never repeats a step. */
const stepId = (requestId: string, step: string) => {
  const h = createHash('sha256').update(`${requestId}:${step}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
/**
 * Text in a CLI agent's input box (Claude Code `❯`, Codex `›`), up to the box's bottom rule.
 * Undefined when no input box is visible, so callers never send keys blindly.
 */
export function cliInputText(screen: string): string | undefined {
  const lines = screen.split('\n');
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--)
    if (/^\s*[❯›](\s|$)/.test(lines[i])) {
      start = i;
      break;
    }
  if (start < 0) return undefined;
  const text = [lines[start].replace(/^\s*[❯›]\s?/, '')];
  for (let i = start + 1; i < lines.length && !/^\s*─{3,}/.test(lines[i]); i++) text.push(lines[i]);
  return text.join('\n').trim();
}
/** Native command routing is separate from ordinary messages and the follow-up queue. */
export class SessionCommands {
  constructor(private runtime: Runtime) {
    runtime.store.db.exec(`CREATE TABLE IF NOT EXISTS command_receipts (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, device_id TEXT NOT NULL,
      hash TEXT NOT NULL, generation TEXT NOT NULL, result TEXT)`);
  }
  catalog(id: string) {
    const s = this.runtime.store.session(id);
    const adapter = this.runtime.adapters.get(id);
    const names = ['help', 'model', 'permissions', 'status', 'tasks', 'agents'];
    if (adapter?.goal) names.splice(3, 0, 'goal');
    if (adapter?.mode || s.ownership === 'herdr-cli' || s.harness === 'dsh')
      names.push('plan', 'compact');
    if (s.capabilities.interruptTurn || s.capabilities.sendEscape) names.push('stop', 'esc');
    return names.map((name) => ({ name }));
  }
  /**
   * Compact now: stop the running turn (native interrupt, else Escape), wait until the native
   * session reports idle, then run /compact. Each step keeps its own idempotent receipt.
   */
  async compactNow(
    id: string,
    deviceId: string,
    input: unknown,
    wait = (ms: number) => new Promise((r) => setTimeout(r, ms)),
    timeoutMs = 30000,
  ) {
    const value = compactNowInput.parse(input);
    if (!this.catalog(id).some((c) => c.name === 'compact'))
      throw new Error('This session does not support /compact.');
    const s = this.runtime.store.session(id);
    if (s.generation !== value.generation)
      throw new Error('Session owner changed. Refresh before sending a command.');
    const adapter = this.runtime.adapters.get(id);
    const state = await adapter?.turnState?.(s);
    let stopped = false;
    if (state === 'working' || state === 'blocked') {
      const stop =
        s.capabilities.interruptTurn && adapter?.interrupt
          ? '/stop'
          : s.capabilities.sendEscape
            ? '/esc'
            : undefined;
      if (!stop) throw new Error('This session cannot stop its current turn.');
      await this.run(id, deviceId, {
        requestId: stepId(value.requestId, 'stop'),
        generation: value.generation,
        line: stop,
      });
      stopped = true;
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const now = await adapter?.turnState?.(this.runtime.store.session(id));
        if (now === 'idle' || now === 'done') break;
        if (Date.now() > deadline)
          throw new Error('The turn did not stop within 30 seconds, so /compact was not sent.');
        await wait(500);
      }
    }
    // Claude Code puts a prompt interrupted before any reply back into its input box; typing
    // /compact after it would send both as one message. Clear only text the stop restored.
    const client = this.runtime.clients.get(s.hostId);
    if (s.ownership === 'herdr-cli' && client) {
      const input = async () => {
        const { read } = await client.request('pane.read', {
          pane_id: s.paneId,
          source: 'visible',
          lines: 60,
        });
        return cliInputText(String(read?.text ?? ''));
      };
      let pending = await input();
      if (pending && !stopped)
        throw new Error(
          'The terminal input box has unsent text. Clear it in the terminal, then press Compact again.',
        );
      for (let attempt = 0; pending && attempt < 40; attempt++) {
        await client.request('agent.send_keys', {
          target: s.paneId,
          keys: ['ctrl+u', 'backspace'],
        });
        await wait(150);
        pending = await input();
      }
      if (pending)
        throw new Error('Could not clear the interrupted prompt, so /compact was not sent.');
    }
    const result = await this.run(id, deviceId, {
      requestId: stepId(value.requestId, 'compact'),
      generation: value.generation,
      line: '/compact',
    });
    return {
      ...result,
      message: stopped
        ? 'Turn stopped. Compacting the context now.'
        : 'Compacting the context now.',
    };
  }
  async run(id: string, deviceId: string, input: unknown) {
    const value = commandInput.parse(input);
    const { runtime } = this;
    const s = runtime.store.session(id);
    if (s.generation !== value.generation)
      throw new Error('Session owner changed. Refresh before sending a command.');
    if (!s.capabilities.sendMessage && !s.capabilities.steerActiveTurn)
      throw new Error('This conversation is read-only.');
    await runtime.assertBinding(s);
    const hash = createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const prior = runtime.store.db
      .prepare('SELECT * FROM command_receipts WHERE id=?')
      .get(value.requestId);
    if (prior) {
      if (prior.session_id !== id || prior.device_id !== deviceId || prior.hash !== hash)
        throw new Error('Command request identity conflicts with an earlier request.');
      if (prior.result) return JSON.parse(String(prior.result));
      throw new Error('Command delivery is uncertain. It will not be automatically repeated.');
    }
    const [, name, argument = ''] = /^\/([\w:-]+)(?:\s+([\s\S]*))?$/.exec(value.line)!;
    const args = argument.trim() ? argument.trim().split(/\s+/) : [];
    const adapter = runtime.adapters.get(id);
    const nativeGoal =
      s.harness === 'codex' && adapter?.goal && adapter?.setGoal && name === 'goal';
    const claudeGoal = s.harness === 'claude' && name === 'goal';
    if (claudeGoal && ['pause', 'resume'].includes(argument))
      throw new Error(
        'Claude Code goals support /goal <condition> and /goal clear. Pause/Resume are not Claude goal commands.',
      );
    if (
      (nativeGoal && (!args.length || ['status', 'edit'].includes(argument))) ||
      (claudeGoal && adapter?.goal && !args.length)
    )
      return {
        mode: 'command',
        action: 'tasks',
        message:
          argument === 'edit'
            ? 'Use /goal followed by the revised objective to update your goal.'
            : 'Opened current goal.',
      };
    if (/[\n\r\t]/.test(value.line) && !nativeGoal)
      throw new Error('This native slash command must be a single line.');
    if (claudeGoal && argument.length > 4000)
      throw new Error('Claude Code goal conditions are limited to 4000 characters.');
    if (!args.length && screens[name])
      return { mode: 'command', action: screens[name], message: 'Opened session controls.' };
    const client = runtime.clients.get(s.hostId);
    const terminalEscape = name === 'esc' && client && s.ownership === 'herdr-cli';
    const state = terminalEscape ? undefined : await adapter?.turnState?.(s);
    const cancel = ['stop', 'cancel', 'esc', 'ctrl-c'].includes(name);
    if (cancel && args.length) throw new Error('Control shortcuts do not accept arguments.');
    if (
      cancel &&
      !(terminalEscape && s.capabilities.sendEscape) &&
      (!s.capabilities.interruptTurn || !adapter?.interrupt)
    )
      throw new Error('This session does not support native interruption.');
    if (
      !cancel &&
      !(nativeGoal && argument === 'pause') &&
      (state === 'blocked' ||
        runtime.store
          .interactions(id)
          .some((i) => ['pending', 'responding', 'answered', 'uncertain'].includes(i.status)))
    )
      throw new Error('Answer or dismiss the pending question before running a command.');
    const plan =
      name === 'plan' && (!args.length || ['on', 'off', 'default', 'plan'].includes(argument))
        ? await adapter?.mode?.(s)
        : undefined;
    const setting =
      ['model', 'permissions', 'permission', 'approvals'].includes(name) && args.length;
    const nativeSetting =
      setting &&
      (name === 'model'
        ? !!adapter?.models && !!adapter?.setModel
        : !!adapter?.permissions && !!adapter?.setPermissions);
    const nativePlan = !!(plan?.supported && adapter?.setMode);
    if (
      !cancel &&
      !nativeGoal &&
      !claudeGoal &&
      !nativeSetting &&
      !nativePlan &&
      !['idle', 'done'].includes(state ?? '')
    )
      throw new Error('Stop the current turn before running a native slash command.');
    if (nativePlan && args.length && !['on', 'off', 'default', 'plan'].includes(argument))
      throw new Error('Use /plan, /plan on or /plan off.');
    const host = s.harness === 'dsh' ? runtime.dshHosts.get(s.hostId) : undefined;
    const socket = runtime.config.codexDaemons.find((d) => d.hostId === s.hostId)?.socket;
    if (!cancel && !nativeGoal && !nativeSetting && !nativePlan && !host && !client)
      throw new Error('Native command transport unavailable.');
    if (
      !cancel &&
      !nativeGoal &&
      !nativeSetting &&
      !nativePlan &&
      !host &&
      !(s.harness === 'codex' && name === 'compact' && socket) &&
      s.ownership !== 'herdr-cli'
    )
      throw new Error('This session has no verified interactive CLI for native slash commands.');
    if (
      !cancel &&
      runtime.store.db
        .prepare(
          'SELECT id FROM command_receipts WHERE session_id=? AND generation=? AND result IS NULL LIMIT 1',
        )
        .get(id, s.generation)
    )
      throw new Error(
        'An earlier command is still unconfirmed. Inspect the native session before another command.',
      );
    const goalChange = !nativeGoal
      ? undefined
      : argument === 'clear'
        ? { clear: true }
        : argument === 'pause'
          ? { status: 'paused' as const }
          : argument === 'resume'
            ? { status: 'active' as const }
            : { objective: argument };
    if (nativeGoal) {
      const current = await adapter!.goal!(s);
      if (!current.supported) throw new Error(current.reason || 'Native goals are unavailable.');
      if (!goalChange?.objective && !current.goal)
        throw new Error('No goal is set. Use /goal followed by an objective.');
    }
    let settingWrite: (() => Promise<unknown>) | undefined;
    if (nativeSetting && name === 'model') {
      const catalog = await adapter!.models!(s);
      const matches = catalog.groups.flatMap((g) =>
        g.models
          .filter((m) => m.id === argument || `${g.id}/${m.id}` === argument)
          .map((m) => ({ provider: g.id, model: m.id })),
      );
      if (matches.length !== 1)
        throw new Error('Choose a model from this session’s model settings.');
      settingWrite = () => adapter!.setModel!(s, matches[0]);
    } else if (nativeSetting) {
      const settings = await adapter!.permissions!(s);
      const option = settings.options.find(
        (o) => o.value === argument || o.name.toLowerCase() === argument.toLowerCase(),
      );
      if (!option || !settings.current)
        throw new Error('Choose a permission mode from this session’s settings.');
      settingWrite = () => adapter!.setPermissions!(s, option.value, settings.current!);
    }
    const planTarget = ['off', 'default'].includes(argument) ? 'default' : 'plan';
    if (nativePlan && (!plan!.current || !plan!.options.some((o) => o.value === planTarget)))
      throw new Error('This native session does not offer the requested mode.');
    runtime.store.db
      .prepare('INSERT INTO command_receipts VALUES(?,?,?,?,?,NULL)')
      .run(value.requestId, id, deviceId, hash, s.generation);
    let message = 'Command submitted to the native harness.';
    if (nativeGoal) {
      await adapter!.setGoal!(s, goalChange!);
      message =
        argument === 'clear'
          ? 'Goal cleared.'
          : argument === 'pause'
            ? 'Goal paused.'
            : argument === 'resume'
              ? 'Goal resumed.'
              : 'Goal saved to the native session.';
    } else if (settingWrite) {
      await settingWrite();
      message = name === 'model' ? 'Native model changed.' : 'Native permission mode changed.';
    } else if (cancel) {
      if (terminalEscape) {
        await client.request('agent.send_keys', { target: s.paneId, keys: ['esc'] });
        message = 'Escape sent to the native harness.';
      } else {
        if (['working', 'blocked'].includes(state ?? '')) await adapter!.interrupt!(s);
        message = ['working', 'blocked'].includes(state ?? '')
          ? 'Current turn cancelled.'
          : 'No active turn.';
      }
    } else if (nativePlan) {
      if (plan!.current !== planTarget) await adapter!.setMode!(s, planTarget, plan!.current!);
      message = planTarget === 'plan' ? 'Plan mode enabled.' : 'Plan mode disabled.';
    } else if (host) {
      const result = z
        .object({ result: z.object({ kind: z.string(), text: z.string().optional() }) })
        .parse(
          await host.native.call('commands/execute', {
            agentId: s.nativeSessionId,
            line: value.line,
            submittedAttachments: [],
          }),
        );
      if (result.result.kind !== 'success')
        throw new Error(result.result.text || 'The native command was not accepted.');
      message = result.result.text || 'Native command completed.';
    } else if (s.harness === 'codex' && name === 'compact' && socket) {
      const native = new CodexDaemon(socket);
      try {
        await native.request('thread/compact/start', { threadId: s.nativeSessionId });
      } finally {
        native.close();
      }
      message = 'Native context compaction started.';
    } else {
      const result = await client!.request('agent.prompt', {
        target: s.paneId,
        text: value.line,
      });
      if (
        result.agent?.terminal_id !== s.terminalId ||
        result.agent?.agent_session?.value !== s.nativeSessionId
      )
        throw new Error('Native command acknowledgement belongs to a different owner.');
    }
    await runtime.assertBinding(s);
    const result = { mode: 'command', message, ...(nativeGoal ? { action: 'tasks' } : {}) };
    runtime.store.db
      .prepare('UPDATE command_receipts SET result=? WHERE id=?')
      .run(JSON.stringify(result), value.requestId);
    runtime.store.audit(deviceId, 'session.command', id, { name, requestId: value.requestId });
    return result;
  }
}
