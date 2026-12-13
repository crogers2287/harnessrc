import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SubagentReader } from '../../adapters/src/subagents.ts';
import { describeToolCall, teammateMessages } from '../../adapters/src/subagent-metadata.ts';
import { fixture } from './helpers.ts';

const line = (record: unknown) => JSON.stringify(record) + '\n';
const assistant = (at: string, content: unknown[], stop = 'tool_use') =>
  line({
    uuid: `a-${at}`,
    type: 'assistant',
    timestamp: at,
    message: { model: 'pool-model', stop_reason: stop, content },
  });
const userText = (at: string, content: string) =>
  line({ type: 'user', timestamp: at, message: { role: 'user', content } });

test('agent teams: teammates, workflow agents, last actions, stops and the message feed', async () => {
  const f = await fixture({ startRuntime: false });
  const root = await mkdtemp(path.join(os.tmpdir(), 'relay-agent-teams-'));
  try {
    const parent = {
      ...f.session,
      harness: 'claude' as const,
      nativeSessionId: 'lead',
      nativeSessionKind: 'id' as const,
    };
    // Lead: messages counter, then stops it by its team name.
    await writeFile(
      path.join(root, 'lead.jsonl'),
      assistant('2026-12-13T10:00:00Z', [
        {
          type: 'tool_use',
          name: 'SendMessage',
          input: { to: 'counter', summary: 'Start counting', message: 'Count to 20.' },
        },
      ]) +
        userText(
          '2026-12-13T10:00:30Z',
          '<teammate-message teammate_id="counter" color="blue" summary="Counting done">\nDone.\n</teammate-message>\n' +
            '<teammate-message teammate_id="counter" color="blue">\n{"type":"idle_notification","from":"counter"}\n</teammate-message>',
        ) +
        assistant('2026-12-13T10:01:00Z', [
          { type: 'tool_use', name: 'TaskStop', input: { task_id: 'counter' } },
        ]),
    );
    const dir = path.join(root, 'lead', 'subagents');
    await mkdir(path.join(dir, 'workflows', 'wf_run-1'), { recursive: true });
    await mkdir(path.join(root, 'lead', 'workflows'), { recursive: true });
    // Teammate: received the lead's message, ran a command, answered the lead, then was stopped.
    await writeFile(
      path.join(dir, 'agent-acounter-1.jsonl'),
      userText(
        '2026-12-13T10:00:01Z',
        '<teammate-message teammate_id="team-lead" summary="Start counting &amp; report">\nCount to 20.\n</teammate-message>',
      ) +
        assistant('2026-12-13T10:00:10Z', [
          { type: 'tool_use', name: 'Bash', input: { command: 'seq 1 20 > count.txt' } },
        ]) +
        assistant('2026-12-13T10:00:29Z', [
          {
            type: 'tool_use',
            name: 'SendMessage',
            input: { to: 'team-lead', summary: 'Counting done', message: 'Done.' },
          },
        ]) +
        line({ type: 'api-request', timestamp: '2026-12-13T10:01:05Z', params: {} }),
    );
    await writeFile(
      path.join(dir, 'agent-acounter-1.meta.json'),
      JSON.stringify({
        name: 'counter',
        description: 'Counter writes count.txt',
        taskKind: 'in_process_teammate',
        teamName: 'session-lead',
        color: 'blue',
        model: 'pool-model',
      }),
    );
    // Workflow agent: named from the run state file, grouped by phase, still working.
    await writeFile(
      path.join(dir, 'workflows', 'wf_run-1', 'agent-abuild.jsonl'),
      assistant('2026-12-13T10:02:00Z', [
        {
          type: 'tool_use',
          id: 'toolu_1',
          name: 'Write',
          input: { file_path: '/work/parts/core.js' },
        },
        { type: 'text', text: 'Writing core.' },
      ]),
    );
    await writeFile(
      path.join(dir, 'workflows', 'wf_run-1', 'agent-abuild.meta.json'),
      JSON.stringify({ description: 'core', workflowPhase: 'Build', color: 'not a color' }),
    );
    await writeFile(
      path.join(root, 'lead', 'workflows', 'wf_run-1.json'),
      JSON.stringify({ workflowName: 'game-build', status: 'running' }),
    );
    // Symlinked run folders and invalid run names are never followed.
    await mkdir(path.join(root, 'elsewhere'), { recursive: true });
    await writeFile(path.join(root, 'elsewhere', 'agent-x.jsonl'), '{}\n');
    await symlink(path.join(root, 'elsewhere'), path.join(dir, 'workflows', 'wf_link'));
    await mkdir(path.join(dir, 'workflows', 'not-a-run'), { recursive: true });
    await writeFile(path.join(dir, 'workflows', 'not-a-run', 'agent-y.jsonl'), '{}\n');

    const reader = new SubagentReader({ claude: root, codex: root });
    const { subagents, messages } = await reader.catalog(parent);
    assert.equal(subagents.length, 2);
    const counter = subagents.find((a) => a.name === 'counter')!;
    assert.equal(counter.kind, 'teammate');
    assert.equal('sent' in counter || 'inbox' in counter || 'file' in counter, false);
    assert.equal(counter.group, 'session-lead');
    assert.equal(counter.color, 'blue');
    assert.equal(counter.status, 'ended', 'TaskStop by team name ends the teammate');
    assert.equal(counter.lastAction, 'Message → team-lead: Counting done');
    const build = subagents.find((a) => a.kind === 'workflow')!;
    assert.equal(build.name, 'core');
    assert.equal(build.groupLabel, 'game-build');
    assert.equal(build.phase, 'Build');
    assert.equal(build.color, undefined);
    assert.equal(build.status, 'working');
    assert.equal(build.lastAction, 'Write: /work/parts/core.js');
    assert.deepEqual(
      messages.map((m) => `${m.from}>${m.to}:${m.summary}`),
      [
        'team-lead>counter:Start counting',
        'team-lead>counter:Start counting & report',
        'counter>team-lead:Counting done',
      ],
      'sent and received copies collapse; idle notifications are dropped',
    );
    // Workflow agents open like any other sub-agent conversation.
    const convo = await reader.conversation(parent, build.id, 100, 100);
    assert.ok(convo.events.length >= 1);
  } finally {
    await f.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('agent team parsing helpers bound and sanitise their input', () => {
  assert.equal(describeToolCall('Bash', { command: 'x'.repeat(500) })!.length, 160);
  assert.equal(describeToolCall('bad name!', {}), undefined);
  assert.equal(describeToolCall('Read', {}), 'Read');
  assert.equal(
    describeToolCall('SendMessage', { to: 'checker', message: { type: 'shutdown_request' } }),
    'Message → checker: shutdown request',
  );
  const parsed = teammateMessages(
    '<teammate-message teammate_id="a b" summary="x">y</teammate-message>' +
      '<teammate-message teammate_id="poet">\nfirst line\nsecond\n</teammate-message>' +
      '<teammate-message teammate_id="lead">{"type":"shutdown_request"}</teammate-message>',
    '2026-12-13T00:00:00.000Z',
  );
  assert.deepEqual(
    parsed.map((m) => `${m.from}:${m.summary}`),
    ['poet:first line', 'lead:shutdown request'],
  );
});
