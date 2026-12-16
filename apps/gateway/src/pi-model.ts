import fs from 'node:fs';
import path from 'node:path';
import type { ModelCatalog, ModelSelection, Session } from '@harnessrc/protocol';
import type { Runtime } from './runtime.ts';
import { cleanScreen } from './terminal-prompt.ts';

/** Pi's thinking levels for a reasoning model (`/thinking <level>`). */
export const PI_THINKING = ['off', 'minimal', 'low', 'medium', 'high'];
const REF = /^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,200}$/;

/** Text in Pi's editor: the lines between the last two `───` rules; undefined when not shown. */
export function piInputText(screen: string): string | undefined {
  const lines = screen.split('\n');
  const rules: number[] = [];
  for (let i = lines.length - 1; i >= 0 && rules.length < 2; i--)
    if (/^\s*─{3,}/.test(lines[i])) rules.unshift(i);
  if (rules.length < 2) return undefined;
  return lines
    .slice(rules[0] + 1, rules[1])
    .join('\n')
    .trim();
}

/** Status lines Pi prints after `/model` or `/thinking`, counted so only a new one passes. */
export const piConfirmations = (screen: string, line: string) =>
  screen.split('\n').filter((l) => l.trim() === line).length;

type PiSettings = { enabledModels?: string[] };
type PiModelsFile = {
  providers?: Record<string, { models?: { id: string; name?: string; reasoning?: boolean }[] }>;
};
const readJson = <T>(file: string): T | undefined => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
};

/**
 * Live model and thinking changes for Herdr-owned Pi (Agampo) sessions, typed as
 * `/model <provider>/<id>` and `/thinking <level>` into the idle CLI. Pi only accepts an exact
 * reference from its scoped `enabledModels` (otherwise it opens a picker), so the catalog is
 * that list. The current model and level come from the session's own JSONL.
 */
export class PiModels {
  private root: string;
  constructor(
    private runtime: Runtime,
    sessionsRoot: string,
    private wait = (ms: number) => new Promise((r) => setTimeout(r, ms)),
  ) {
    this.root = sessionsRoot;
  }
  /** The session's transcript, only when it sits inside the configured Pi sessions root. */
  private transcript(s: Session) {
    if (s.nativeSessionKind !== 'path') return undefined;
    try {
      const root = fs.realpathSync(this.root);
      const file = fs.realpathSync(s.nativeSessionId);
      return file.startsWith(root + path.sep) && file.endsWith('.jsonl')
        ? { root, file }
        : undefined;
    } catch {
      return undefined;
    }
  }
  private state(file: string) {
    let model: { provider: string; model: string } | undefined;
    let thinking: string | undefined;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.includes('_change"')) continue;
      try {
        const e = JSON.parse(line);
        if (e.type === 'model_change' && e.provider && e.modelId)
          model = { provider: String(e.provider), model: String(e.modelId) };
        else if (e.type === 'thinking_level_change' && e.thinkingLevel)
          thinking = String(e.thinkingLevel);
      } catch {
        // partial line while Pi is writing
      }
    }
    return { model, thinking };
  }
  async models(s: Session): Promise<ModelCatalog> {
    const t = this.transcript(s);
    if (!t) throw new Error('Pi transcript is not available for model changes.');
    const agentDir = path.dirname(t.root);
    const settings = readJson<PiSettings>(path.join(agentDir, 'settings.json')) ?? {};
    const file = readJson<PiModelsFile>(path.join(agentDir, 'models.json')) ?? {};
    const known = new Map<string, { name?: string; reasoning?: boolean }>();
    for (const [p, v] of Object.entries(file.providers ?? {}))
      for (const m of v.models ?? []) known.set(`${p}/${m.id}`, m);
    const refs = settings.enabledModels?.length ? settings.enabledModels : [...known.keys()];
    const { model, thinking } = this.state(t.file);
    const groups = new Map<string, ModelCatalog['groups'][number]>();
    const add = (provider: string, id: string) => {
      const group = groups.get(provider) ?? { id: provider, name: provider, models: [] };
      if (group.models.some((m) => m.id === id)) return;
      const info = known.get(`${provider}/${id}`);
      group.models.push({
        id,
        name: info?.name ?? id,
        reasoningEfforts: info?.reasoning === false ? undefined : PI_THINKING,
      });
      groups.set(provider, group);
    };
    for (const ref of refs) {
      const slash = ref.indexOf('/');
      if (slash > 0 && REF.test(ref)) add(ref.slice(0, slash), ref.slice(slash + 1));
    }
    if (model) add(model.provider, model.model);
    const current: ModelSelection | undefined = model && {
      ...model,
      ...(thinking ? { reasoningEffort: thinking } : {}),
    };
    return {
      groups: [...groups.values()],
      current,
      default: current ?? { provider: '', model: '' },
    };
  }
  async setModel(s: Session, selection: ModelSelection): Promise<ModelCatalog> {
    const catalog = await this.models(s);
    const option = catalog.groups
      .find((g) => g.id === selection.provider)
      ?.models.find((m) => m.id === selection.model);
    const ref = `${selection.provider}/${selection.model}`;
    if (!option || !REF.test(ref))
      throw new Error('Choose a model from this session’s model list.');
    const effort = selection.reasoningEffort;
    if (effort && !option.reasoningEfforts?.includes(effort))
      throw new Error(`Thinking must be one of ${(option.reasoningEfforts ?? []).join(', ')}.`);
    const modelChange =
      selection.provider !== catalog.current?.provider ||
      selection.model !== catalog.current?.model;
    const effortChange = !!effort && effort !== catalog.current?.reasoningEffort;
    if (!modelChange && !effortChange) return catalog;
    const client = this.runtime.clients.get(s.hostId);
    if (!client || s.ownership !== 'herdr-cli')
      throw new Error('Native model control unavailable.');
    await this.runtime.assertBinding(s);
    const state = await this.runtime.adapters.get(s.id)?.turnState?.(s);
    if (!['idle', 'done'].includes(state ?? ''))
      throw new Error('Pi is busy. Change the model or thinking when this turn finishes.');
    const screen = async () => {
      const { read } = await client.request('pane.read', {
        pane_id: s.paneId,
        source: 'visible',
        lines: 80,
      });
      return cleanScreen(String(read?.text ?? ''));
    };
    const apply = async (line: string, confirm: string) => {
      const before = await screen();
      const input = piInputText(before);
      if (input === undefined)
        throw new Error('Pi is not showing its input box. Open the Agent pane to check.');
      if (input) throw new Error('The terminal input box has unsent text. Clear it first.');
      const seen = piConfirmations(before, confirm);
      const result = await client.request('agent.prompt', { target: s.paneId, text: line });
      if (result.agent?.terminal_id !== s.terminalId)
        throw new Error('Native session changed while sending the command.');
      for (let i = 0; i < 20; i++) {
        await this.wait(250);
        if (piConfirmations(await screen(), confirm) > seen) return;
      }
      throw new Error(
        `Sent ${line}, but Pi did not confirm it. Check the Agent pane before retrying.`,
      );
    };
    if (modelChange) await apply(`/model ${ref}`, `Model: ${selection.model}`);
    if (effortChange) await apply(`/thinking ${effort}`, `Thinking level: ${effort}`);
    const after = await this.models(s).catch(() => catalog);
    // Pi may write the change entries lazily; the screen already confirmed both.
    return {
      ...after,
      current: {
        provider: selection.provider,
        model: selection.model,
        ...((effort ?? after.current?.reasoningEffort)
          ? { reasoningEffort: effort ?? after.current?.reasoningEffort }
          : {}),
      },
    };
  }
}
