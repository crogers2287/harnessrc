import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, appendFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PiModels, piInputText } from '../../../apps/gateway/src/pi-model.ts';

const screenOf = (log: string[], input: string) =>
  `${log.join('\n')}\n─────────────\n${input}\n─────────────\n~/w (master)\n↑20k  randy/q4-a3b-pool • medium`;

test('Pi input box is the text between the last two rules', () => {
  assert.equal(piInputText(screenOf([], '')), '');
  assert.equal(piInputText(screenOf([], ' half typed')), 'half typed');
  assert.equal(piInputText('no editor here'), undefined);
});

async function pi() {
  const agent = await mkdtemp(path.join(os.tmpdir(), 'pi-agent-'));
  const root = path.join(agent, 'sessions');
  await mkdir(path.join(root, '--w--'), { recursive: true });
  const file = path.join(root, '--w--', '2026-12-16T05-47-05-606Z_01a2.jsonl');
  await writeFile(
    file,
    [
      { type: 'session', id: '01a2' },
      { type: 'model_change', provider: 'cfrproxy', modelId: 'randy/q4-a3b-pool' },
      { type: 'thinking_level_change', thinkingLevel: 'medium' },
    ]
      .map((e) => JSON.stringify(e))
      .join('\n') + '\n',
  );
  await writeFile(
    path.join(agent, 'settings.json'),
    JSON.stringify({ enabledModels: ['cfrproxy/randy/q4-a3b-pool', 'cfrproxy/codex/gpt-6-luna'] }),
  );
  await writeFile(
    path.join(agent, 'models.json'),
    JSON.stringify({
      providers: {
        cfrproxy: {
          models: [
            { id: 'randy/q4-a3b-pool', reasoning: true },
            { id: 'codex/gpt-6-luna', name: 'Luna', reasoning: true },
            { id: 'not-enabled', reasoning: true },
          ],
        },
      },
    }),
  );
  const s: any = {
    id: 's1',
    hostId: 'h',
    paneId: 'p1',
    terminalId: 't1',
    ownership: 'herdr-cli',
    nativeSessionKind: 'path',
    nativeSessionId: file,
  };
  let state = 'idle';
  let input = '';
  const log: string[] = [];
  const typed: string[] = [];
  const runtime: any = {
    assertBinding: async () => {},
    adapters: new Map([['s1', { turnState: async () => state }]]),
    clients: new Map([
      [
        'h',
        {
          request: async (method: string, params: any) => {
            if (method === 'pane.read') return { read: { text: screenOf(log, input) } };
            assert.equal(method, 'agent.prompt');
            typed.push(params.text);
            const [, cmd, arg] = /^\/(\w+) (.+)$/.exec(params.text)!;
            if (cmd === 'model') {
              const id = arg.slice(arg.indexOf('/') + 1);
              log.push(` Model: ${id}`);
              await appendFile(
                file,
                JSON.stringify({ type: 'model_change', provider: 'cfrproxy', modelId: id }) + '\n',
              );
            } else log.push(` Thinking level: ${arg}`);
            return { agent: { terminal_id: 't1' } };
          },
        },
      ],
    ]),
  };
  const models = new PiModels(runtime, root, async () => {});
  return {
    s,
    models,
    typed,
    setState: (v: string) => (state = v),
    setInput: (v: string) => (input = v),
  };
}

test('Pi catalog is the scoped enabledModels; current comes from the session JSONL', async () => {
  const { s, models } = await pi();
  const c = await models.models(s);
  assert.deepEqual(c.current, {
    provider: 'cfrproxy',
    model: 'randy/q4-a3b-pool',
    reasoningEffort: 'medium',
  });
  assert.deepEqual(
    c.groups.map((g) => [g.id, g.models.map((m) => m.id)]),
    [['cfrproxy', ['randy/q4-a3b-pool', 'codex/gpt-6-luna']]],
  );
  assert.equal(c.groups[0].models[1].name, 'Luna');
  assert.deepEqual(c.groups[0].models[0].reasoningEfforts, [
    'off',
    'minimal',
    'low',
    'medium',
    'high',
  ]);
});

test('Pi changes model and thinking live through /model and /thinking, with guards', async () => {
  const { s, models, typed, setState, setInput } = await pi();
  const after = await models.setModel(s, {
    provider: 'cfrproxy',
    model: 'codex/gpt-6-luna',
    reasoningEffort: 'high',
  });
  assert.deepEqual(typed, ['/model cfrproxy/codex/gpt-6-luna', '/thinking high']);
  assert.deepEqual(after.current, {
    provider: 'cfrproxy',
    model: 'codex/gpt-6-luna',
    reasoningEffort: 'high',
  });
  // Same model and level as recorded: nothing typed.
  await models.setModel(s, { provider: 'cfrproxy', model: 'codex/gpt-6-luna' });
  assert.equal(typed.length, 2);
  await assert.rejects(
    models.setModel(s, { provider: 'cfrproxy', model: 'not-enabled' }),
    /model list/,
  );
  await assert.rejects(
    models.setModel(s, { provider: 'cfrproxy', model: 'codex/gpt-6-luna', reasoningEffort: 'max' }),
    /Thinking must be one of/,
  );
  setState('working');
  await assert.rejects(
    models.setModel(s, { provider: 'cfrproxy', model: 'randy/q4-a3b-pool' }),
    /busy/,
  );
  setState('idle');
  setInput('draft');
  await assert.rejects(
    models.setModel(s, { provider: 'cfrproxy', model: 'randy/q4-a3b-pool' }),
    /unsent text/,
  );
  assert.equal(typed.length, 2);
});

test('Pi refuses a transcript outside the configured sessions root', async () => {
  const { s, models } = await pi();
  await assert.rejects(models.models({ ...s, nativeSessionId: '/etc/passwd' }), /not available/);
});
