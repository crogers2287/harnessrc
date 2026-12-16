import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fixture } from './helpers.ts';
import {
  cleanScreen,
  menuKeys,
  parseActivity,
  parseMenu,
  TERMINAL_PROMPT_MAX_CHARS,
} from '../../../apps/gateway/src/terminal-prompt.ts';

const screen =
  '\u001b[1m☐ Deploy\u001b[0m\n\nShip it now?\n\n❯ 1. Yes\n  2. No\n\nEnter to select · Esc to cancel   \n';

test('terminal prompt is shown only for a blocked herdr-cli session with no open interaction', async () => {
  const f = await fixture({ harness: 'claude', startRuntime: false });
  try {
    const s = f.session;
    await writeFile(path.join(f.dir, `${s.nativeSessionId}.jsonl`), '');
    f.mock.status = 'blocked';
    await f.gateway.runtime.refresh('test');
    assert.equal(f.session.status, 'blocked');
    assert.equal(f.session.ownership, 'herdr-cli');
    const reads: any[] = [];
    let bindingChecks = 0;
    const methods: string[] = [];
    f.gateway.runtime.assertBinding = async () => {
      bindingChecks++;
    };
    const client = f.gateway.runtime.clients.get(s.hostId)!;
    const herdr = client.request.bind(client);
    client.request = async (method, params: any) => {
      methods.push(method);
      if (method !== 'pane.read') return herdr(method, params);
      reads.push(params);
      return { read: { text: screen } };
    };
    const get = (headers = f.headers) =>
      f.gateway.app.inject({
        method: 'GET',
        url: `/api/sessions/${s.id}/terminal-prompt?paneId=w9:p9`,
        headers,
      });

    // Blocked, nothing pending in Relay: the visible screen comes back without terminal codes.
    const shown = await get();
    assert.equal(shown.statusCode, 200, shown.body);
    assert.equal(
      shown.json().text,
      '☐ Deploy\n\nShip it now?\n\n❯ 1. Yes\n  2. No\n\nEnter to select · Esc to cancel',
    );
    // The pane is the stored one, never a client-supplied id, and its binding is checked first.
    assert.equal(reads[0].pane_id, s.paneId);
    assert.equal(reads[0].source, 'visible');
    assert.equal(bindingChecks, 1);

    // A device without a grant for this session is refused before the pane is read.
    const admin = f.gateway.auth.authenticate(f.headers.cookie.split('=')[1]);
    const token = f.gateway.auth.pair(f.gateway.auth.pairCode(admin), 'Other phone');
    const stranger = { ...f.headers, cookie: `rc_access=${token.access}` };
    assert.equal((await get(stranger)).statusCode, 403);
    assert.equal(reads.length, 1);
    // A read-only grant is enough, matching conversation access.
    const reader = f.gateway.auth.authenticate(token.access);
    f.gateway.auth.grant(admin, reader.id, s.id, false);
    assert.equal((await get(stranger)).statusCode, 200);

    // Relay holds a pending question: the normal answer card is used instead.
    const interaction = {
      id: 'i-terminal-prompt',
      sessionId: s.id,
      nativeSessionId: s.nativeSessionId,
      generation: s.generation,
      source: 'claude',
      nativeRequestId: 'tool-1',
      type: 'single-choice' as const,
      prompt: 'Ship it now?',
      choices: [],
      responseSchema: {},
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      route: 'claude-hook' as const,
      metadata: {},
      status: 'pending' as const,
    };
    f.gateway.store.saveInteraction(interaction as any);
    const before = reads.length;
    assert.equal((await get()).statusCode, 404);
    f.gateway.store.saveInteraction({ ...interaction, status: 'answered' } as any);
    assert.equal((await get()).statusCode, 404);
    // Expired or finished interactions no longer explain the block.
    f.gateway.store.saveInteraction({ ...interaction, status: 'resolved' } as any);
    assert.equal((await get()).statusCode, 200);
    f.gateway.store.saveInteraction({
      ...interaction,
      status: 'pending',
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    } as any);
    assert.equal((await get()).statusCode, 200);
    assert.equal(reads.length, before + 2);

    // Not blocked and no menu on screen (an ordinary idle composer): nothing to show.
    f.mock.status = 'working';
    await f.gateway.runtime.refresh('test');
    assert.equal(f.session.status, 'working');
    const sent: any[] = [];
    let current = '────\n❯ Try "fix lint errors"\n────\n  ⏵⏵ bypass permissions on';
    client.request = async (method, params: any) => {
      methods.push(method);
      if (method === 'agent.send_keys') {
        sent.push(params);
        return {};
      }
      if (method !== 'pane.read') return herdr(method, params);
      reads.push(params);
      return { read: { text: current } };
    };
    assert.equal((await get()).statusCode, 404);
    assert.ok(
      !methods.some((m) => /send_keys|prompt|send_text/.test(m)),
      'reading the screen never sends input to the pane',
    );

    // A startup menu leaves the session idle/working, yet its options come back to answer.
    current = trust;
    const menu = await get();
    assert.equal(menu.statusCode, 200, menu.body);
    assert.deepEqual(menu.json().menu, {
      options: ['No, exit', 'Yes, I trust this folder'],
      selected: 1,
    });
    const answer = (body: unknown, headers = f.headers) =>
      f.gateway.app.inject({
        method: 'POST',
        url: `/api/sessions/${s.id}/terminal-prompt/answer`,
        headers,
        payload: body as any,
      });
    // A read-only grant cannot answer.
    assert.equal((await answer({ key: 'enter' }, stranger)).statusCode, 403);
    // The menu the user saw must still be on screen: a different highlight is refused.
    const stale = await answer({ choice: 0, seen: { ...menu.json().menu, selected: 0 } });
    assert.equal(stale.statusCode, 409, stale.body);
    assert.equal(sent.length, 0);
    const picked = await answer({ choice: 0, seen: menu.json().menu });
    assert.equal(picked.statusCode, 200, picked.body);
    assert.deepEqual(sent, [{ target: s.paneId, keys: ['up', 'enter'] }]);
    // Keys outside the allowlist are rejected before any read.
    assert.equal((await answer({ key: 'ctrl+c' })).statusCode, 400);
    // Once the prompt is gone nothing more is sent.
    current = '────\n❯ \n────';
    assert.equal((await answer({ key: 'enter' })).statusCode, 409);
    assert.equal(sent.length, 1);
  } finally {
    await f.close();
  }
});

