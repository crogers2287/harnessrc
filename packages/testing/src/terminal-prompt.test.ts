import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fixture } from './helpers.ts';
import {
  cleanScreen,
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

    // Not blocked: nothing to show and the pane is not read.
    f.mock.status = 'working';
    await f.gateway.runtime.refresh('test');
    assert.equal(f.session.status, 'working');
    const idle = await get();
    assert.equal(idle.statusCode, 404);
    assert.equal(reads.length, before + 2);
    assert.ok(
      !methods.some((m) => /send_keys|prompt|send_text/.test(m)),
      'the fallback never sends input to the pane',
    );
  } finally {
    await f.close();
  }
});

test('terminal prompt text is capped to its tail and redacted', () => {
  const lines = Array.from({ length: 2000 }, (_, i) => `line ${i} ${'x'.repeat(20)}`);
  const text = cleanScreen(lines.join('\n') + '\napi_key=abcdef123456\n');
  assert.ok(text.length <= TERMINAL_PROMPT_MAX_CHARS);
  assert.match(text, /^line \d+ x+\n/, 'the cut starts on a whole line');
  assert.match(text, /api_key=\[REDACTED\]$/);
  assert.equal(cleanScreen('\u001b]0;title\u0007a\u0007b\r\nc'), 'ab\nc');
});
