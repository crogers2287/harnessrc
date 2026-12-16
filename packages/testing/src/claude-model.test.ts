import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Session } from '@harnessrc/protocol';
import { fixture } from './helpers.ts';
import { ClaudeModels, confirmations } from '../../../apps/gateway/src/claude-model.ts';
import type { Launcher } from '../../../apps/gateway/src/launch.ts';

async function claude() {
  const f = await fixture({ harness: 'claude', startRuntime: false });
  const s = f.session;
  await writeFile(path.join(f.dir, `${s.nativeSessionId}.jsonl`), '');
  await f.gateway.runtime.refresh('test');
  f.gateway.runtime.assertBinding = async () => {};
  const adapter = f.gateway.runtime.adapters.get(s.id)!;
  let state: Session['status'] = 'idle';
  adapter.turnState = async () => state;
  let input = '';
  const log: string[] = [];
  const typed: string[] = [];
  const screen = () => `${log.join('\n')}\n─────\n❯ ${input}\n─────\n  status`;
  f.gateway.runtime.clients.get(s.hostId)!.request = async (method, params: any) => {
    if (method === 'pane.read') return { read: { text: screen() } };
    assert.equal(method, 'agent.prompt');
    typed.push(params.text);
    const [, cmd, arg] = /^\/(\w+) (.+)$/.exec(params.text)!;
    log.push(cmd === 'model' ? `  ⎿  Set model to ${arg}` : `  ⎿  Set effort level to ${arg}`);
    return { agent: { terminal_id: s.terminalId, agent_session: { value: s.nativeSessionId } } };
  };
  return {
    f,
    s,
    typed,
    log,
    setState: (v: Session['status']) => (state = v),
    setInput: (v: string) => (input = v),
  };
}

test('confirmation lines are counted per setting kind', () => {
  const screen = '⎿ Set model to opus\n⎿ Set effort level to high\nEffort level set to auto';
  assert.equal(confirmations(screen, 'model'), 1);
  assert.equal(confirmations(screen, 'effort'), 2);
});

test('a Claude Code session changes model and effort live through /model and /effort', async () => {
  const { f, s, typed, setState, setInput } = await claude();
  try {
    assert.equal(f.gateway.runtime.store.session(s.id).capabilities.changeModel, true);
    const url = `/api/sessions/${s.id}/model`;
    const catalog = await f.gateway.app.inject({
      method: 'GET',
      url: `/api/sessions/${s.id}/models`,
      headers: f.headers,
    });
    assert.equal(catalog.statusCode, 200, catalog.body);
    const group = catalog.json().groups[0];
    assert.ok(group.models.some((m: any) => m.id === 'sonnet'));
    assert.deepEqual(group.models[0].reasoningEfforts, ['low', 'medium', 'high', 'xhigh', 'max']);
    assert.equal(catalog.json().restartProfile, undefined);

    const post = (payload: object) =>
      f.gateway.app.inject({ method: 'POST', url, headers: f.headers, payload });
    const ok = await post({ provider: group.id, model: 'sonnet', reasoningEffort: 'high' });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.deepEqual(typed, ['/model sonnet', '/effort high']);
    assert.equal(ok.json().current.model, 'sonnet');
    assert.equal(ok.json().current.reasoningEffort, 'high');
    assert.equal(f.gateway.runtime.store.session(s.id).model, 'sonnet');

    // Same settings again: nothing is typed.
    await post({ provider: group.id, model: 'sonnet', reasoningEffort: 'high' });
    assert.equal(typed.length, 2);
    // Unknown effort or a model outside the list is refused before typing.
    assert.equal(
      (await post({ provider: group.id, model: 'sonnet', reasoningEffort: 'turbo' })).statusCode >=
        400,
      true,
    );
    assert.equal((await post({ provider: group.id, model: 'rm -rf' })).statusCode >= 400, true);
    // Busy agent or unsent text in the input box: refused, nothing typed.
    setState('working');
    const busy = await post({ provider: group.id, model: 'opus' });
    assert.match(busy.json().error ?? busy.body, /busy/);
    setState('idle');
    setInput('half-typed');
    const dirty = await post({ provider: group.id, model: 'opus' });
    assert.match(dirty.json().error ?? dirty.body, /unsent text/);
    assert.equal(typed.length, 2);
  } finally {
    await f.close();
  }
});

test('a cfrproxy launch pins its model: effort is live, a model change asks for a resume', async () => {
  const { f, s, typed } = await claude();
  try {
    const profile = { id: 'fred-cfr', label: 'cfrproxy', provider: 'cfrproxy' };
    const launcher = {
      profile: (id: string) => {
        assert.equal(id, profile.id);
        return profile;
      },
      models: async () => [
        { id: 'fred/flash-next', name: 'fred/flash-next' },
        { id: 'codex/gpt-6.3-astra', name: 'codex/gpt-6.3-astra' },
      ],
    } as unknown as Launcher;
    const session = f.gateway.runtime.store.session(s.id);
    session.model = 'fred/flash-next';
    f.gateway.runtime.store.saveSession(session);
    f.gateway.runtime.store.db
      .prepare('INSERT INTO launches(id,body,receipt,created_at) VALUES(?,?,?,?)')
      .run(
        'launch-1',
        JSON.stringify({ profileId: profile.id }),
        JSON.stringify({
          status: 'started',
          terminalId: s.terminalId,
          nativeSessionId: s.nativeSessionId,
        }),
        Date.now(),
      );
    const models = new ClaudeModels(f.gateway.runtime, launcher, async () => {});
    const current = f.gateway.runtime.store.session(s.id);
    const catalog = await models.models(current);
    assert.equal(catalog.restartProfile, 'fred-cfr');
    assert.deepEqual(
      catalog.groups[0].models.map((m) => m.id),
      ['fred/flash-next', 'codex/gpt-6.3-astra'],
    );
    await assert.rejects(
      models.setModel(current, { provider: 'cfrproxy', model: 'codex/gpt-6.3-astra' }),
      /Switch model/,
    );
    assert.equal(typed.length, 0);
    const effort = await models.setModel(current, {
      provider: 'cfrproxy',
      model: 'fred/flash-next',
      reasoningEffort: 'max',
    });
    assert.deepEqual(typed, ['/effort max']);
    assert.equal(effort.current?.reasoningEffort, 'max');
  } finally {
    await f.close();
  }
});
