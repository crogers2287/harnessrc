import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Session } from '@harnessrc/protocol';
import { HARNESS_CONTROLS } from '@harnessrc/protocol';
import { fixture } from './helpers.ts';
import {
  claudeMode,
  crossesLooserMode,
  CLAUDE_CYCLE,
} from '../../../apps/gateway/src/claude-permissions.ts';

const FOOTER: Record<string, string> = {
  bypassPermissions: '⏵⏵ bypass permissions on (shift+tab to cycle) · ← 5 agents',
  auto: '⏵⏵ auto mode on (shift+tab to cycle)',
  manual: '⏸ manual mode on · ← 5 agents',
  acceptEdits: '⏵⏵ accept edits on (shift+tab to cycle)',
  plan: '⏸ plan mode on (shift+tab to cycle)',
};

/** A Claude session whose fake pane cycles `cycle` on each Shift+Tab, like Claude Code 2.1. */
async function claude(cycle: string[], start: string) {
  const f = await fixture({ harness: 'claude', startRuntime: false });
  const s = f.session;
  await writeFile(path.join(f.dir, `${s.nativeSessionId}.jsonl`), '');
  await f.gateway.runtime.refresh('test');
  f.gateway.runtime.assertBinding = async () => {};
  let state: Session['status'] = 'idle';
  f.gateway.runtime.adapters.get(s.id)!.turnState = async () => state;
  let at = cycle.indexOf(start);
  const keys: string[] = [];
  f.gateway.runtime.clients.get(s.hostId)!.request = async (method, params: any) => {
    // A status line plugin that prints similar words must not be read as the mode.
    if (method === 'pane.read')
      return {
        read: {
          text: `─────\n❯ \n─────\n  ▶▶ accept edits on (shift+tab to cycle)\n  ${FOOTER[cycle[at]]}`,
        },
      };
    assert.equal(method, 'agent.send_keys');
    keys.push(...params.keys);
    at = (at + 1) % cycle.length;
    return {};
  };
  const url = `/api/sessions/${s.id}/permissions`;
  return {
    f,
    keys,
    mode: () => cycle[at],
    setState: (v: Session['status']) => (state = v),
    get: () => f.gateway.app.inject({ method: 'GET', url, headers: f.headers }),
    set: (value: string, expected: string) =>
      f.gateway.app.inject({
        method: 'POST',
        url,
        headers: f.headers,
        payload: { value, expected, confirm: true },
      }),
  };
}

test('the footer mode is read from Claude’s own ⏵⏵/⏸ line, not a status line', () => {
  assert.equal(claudeMode(`▶▶ accept edits on\n${FOOTER.plan}`), 'plan');
  assert.equal(claudeMode(FOOTER.manual), 'manual');
  assert.equal(claudeMode(FOOTER.bypassPermissions), 'bypassPermissions');
  assert.equal(claudeMode('▶▶ accept edits on (shift+tab to cycle)'), undefined);
});

test('a mid-turn cycle is judged by the modes it passes', () => {
  assert.equal(crossesLooserMode('plan', 'manual'), true); // plan → bypass → auto → manual
  assert.equal(crossesLooserMode('manual', 'acceptEdits'), false);
  assert.equal(crossesLooserMode('bypassPermissions', 'plan'), false); // only tightens
  assert.equal(crossesLooserMode('acceptEdits', 'plan'), false);
});

test('Claude Code permissions change live by cycling Shift+Tab', async () => {
  const t = await claude(CLAUDE_CYCLE, 'bypassPermissions');
  try {
    const got = await t.get();
    assert.equal(got.statusCode, 200, got.body);
    assert.equal(got.json().supported, true);
    assert.equal(got.json().current, 'bypassPermissions');
    assert.equal(got.json().options.length, 5);

    const ok = await t.set('acceptEdits', 'bypassPermissions');
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.json().current, 'acceptEdits');
    assert.deepEqual(t.keys, ['shift+tab', 'shift+tab', 'shift+tab']);

    // A stale expected value is refused without a key press.
    assert.equal((await t.set('plan', 'manual')).statusCode, 409);
    assert.equal(t.keys.length, 3);

    // Mid-turn: tightening is allowed, a path through looser modes is not.
    t.setState('working');
    assert.equal((await t.set('plan', 'acceptEdits')).statusCode, 200);
    const refused = await t.set('manual', 'plan');
    assert.ok(refused.statusCode >= 400);
    assert.match(refused.body, /turn finishes/);
    assert.equal(t.mode(), 'plan');
  } finally {
    await t.f.close();
  }
});

test('a mode missing from the session’s cycle is reported and the mode is restored', async () => {
  const t = await claude(['manual', 'acceptEdits', 'plan'], 'manual');
  try {
    const res = await t.set('bypassPermissions', 'manual');
    assert.ok(res.statusCode >= 400);
    assert.match(res.body, /not available in this session/);
    assert.equal(t.mode(), 'manual');
    assert.equal(t.keys.length, 3);
  } finally {
    await t.f.close();
  }
});

test('every launchable harness has a hand-written controls entry', async () => {
  for (const h of ['claude', 'codex', 'pi', 'omp', 'opencode', 'hermes', 'dsh', 'zcode'])
    for (const c of ['model', 'thinking', 'permissions', 'mode'] as const)
      assert.ok(HARNESS_CONTROLS[h]?.[c]?.how, `${h}.${c}`);
  const f = await fixture({ harness: 'pi', startRuntime: false });
  try {
    const res = await f.gateway.app.inject({
      method: 'GET',
      url: '/api/harness-controls',
      headers: f.headers,
    });
    assert.equal(res.json().harnesses.claude.permissions.support, 'live');
    const perms = await f.gateway.app.inject({
      method: 'GET',
      url: `/api/sessions/${f.session.id}/permissions`,
      headers: f.headers,
    });
    assert.match(perms.json().reason, /no permission or approval system/);
  } finally {
    await f.close();
  }
});
