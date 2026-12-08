import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Event, Session } from '@harnessrc/protocol';
import {
  compactionReport,
  continuationPrompt,
  handoffTranscript,
} from '../../../apps/gateway/src/handoff.ts';

let seq = 0;
const ev = (kind: string, data: Record<string, unknown>): Event =>
  ({
    id: `e${++seq}`,
    sequence: seq,
    sessionId: 's1',
    nativeSessionId: 'n1',
    source: 'codex',
    sourceId: `x${seq}`,
    kind,
    timestamp: '2026-11-20T10:00:00.000Z',
    data,
  }) as Event;
const session = {
  id: 's1',
  harness: 'codex',
  model: 'gpt-x',
  cwd: '/work/tile',
  sessionName: 'tile-estimator',
  project: 'p',
  nativeSessionId: 'n1',
} as Session;

test('handoff transcript keeps the first request and newest activity, drops native metadata', () => {
  const events = [
    ev('user.message', { text: 'Estimate the tile for St. Charles' }),
    ev('user.message', { text: '<environment_context>cwd</environment_context>' }),
    ...Array.from({ length: 50 }, (_, i) =>
      ev('assistant.message', { text: `update ${i} `.repeat(40) }),
    ),
    ev('tool.invocation', { tool: 'read', input: { file_path: '/work/tile/plan.pdf' } }),
    ev('user.message', { text: 'continue' }),
  ];
  const text = handoffTranscript(events, 4000);
  assert.match(text, /^\[.*\] USER: Estimate the tile/);
  assert.doesNotMatch(text, /environment_context/);
  assert.match(text, /earlier activity omitted/);
  assert.match(text, /TOOL read: .*plan\.pdf/);
  assert.match(text, /USER: continue$/);
  assert.ok(text.length < 4500);
});

test('compaction report uses the model when available and falls back to a digest', async () => {
  const events = [
    ev('user.message', { text: 'Estimate the tile' }),
    ev('assistant.message', { text: 'Step 4 of 7: walls traced.' }),
  ];
  const connection = {
    id: 'p',
    label: 'P',
    baseUrl: 'http://proxy/v1',
    defaultModel: 'm',
    allowCustomModel: false,
    models: [],
  };
  let sent: any;
  const ok = await compactionReport(events, connection, () => ({}), (async (
    _url: string,
    init: any,
  ) => {
    sent = JSON.parse(init.body);
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '## Goal\n' + 'x'.repeat(100) } }] }),
    );
  }) as unknown as typeof fetch);
  assert.equal(ok.source, 'model');
  assert.equal(sent.model, 'm');
  assert.match(sent.messages[1].content, /Step 4 of 7/);
  const down = await compactionReport(events, connection, () => ({}), (async () => {
    throw new Error('fetch failed');
  }) as unknown as typeof fetch);
  assert.equal(down.source, 'digest');
  assert.match(down.report, /Estimate the tile/);
  assert.match(down.diagnostic!, /fetch failed/);
  assert.equal((await compactionReport(events, undefined, () => ({}))).source, 'digest');
});

test('continuation prompt names the origin and fits the launch limit', () => {
  const prompt = continuationPrompt(session, 'r'.repeat(50_000), '/t/rollout-n1.jsonl');
  assert.ok(prompt.length <= 32_000);
  assert.match(prompt, /\/work\/tile/);
  assert.match(prompt, /Relay session s1/);
  assert.match(prompt, /rollout-n1\.jsonl/);
});

test('continuation prompt points at the handoff file instead of inlining the report', () => {
  const prompt = continuationPrompt(
    session,
    'r'.repeat(50_000),
    undefined,
    '/d/handoffs/s1/handoff.md',
  );
  assert.match(prompt, /\/d\/handoffs\/s1\/handoff\.md/);
  assert.doesNotMatch(prompt, /rrrr/);
  assert.ok(prompt.length < 2000);
});
