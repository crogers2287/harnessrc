import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SubagentReader } from '../../adapters/src/subagents.ts';
import { teamLedBy, teamMarker } from '../../adapters/src/claude-teams.ts';

const line = (record: unknown) => JSON.stringify(record) + '\n';
const LEAD = '54474e22-a677-4116-a3d3-1441df37b3b3';
const OTHER_LEAD = '99999999-a677-4116-a3d3-1441df37b3b3';
const ids = {
  alpha: 'aaaaaaaa-0000-4000-8000-000000000001',
  beta: 'bbbbbbbb-0000-4000-8000-000000000002',
  stranger: 'cccccccc-0000-4000-8000-000000000003',
  named: 'dddddddd-0000-4000-8000-000000000004',
};
const teammate = (team: string, agent: string, body: string) =>
  line({ type: 'agent-setting', agentSetting: 'claude' }) +
  line({ type: 'mode', mode: 'normal' }) +
  line({ parentUuid: null, teamName: team, agentName: agent, type: 'attachment' }) +
  body;
const assistant = (at: string, content: unknown[], stop = 'tool_use') =>
  line({
    uuid: `a-${at}`,
    type: 'assistant',
    timestamp: at,
    teamName: 'x',
    message: { model: 'pool-model', stop_reason: stop, content },
  });

test('pane teammates: listed under their lead by team marker, ended after approving shutdown', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'relay-pane-teams-'));
  const root = path.join(home, 'projects');
  const project = path.join(root, '-work-team');
  try {
    await mkdir(project, { recursive: true });
    await writeFile(
      path.join(project, `${LEAD}.jsonl`),
      line({ type: 'user', timestamp: '2026-12-14T02:00:00Z', message: { content: 'go' } }),
    );
    await writeFile(
      path.join(project, `${ids.alpha}.jsonl`),
      teammate(
        `session-${LEAD.slice(0, 8)}`,
        'alpha',
        assistant(
          '2026-12-14T02:00:30Z',
          [{ type: 'text', text: 'Starting my task.' }],
          'end_turn',
        ) +
          assistant('2026-12-14T02:01:00Z', [
            { type: 'tool_use', name: 'Bash', input: { command: 'sleep 60' } },
          ]),
      ),
    );
    await writeFile(
      path.join(project, `${ids.beta}.jsonl`),
      teammate(
        `session-${LEAD.slice(0, 8)}`,
        'beta',
        assistant('2026-12-14T02:02:00Z', [
          {
            type: 'tool_use',
            name: 'SendMessage',
            input: {
              to: 'team-lead',
              message: { type: 'shutdown_response', approve: true, request_id: 'r1' },
            },
          },
        ]),
      ),
    );
    // Another lead's teammate in the same folder must not be listed.
    await writeFile(
      path.join(project, `${ids.stranger}.jsonl`),
      teammate(`session-${OTHER_LEAD.slice(0, 8)}`, 'stranger', ''),
    );
    // A named team: its config names the lead.
    await mkdir(path.join(home, 'teams', 'cug'), { recursive: true });
    await writeFile(
      path.join(home, 'teams', 'cug', 'config.json'),
      JSON.stringify({ name: 'cug', leadSessionId: LEAD, members: [] }),
    );
    await writeFile(path.join(project, `${ids.named}.jsonl`), teammate('cug', 'named', ''));

    assert.deepEqual(await teamMarker(path.join(project, `${ids.alpha}.jsonl`)), {
      team: `session-${LEAD.slice(0, 8)}`,
      agent: 'alpha',
    });
    assert.equal(await teamMarker(path.join(project, `${LEAD}.jsonl`)), undefined);
    assert.equal(await teamLedBy(root, 'cug', LEAD), true);
    assert.equal(await teamLedBy(root, 'cug', OTHER_LEAD), false);
    assert.equal(await teamLedBy(root, `session-${OTHER_LEAD.slice(0, 8)}`, LEAD), false);

    const reader = new SubagentReader({ claude: root, codex: path.join(home, 'codex') });
    const lead = {
      id: 'lead-session',
      hostId: 'fred',
      harness: 'claude',
      nativeSessionId: LEAD,
      nativeSessionKind: 'id',
      cwd: '/work/team',
    } as any;
    const { subagents } = await reader.catalog(lead);
    const byName = new Map(subagents.map((a) => [a.name, a]));
    assert.deepEqual([...byName.keys()].sort(), ['alpha', 'beta', 'named']);
    assert.equal(byName.get('alpha')!.kind, 'teammate');
    assert.equal(byName.get('alpha')!.pane, true);
    assert.equal(byName.get('alpha')!.nativeSessionId, ids.alpha);
    assert.equal(byName.get('alpha')!.status, 'working');
    assert.match(byName.get('alpha')!.lastAction ?? '', /sleep 60/);
    assert.equal(byName.get('beta')!.status, 'ended');
    assert.equal(byName.get('named')!.group, 'cug');
    // Each teammate's conversation stays readable through the lead.
    const events = await reader.conversation(
      lead,
      byName.get('alpha')!.id,
      Number.MAX_SAFE_INTEGER,
      50,
    );
    assert.ok(events.events.length > 0);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
