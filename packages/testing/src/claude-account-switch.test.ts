import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  isClaudeAccountSwitch,
  acceptClaudeAccountSwitch,
  reportClaudeCopy,
} from '../../../apps/gateway/src/claude-account-switch.ts';
import { harnessReady } from '../../../apps/gateway/src/start-harness.ts';

const screen = (cursorOnCopy = false) =>
  [
    ' This session belongs to another account',
    ' Started as API key (ANTHROPIC_AUTH_TOKEN)',
    '',
    `${cursorOnCopy ? '  ' : '❯ '}Exit Claude Code`,
    `${cursorOnCopy ? '❯ ' : '  '}Copy to person@example.com (Person) and`,
    '   continue',
    '',
    ' enter to confirm · esc to exit',
  ].join('\n');

test('detects the Claude account question and which option the cursor is on', () => {
  assert.equal(isClaudeAccountSwitch(screen()), 'exit');
  assert.equal(isClaudeAccountSwitch(screen(true)), 'copy');
  assert.equal(isClaudeAccountSwitch(screen().replace('❯', '›')), 'exit');
  assert.equal(isClaudeAccountSwitch(screen().replace('❯ ', '  ')), undefined);
  assert.equal(isClaudeAccountSwitch('❯ Exit Claude Code\nenter to confirm'), undefined);
  assert.equal(isClaudeAccountSwitch('────\n❯\n────'), undefined);
});

test('the account question is never reported as a ready prompt', async () => {
  const agent = { agent: 'claude', agent_status: 'idle', interactive_ready: true, pane_id: 'p' };
  const c = { request: async () => ({ read: { text: screen() } }) };
  assert.equal(await harnessReady(c as any, agent), false);
});

function client(text: string, agent: any) {
  const calls: any[] = [];
  return {
    calls,
    request: async (method: string, params: any) => {
      calls.push({ method, params });
      if (method === 'agent.get') return { agent };
      if (method === 'pane.read') return { read: { text } };
      return {};
    },
  };
}

test('accepting the copy sends only fixed keys to the exact owner', async () => {
  const owner = { terminal_id: 't', name: 'relay-x', agent: 'claude' };
  // Keys act on the menu: Down moves to Copy, Enter there closes it.
  const live = (onCopy: boolean) => {
    const keys: string[] = [];
    let text = screen(onCopy);
    const base = client(text, owner);
    return {
      keys,
      request: async (method: string, params: any) => {
        if (method === 'pane.read') return { read: { text } };
        if (method === 'agent.send_keys') {
          assert.equal(params.target, 'p');
          keys.push(...params.keys);
          text = params.keys[0] === 'down' ? screen(true) : '❯ ';
        }
        return (base as any).request(method, params);
      },
    };
  };
  for (const [onCopy, keys] of [
    [false, ['down', 'enter']],
    [true, ['enter']],
  ] as const) {
    const menu = live(onCopy);
    assert.equal(await acceptClaudeAccountSwitch(menu as any, 'p', 't', 'relay-x'), true);
    assert.deepEqual(menu.keys, keys);
  }
  let c;
  for (const other of [
    { ...owner, terminal_id: 'u' },
    { ...owner, name: 'someone-else' },
    { ...owner, agent: 'codex' },
  ]) {
    c = client(screen(), other);
    assert.equal(await acceptClaudeAccountSwitch(c as any, 'p', 't', 'relay-x'), false);
    assert.ok(!c.calls.some((x) => x.method === 'agent.send_keys'));
  }
  c = client('────\n❯\n────', owner);
  assert.equal(await acceptClaudeAccountSwitch(c as any, 'p', 't', 'relay-x'), false);
  assert.ok(!c.calls.some((x) => x.method === 'agent.send_keys'));
});

test('reports the copied conversation ID only when Claude names the old one', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-copy-'));
  const from = '11111111-1111-4111-8111-111111111111';
  const to = '22222222-2222-4222-8222-222222222222';
  const cwd = '/work/my.project';
  await fs.mkdir(path.join(home, '.claude/sessions'), { recursive: true });
  const write = (live: any) =>
    fs.writeFile(path.join(home, '.claude/sessions/42.json'), JSON.stringify(live));
  const run = (
    agent: any = { terminal_id: 't', agent: 'claude', agent_session: { value: from } },
  ) => {
    const calls: any[] = [];
    const c = {
      request: async (method: string, params: any) => {
        calls.push({ method, params });
        if (method === 'pane.process_info')
          return { process_info: { shell_pid: 10, foreground_process_group_id: 42 } };
        if (method === 'agent.get') return { agent };
        return {};
      },
    };
    return { calls, done: reportClaudeCopy(c as any, 'p', 't', from, cwd, home) };
  };
  const good = { pid: 42, cwd, sessionId: to, formerNames: [{ name: 'x', sessionId: from }] };

  await write(good);
  let r = run();
  assert.equal(await r.done, to);
  const report = r.calls.find((x) => x.method === 'pane.report_agent_session');
  assert.equal(report.params.agent_session_id, to);
  assert.equal(report.params.pane_id, 'p');
  assert.equal(
    report.params.agent_session_path,
    path.join(home, '.claude/projects/-work-my-project', `${to}.jsonl`),
  );

  r = run({ terminal_id: 't', agent: 'claude', agent_session: { value: to } });
  assert.equal(await r.done, to);
  assert.ok(!r.calls.some((x) => x.method === 'pane.report_agent_session'));

  for (const bad of [
    { ...good, formerNames: [] },
    { ...good, cwd: '/elsewhere' },
    { ...good, pid: 43 },
    { ...good, sessionId: from },
    { ...good, sessionId: 'not-a-uuid' },
  ]) {
    await write(bad);
    r = run();
    assert.equal(await r.done, undefined);
    assert.ok(!r.calls.some((x) => x.method === 'pane.report_agent_session'));
  }
  await write(good);
  r = run({ terminal_id: 'other', agent: 'claude' });
  assert.equal(await r.done, undefined);
  await fs.rm(home, { recursive: true });
});
