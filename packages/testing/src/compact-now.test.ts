import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Session } from '@harnessrc/protocol';
import { fixture } from './helpers.ts';
import { SessionCommands, cliInputText } from '../../../apps/gateway/src/commands.ts';

test('Compact now stops a running turn, waits for idle, then sends /compact once', async () => {
  const f = await fixture({ harness: 'claude', startRuntime: false });
  try {
    const s = f.session;
    await writeFile(path.join(f.dir, `${s.nativeSessionId}.jsonl`), '');
    await f.gateway.runtime.refresh('test');
    const { app } = f.gateway;
    const url = `/api/sessions/${s.id}/compact-now`;
    const adapter = f.gateway.runtime.adapters.get(s.id)!;
    let state: Session['status'] = 'working';
    adapter.turnState = async () => state;
    const steps: string[] = [];
    adapter.interrupt = async () => {
      steps.push('interrupt');
      setTimeout(() => {
        state = 'idle';
        input = 'Run the long task';
      }, 700);
    };
    f.gateway.runtime.assertBinding = async () => {};
    // After the stop, Claude Code restores the interrupted prompt into its input box.
    let input = '';
    const screen = () => `✻ Interrupted\n─────\n❯ ${input}\n─────\n  model | 12% used`;
    f.gateway.runtime.clients.get(s.hostId)!.request = async (method, params: any) => {
      if (method === 'pane.read') return { read: { text: screen() } };
      if (method === 'agent.send_keys') {
        steps.push(`keys:${params.keys.join(',')}`);
        if (params.keys[0] === 'ctrl+u') input = '';
        else
          setTimeout(() => {
            state = 'idle';
            input = 'Run the long task';
          }, 700);
        return {};
      }
      assert.equal(method, 'agent.prompt');
      assert.equal(state, 'idle', '/compact is only typed once the turn has stopped');
      assert.equal(input, '', '/compact is only typed into an empty input box');
      steps.push(params.text);
      return { agent: { terminal_id: s.terminalId, agent_session: { value: s.nativeSessionId } } };
    };
    const body = { requestId: randomUUID(), generation: s.generation };
    const first = await app.inject({ method: 'POST', url, headers: f.headers, payload: body });
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().message, 'Turn stopped. Compacting the context now.');
    assert.equal(steps.length, 3);
    assert.match(steps[0], /^(interrupt|keys:esc)$/);
    assert.equal(steps[1], 'keys:ctrl+u,backspace');
    assert.equal(steps[2], '/compact');
    // A retry of the same request replays receipts instead of stopping or compacting again.
    const again = await app.inject({ method: 'POST', url, headers: f.headers, payload: body });
    assert.equal(again.statusCode, 200, again.body);
    assert.equal(steps.length, 3);
    // Idle session: compacts straight away.
    const idle = await app.inject({
      method: 'POST',
      url,
      headers: f.headers,
      payload: { requestId: randomUUID(), generation: s.generation },
    });
    assert.equal(idle.json().message, 'Compacting the context now.');
    assert.deepEqual(steps.slice(3), ['/compact']);
    // Idle with the user's own unsent text in the terminal: refuse rather than erase it.
    input = 'my half-typed note';
    const busy = await app.inject({
      method: 'POST',
      url,
      headers: f.headers,
      payload: { requestId: randomUUID(), generation: s.generation },
    });
    assert.match(busy.json().error, /unsent text/);
    assert.equal(input, 'my half-typed note');
    assert.equal(steps.length, 4);
    input = '';
    // Wrong generation is refused before anything is sent.
    const stale = await app.inject({
      method: 'POST',
      url,
      headers: f.headers,
      payload: { requestId: randomUUID(), generation: 'stale' },
    });
    assert.notEqual(stale.statusCode, 200);
    assert.equal(steps.length, 4);
  } finally {
    await f.close();
  }
});

test('Compact now gives up without sending /compact when the turn never stops', async () => {
  const f = await fixture({ harness: 'claude', startRuntime: false });
  try {
    const s = f.session;
    await writeFile(path.join(f.dir, `${s.nativeSessionId}.jsonl`), '');
    await f.gateway.runtime.refresh('test');
    const adapter = f.gateway.runtime.adapters.get(s.id)!;
    adapter.turnState = async () => 'working';
    adapter.interrupt = async () => {};
    const typed: string[] = [];
    f.gateway.runtime.assertBinding = async () => {};
    f.gateway.runtime.clients.get(s.hostId)!.request = async (method, params: any) => {
      if (method === 'agent.prompt') typed.push(params.text);
      return {};
    };
    await assert.rejects(
      new SessionCommands(f.gateway.runtime).compactNow(
        s.id,
        'device',
        { requestId: randomUUID(), generation: s.generation },
        async () => {},
        0,
      ),
      /did not stop within 30 seconds/,
    );
    assert.deepEqual(typed, []);
  } finally {
    await f.close();
  }
});

test('CLI input box parsing: Claude and Codex prompts, multi-line, and no box', () => {
  assert.equal(cliInputText('out\n──────\n❯ \n──────\n status'), '');
  assert.equal(
    cliInputText('──────\n❯ first line\n  second line\n──────\n x'),
    'first line\n  second line',
  );
  assert.equal(cliInputText('› draft\n'), 'draft');
  assert.equal(cliInputText('plain shell $ ls'), undefined);
});
