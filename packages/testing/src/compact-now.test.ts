import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Session } from '@harnessrc/protocol';
import { fixture } from './helpers.ts';
import { SessionCommands } from '../../../apps/gateway/src/commands.ts';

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
      setTimeout(() => (state = 'idle'), 700);
    };
    f.gateway.runtime.assertBinding = async () => {};
    f.gateway.runtime.clients.get(s.hostId)!.request = async (method, params: any) => {
      if (method === 'agent.send_keys') {
        steps.push(`keys:${params.keys.join(',')}`);
        setTimeout(() => (state = 'idle'), 700);
        return {};
      }
      assert.equal(method, 'agent.prompt');
      assert.equal(state, 'idle', '/compact is only typed once the turn has stopped');
      steps.push(params.text);
      return { agent: { terminal_id: s.terminalId, agent_session: { value: s.nativeSessionId } } };
    };
    const body = { requestId: randomUUID(), generation: s.generation };
    const first = await app.inject({ method: 'POST', url, headers: f.headers, payload: body });
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().message, 'Turn stopped. Compacting the context now.');
    assert.equal(steps.length, 2);
    assert.match(steps[0], /^(interrupt|keys:esc)$/);
    assert.equal(steps[1], '/compact');
    // A retry of the same request replays receipts instead of stopping or compacting again.
    const again = await app.inject({ method: 'POST', url, headers: f.headers, payload: body });
    assert.equal(again.statusCode, 200, again.body);
    assert.equal(steps.length, 2);
    // Idle session: compacts straight away.
    const idle = await app.inject({
      method: 'POST',
      url,
      headers: f.headers,
      payload: { requestId: randomUUID(), generation: s.generation },
    });
    assert.equal(idle.json().message, 'Compacting the context now.');
    assert.deepEqual(steps.slice(2), ['/compact']);
    // Wrong generation is refused before anything is sent.
    const stale = await app.inject({
      method: 'POST',
      url,
      headers: f.headers,
      payload: { requestId: randomUUID(), generation: 'stale' },
    });
    assert.notEqual(stale.statusCode, 200);
    assert.equal(steps.length, 3);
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
