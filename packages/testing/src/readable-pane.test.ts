import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eventually } from './helpers.ts';
import { HerdrClient, sessionFromAgent } from '../../herdr/src/index.ts';
import { hasTerminal } from '../../protocol/src/index.ts';
import { holdReadablePane } from '../../../apps/gateway/src/readable-pane.ts';

const client = (rows: number | undefined, terminal = 'term') =>
  ({
    path: '/unused.sock',
    request: async () => ({
      pane: { terminal_id: terminal, ...(rows ? { scroll: { viewport_rows: rows } } : {}) },
    }),
  }) as any;

test('a pane too short for a startup menu is held at a readable size, then released', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'relay-readable-'));
  try {
    const log = path.join(dir, 'log');
    const binary = path.join(dir, 'herdr');
    await writeFile(
      binary,
      `#!/bin/sh\necho "$@" >> ${log}\necho '{"type":"terminal.frame"}'\nread line; echo "$line" >> ${log}\n`,
    );
    await chmod(binary, 0o755);
    const release = await holdReadablePane(client(2), 'pane', 'term', { binary });
    const calls = async () => (await readFile(log, 'utf8')).trim().split('\n');
    assert.deepEqual(await calls(), ['terminal session control term --cols 100 --rows 40']);
    release();
    release();
    await eventually(async () => (await calls())[1] === '{"type":"terminal.release"}');

    // Normal panes, unknown sizes and a pane that is no longer ours are left alone.
    for (const other of [client(40), client(undefined), client(2, 'replaced')])
      (await holdReadablePane(other, 'pane', 'term', { binary }))();
    assert.equal((await calls()).length, 2);
    // Not being able to resize never fails the launch.
    (await holdReadablePane(client(2), 'pane', 'term', { binary: path.join(dir, 'none') }))();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an agent stopped at a startup question can be bound and answered until its session appears', async () => {
  const agent: any = {
    terminal_id: 'term',
    pane_id: 'pane',
    workspace_id: 'w',
    agent: 'claude',
    agent_status: 'blocked',
    cwd: '/projects/example',
  };
  const session = sessionFromAgent('fred', agent, 'Example');
  assert.equal(hasTerminal(session), true);
  assert.equal(hasTerminal({ ownership: 'observed', nativeSessionId: 'child' }), false);
  const bind = (now: any) =>
    HerdrClient.prototype.assertBinding.call(
      { request: async () => ({ agent: now }) } as any,
      session,
    );
  await bind(agent);
  await assert.rejects(bind({ ...agent, terminal_id: 'other' }), /owner changed/);
  await assert.rejects(
    bind({
      ...agent,
      agent_session: { agent: 'claude', source: 'herdr:claude', value: 'real', kind: 'id' },
    }),
    /owner changed/,
  );
});