const trust = [
  'Accessing workspace:',
  '',
  '/projects/example',
  '',
  'Quick safety check: Is this a project you created or one you trust?',
  '',
  '  No, exit',
  '› Yes, I trust this folder',
  '',
  'enter to confirm · esc to cancel',
].join('\n');

test('menus parse from Claude and Codex screens and ordinary screens do not', () => {
  assert.deepEqual(parseMenu(trust), {
    options: ['No, exit', 'Yes, I trust this folder'],
    selected: 1,
  });
  assert.deepEqual(parseMenu(cleanScreen(screen)), { options: ['1. Yes', '2. No'], selected: 0 });
  // Codex: numbered options with indented descriptions under each.
  const codex = [
    'Do you trust the contents of this directory?',
    '',
    '› 1. Yes, continue',
    '     Codex can work here without asking.',
    '  2. No, quit',
    '     Exit Codex.',
    '',
    '  Press enter to continue',
  ].join('\n');
  assert.deepEqual(parseMenu(codex), { options: ['1. Yes, continue', '2. No, quit'], selected: 0 });
  assert.equal(parseMenu('────\n❯ Try "fix lint errors"\n────\n  esc to interrupt'), undefined);
  assert.equal(parseMenu('❯ only one\n\nEnter to confirm'), undefined);
  assert.equal(parseMenu('  1. Yes\n  2. No\n\nEnter to confirm'), undefined, 'no cursor');
  assert.deepEqual(menuKeys({ options: ['a', 'b', 'c'], selected: 2 }, 0), ['up', 'up', 'enter']);
  assert.deepEqual(menuKeys({ options: ['a', 'b'], selected: 0 }, 0), ['enter']);
});

test('terminal prompt text is capped to its tail and redacted', () => {
  const lines = Array.from({ length: 2000 }, (_, i) => `line ${i} ${'x'.repeat(20)}`);
  const text = cleanScreen(lines.join('\n') + '\napi_key=abcdef123456\n');
  assert.ok(text.length <= TERMINAL_PROMPT_MAX_CHARS);
  assert.match(text, /^line \d+ x+\n/, 'the cut starts on a whole line');
  assert.match(text, /api_key=\[REDACTED\]$/);
  assert.equal(cleanScreen('\u001b]0;title\u0007a\u0007b\r\nc'), 'ab\nc');
});

test('compaction shows from the status line only, with its elapsed time', () => {
  const box = ['', '─'.repeat(40), '>', '─'.repeat(40), '  codex/gpt-6.3-astra | 199k / 256k'];
  assert.deepEqual(
    parseActivity(
      [
        '    $wins=@(foreach($p in (Get-Process $n -ErrorAction SilentlyConti…',
        '',
        '· Compacting conversation… (4m 39s · ↓ 14.2k tokens)',
        '  ⎿  Tip: Use /btw to ask a side question without interrupting Claude',
        ...box,
      ].join('\n'),
    ),
    { kind: 'compacting', elapsed: '4m 39s' },
  );
  assert.deepEqual(parseActivity(['✻ Compacting conversation…', ...box].join('\n')), {
    kind: 'compacting',
  });
  // Finished, quoted, or prose mentions are not live compaction.
  for (const line of [
    '⎿ Compacted conversation (ctrl+o for history)',
    'I am Compacting conversation history in the docs.',
    '  "Compacting conversation…" is printed by Claude Code',
  ])
    assert.equal(parseActivity([line, ...box].join('\n')), undefined);
});
