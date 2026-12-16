import type { ModelCatalog, ModelSelection, Session } from '@harnessrc/protocol';
import type { Runtime } from './runtime.ts';
import type { Launcher, LaunchProfile } from './launch.ts';
import { launchProfileId } from './provider-swap.ts';
import { cliInputText } from './commands.ts';
import { cleanScreen } from './terminal-prompt.ts';

/** Claude Code 2.1 `/effort` levels. */
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const ALIASES = ['opus', 'sonnet', 'haiku'];
const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,159}$/;

/** Lines in the screen that confirm a setting, counted so only a new confirmation passes. */
export const confirmations = (screen: string, kind: 'model' | 'effort') =>
  screen
    .split('\n')
    .filter((l) =>
      kind === 'model'
        ? /\bSet model to\b/.test(l)
        : /\b(?:Set effort level to|Effort level set to)\b/.test(l),
    ).length;

/**
 * Live model and effort changes for Herdr-owned Claude Code sessions, typed as `/model` and
 * `/effort` into the idle CLI. A cfrproxy launch pins its model in a request header for the
 * life of the process, so `/model` would not change routing there: the catalog says so and
 * the client switches the model by resuming the conversation instead.
 */
export class ClaudeModels {
  private efforts = new Map<string, string>();
  constructor(
    private runtime: Runtime,
    private launcher: Launcher,
    private wait = (ms: number) => new Promise((r) => setTimeout(r, ms)),
  ) {}
  private profile(s: Session): LaunchProfile | undefined {
    const id = launchProfileId(this.runtime.store, s);
    try {
      return id ? this.launcher.profile(id) : undefined;
    } catch {
      return undefined;
    }
  }
  /** cfrproxy launches pin the model with X-CFR-Model (see Launcher.launchEnvironment). */
  pinned(s: Session) {
    return this.profile(s)?.provider.toLowerCase() === 'cfrproxy';
  }
  async models(s: Session): Promise<ModelCatalog> {
    const profile = this.profile(s);
    const pinned = profile?.provider.toLowerCase() === 'cfrproxy';
    const provider = profile?.provider ?? 'claude';
    const listed = profile ? await this.launcher.models(profile) : [];
    const ids = [...new Set([...(s.model ? [s.model] : []), ...listed.map((m) => m.id)])];
    if (!profile) for (const a of ALIASES) if (!ids.includes(a)) ids.push(a);
    const current: ModelSelection = {
      provider,
      model: s.model ?? ids[0] ?? 'default',
      ...(this.efforts.get(this.key(s)) ? { reasoningEffort: this.efforts.get(this.key(s)) } : {}),
    };
    return {
      current,
      default: current,
      restartProfile: pinned ? profile.id : undefined,
      reason: pinned
        ? 'Effort changes apply live. cfrproxy pins the model for the running process, so a model change resumes this conversation in a new Claude Code process.'
        : undefined,
      groups: [
        {
          id: provider,
          name: profile?.label ?? 'Claude Code',
          models: ids.map((id) => ({
            id,
            name: listed.find((m) => m.id === id)?.name ?? id,
            reasoningEfforts: CLAUDE_EFFORTS,
          })),
        },
      ],
    };
  }
  private key(s: Session) {
    return `${s.id}:${s.terminalId}`;
  }
  async setModel(s: Session, selection: ModelSelection): Promise<ModelCatalog> {
    const catalog = await this.models(s);
    const group = catalog.groups.find((g) => g.id === selection.provider);
    if (!group?.models.some((m) => m.id === selection.model) || !MODEL_ID.test(selection.model))
      throw new Error('Choose a model from this session’s model list.');
    const effort = selection.reasoningEffort;
    if (effort && !CLAUDE_EFFORTS.includes(effort))
      throw new Error(`Effort must be one of ${CLAUDE_EFFORTS.join(', ')}.`);
    const modelChange = selection.model !== catalog.current?.model;
    const effortChange = !!effort && effort !== catalog.current?.reasoningEffort;
    if (modelChange && catalog.restartProfile)
      throw new Error(
        'This session runs through cfrproxy, which pins its model. Use Switch model to resume the conversation on the new model.',
      );
    if (!modelChange && !effortChange) return catalog;
    const client = this.runtime.clients.get(s.hostId);
    if (!client || s.ownership !== 'herdr-cli')
      throw new Error('Native model control unavailable.');
    await this.runtime.assertBinding(s);
    const state = await this.runtime.adapters.get(s.id)?.turnState?.(s);
    if (!['idle', 'done'].includes(state ?? ''))
      throw new Error('Claude Code is busy. Change the model or effort when this turn finishes.');
    if (
      this.runtime.store
        .interactions(s.id)
        .some((i) => ['pending', 'responding', 'answered', 'uncertain'].includes(i.status))
    )
      throw new Error('Answer the pending question before changing the model or effort.');
    const screen = async () => {
      const { read } = await client.request('pane.read', {
        pane_id: s.paneId,
        source: 'visible',
        lines: 80,
      });
      return cleanScreen(String(read?.text ?? ''));
    };
    const apply = async (kind: 'model' | 'effort', line: string) => {
      const before = await screen();
      const input = cliInputText(before);
      if (input === undefined)
        throw new Error('Claude Code is not showing its input box. Open the Agent pane to check.');
      if (input) throw new Error('The terminal input box has unsent text. Clear it first.');
      const seen = confirmations(before, kind);
      const result = await client.request('agent.prompt', { target: s.paneId, text: line });
      if (
        result.agent?.terminal_id !== s.terminalId ||
        result.agent?.agent_session?.value !== s.nativeSessionId
      )
        throw new Error('Native session changed while sending the command.');
      for (let i = 0; i < 20; i++) {
        await this.wait(250);
        if (confirmations(await screen(), kind) > seen) return;
      }
      throw new Error(
        `Sent ${line}, but Claude Code did not confirm it. Check the Agent pane before retrying.`,
      );
    };
    if (modelChange) await apply('model', `/model ${selection.model}`);
    if (effortChange) {
      await apply('effort', `/effort ${effort}`);
      this.efforts.set(this.key(s), effort!);
    }
    return {
      ...catalog,
      current: {
        provider: group.id,
        model: selection.model,
        ...(this.efforts.get(this.key(s))
          ? { reasoningEffort: this.efforts.get(this.key(s)) }
          : {}),
      },
    };
  }
}
