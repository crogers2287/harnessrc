import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import WebSocket from 'ws';
import { eventually, fixture } from './helpers.ts';
import { terminalContext, terminalContextKey } from '../../protocol/src/terminal-context.ts';
import { ApprovalGuard, hasTypedText, keyName } from '../../../apps/gateway/src/agent-input.ts';
import { answeredBlock } from '../../../apps/gateway/src/terminal-prompt.ts';

test('agent input: control keys are recognised, typed text and pastes are not mistaken for them', () => {
  assert.equal(keyName('\u0001'), 'ctrl+a');
  assert.equal(keyName('\r'), 'enter');
  assert.equal(keyName('\u001b[A'), 'up');
  assert.equal(keyName('y'), undefined);
  for (const keys of [
    '\u0001',
    '\u0003',
    '\r',
    '\u001b',
    '\u001b[A',
    '\u001bOB',
    '\u001b[5~',
    '\u001b[1;5C',
  ])
    assert.equal(hasTypedText(keys), false, JSON.stringify(keys));
  // Alt+y arrives as Esc then y, which an approval would read as Esc and "yes".
  for (const text of ['y', '1', 'hello', 'é', '\u001by', '\u001b[200~\r\u001b[201~', '\u001b[Ay'])
    assert.equal(hasTypedText(text), true, JSON.stringify(text));
});

test('agent input: an open approval refuses typed text and the Enter that ends it', () => {
  const guard = new ApprovalGuard();
  assert.equal(guard.allow('y', false, 0), true);
  assert.equal(guard.allow('\r', true, 0 + 5000), true);
  assert.equal(guard.allow('\u0001', true, 5000), true);
  assert.equal(guard.allow('q', true, 5000), true);
  assert.equal(guard.allow('y', true, 5000), false);
  assert.equal(guard.allow('\r', true, 5500), false);
  assert.equal(guard.allow('\u001b[B', true, 5500), true);
  assert.equal(guard.allow('\r', true, 7500), true);
});

const interaction = (respondedAt: number | undefined, status = 'resolved') =>
  ({ status, respondedAt: respondedAt && new Date(respondedAt).toISOString() }) as any;

test('an answered prompt is dropped, and a prompt that began after the answer is not', () => {
  const at = 1_000_000;
  const list = [interaction(at)];
  assert.equal(answeredBlock(list, at - 9000, 0, at + 1000), true, 'just answered');
  assert.equal(answeredBlock(list, at - 9000, 0, at + 9000), false, 'no progress since: show it');
  assert.equal(answeredBlock(list, at - 9000, at + 3000, at + 9000), true, 'agent moved on');
  assert.equal(answeredBlock(list, at + 2000, at + 1500, at + 9000), false, 'new prompt');
  assert.equal(
    answeredBlock(list, at - 9000, at + 3000, at + 200_000),
    false,
    'never hidden for long',
  );
  assert.equal(answeredBlock(list, undefined, at + 3000, at + 9000), false, 'after a restart');
  assert.equal(answeredBlock([interaction(at, 'stale')], at - 9000, at + 1, at + 9000), false);
  assert.equal(answeredBlock([interaction(undefined)], at - 9000, at + 1, at + 9000), false);
});

test('session status and terminal prompt follow the answer, then show the next real prompt', async () => {
  const f = await fixture({ harness: 'claude', startRuntime: false });
  try {
    const { runtime, store, app } = f.gateway;
    await writeFile(path.join(f.dir, `${f.session.nativeSessionId}.jsonl`), '');
    f.mock.screen =
      'Allow this command?\n\n❯ 1. Yes, proceed\n  2. No\n\n[… 21 lines] ^a view all\nEnter to select · Esc to cancel';
    f.mock.status = 'blocked';
    await runtime.refresh('test');
    const id = f.session.id;
    const get = () =>
      app.inject({ url: `/api/sessions/${id}/terminal-prompt`, headers: f.headers });
    const shown = await get();
    assert.equal(shown.statusCode, 200, shown.body);
    assert.equal(shown.json().truncated, true);
    // The answer lands while Herdr still says blocked.
    store.saveInteraction({
      id: 'answered',
      sessionId: id,
      nativeSessionId: f.session.nativeSessionId,
      generation: f.session.generation,
      source: 'claude',
      nativeRequestId: 'n1',
      type: 'command-approval',
      prompt: 'Allow?',
      choices: [],
      responseSchema: {},
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      route: 'claude-hook',
      metadata: {},
      status: 'resolved',
      respondedAt: new Date().toISOString(),
      leaseUntil: Date.now(),
    } as any);
    assert.equal((await get()).statusCode, 404);
    await runtime.refresh('test');
    assert.equal(f.session.status, 'working');
    // It unblocks, then a different prompt appears.
    f.mock.status = 'working';
    await runtime.refresh('test');
    await new Promise((r) => setTimeout(r, 5));
    f.mock.status = 'blocked';
    await runtime.refresh('test');
    assert.equal(f.session.status, 'blocked');
    assert.equal((await get()).statusCode, 200);
    // The full-prompt key goes through the same checked route.
    const all = await app.inject({
      method: 'POST',
      url: `/api/sessions/${id}/terminal-prompt/answer`,
      headers: f.headers,
      payload: { key: 'ctrl+a' },
    });
    assert.equal(all.statusCode, 200, all.body);
    assert.deepEqual(f.mock.keys.at(-1), ['ctrl+a']);
    // `q` is accepted only while the full view is showing, never as an answer.
    const close = () =>
      app.inject({
        method: 'POST',
        url: `/api/sessions/${id}/terminal-prompt/answer`,
        headers: f.headers,
        payload: { key: 'q' },
      });
    assert.equal((await close()).statusCode, 409);
    f.mock.screen = 'rm -rf build\n\n ↑/↓ to scroll   q to quit';
    assert.equal((await get()).json().pager, true);
    assert.equal((await close()).statusCode, 200);
    assert.deepEqual(f.mock.keys.at(-1), ['q']);
  } finally {
    await f.close();
  }
});

test('agent pane stream: control types and resizes, observers cannot, approvals hold back text', async () => {
  const f = await fixture({ startRuntime: false, workbenchTerminalHosts: ['test'] });
  const log = path.join(f.dir, 'herdr.log');
  const binary = path.join(f.dir, 'herdr');
  await writeFile(
    binary,
    `#!/usr/bin/env node
const fs=require('fs');const log=${JSON.stringify(log)};
fs.appendFileSync(log,JSON.stringify({args:process.argv.slice(2)})+'\\n');
console.log(JSON.stringify({type:'terminal.frame',encoding:'ansi',bytes:Buffer.from('hi').toString('base64'),full:true}));
let b='';process.stdin.on('data',c=>{b+=c;let i;while((i=b.indexOf('\\n'))>=0){const l=b.slice(0,i);b=b.slice(i+1);fs.appendFileSync(log,l+'\\n');if(l.includes('terminal.release'))process.exit(0);}});
setInterval(()=>{},1000);
`,
  );
  await chmod(binary, 0o755);
  const previous = process.env.RC_HERDR_BINARY;
  process.env.RC_HERDR_BINARY = binary;
  const sockets: WebSocket[] = [];
  try {
    const { app, store } = f.gateway;
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const key = terminalContextKey(terminalContext(f.session)!);
    const open = async (extra: Record<string, string>) => {
      const query = new URLSearchParams({ key, cols: '90', rows: '30', ...extra });
      const ws = new WebSocket(
        `${address.replace('http', 'ws')}/api/sessions/${f.session.id}/agent-pane/stream?${query}`,
        {
          headers: { cookie: f.headers.cookie, origin: 'http://localhost:4080' },
        },
      );
      sockets.push(ws);
      const messages: any[] = [];
      let code = 0;
      ws.on('message', (m) => messages.push(JSON.parse(m.toString())));
      ws.on('close', (c) => (code = c));
      ws.on('error', () => undefined);
      await eventually(() => code !== 0 || messages.some((m) => m.type === 'ready'));
      return { ws, messages, code: () => code };
    };
    const type = (ws: WebSocket, text: string) =>
      ws.send(
        JSON.stringify({ type: 'terminal.input', bytes: Buffer.from(text).toString('base64') }),
      );
    const lines = async () =>
      (await readFile(log, 'utf8'))
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
    const inputs = async () =>
      (await lines())
        .filter((l) => l.type === 'terminal.input')
        .map((l) => Buffer.from(l.bytes, 'base64').toString());

    const watcher = await open({});
    assert.equal(watcher.messages[0].mode, 'observe');
    type(watcher.ws, 'ignored');
    const control = await open({ mode: 'control' });
    assert.equal(control.messages[0].mode, 'control');
    assert.deepEqual(
      (await lines()).filter((l) => l.args).map((l) => l.args[2]),
      ['observe', 'control'],
    );
    type(control.ws, '\u0001');
    type(control.ws, 'secret words');
    await eventually(async () => (await inputs()).length === 2);
    assert.deepEqual(await inputs(), ['\u0001', 'secret words']);

    // An open approval: text is refused and reported, navigation and Ctrl+A still work.
    const approval = {
      id: 'a1',
      sessionId: f.session.id,
      nativeSessionId: f.session.nativeSessionId,
      generation: f.session.generation,
      source: 'mock',
      nativeRequestId: 'r1',
      type: 'command-approval',
      prompt: 'Allow?',
      choices: [],
      responseSchema: {},
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      route: 'mock',
      metadata: {},
      status: 'pending',
      leaseUntil: Date.now() + 60000,
    } as any;
    store.saveInteraction(approval);
    type(control.ws, 'y');
    type(control.ws, '\r');
    type(control.ws, '\u0001');
    // "Type anyway" never overrides a permission request.
    control.ws.send(JSON.stringify({ type: 'agent.type-anyway' }));
    type(control.ws, '1');
    type(control.ws, '\u001b[B');
    await eventually(async () => (await inputs()).length === 4);
    assert.deepEqual((await inputs()).slice(2), ['\u0001', '\u001b[B']);
    assert.deepEqual(
      control.messages.filter((m) => m.type === 'refused').map((m) => m.reason),
      ['approval-open', 'approval-open', 'approval-open'],
    );
    assert.equal(store.interaction('a1').status, 'pending');
    store.saveInteraction({ ...approval, status: 'resolved' });

    // A prompt Relay cannot identify: text waits for an explicit choice.
    store.saveSession({ ...f.session, status: 'blocked' });
    type(control.ws, 'z');
    control.ws.send(JSON.stringify({ type: 'agent.type-anyway' }));
    type(control.ws, 'w');
    await eventually(async () => (await inputs()).length === 5);
    assert.equal((await inputs()).at(-1), 'w');
    assert.equal(control.messages.at(-1).reason, 'prompt-open');

    // One controller at a time; another device must ask to take over.
    assert.equal((await open({ mode: 'control' })).code(), 4409);
    const taker = await open({ mode: 'control', takeover: '1' });
    assert.equal(taker.messages[0].mode, 'control');
    await eventually(() => control.code() === 4409);
    await eventually(async () => (await lines()).some((l) => l.type === 'terminal.release'));
    const audit = store.db
      .prepare("SELECT * FROM audit WHERE action LIKE 'workbench.agent_pane.%'")
      .all();
    assert.ok(JSON.stringify(audit).includes('ctrl+a'));
    assert.ok(!JSON.stringify(audit).includes('secret words'), 'typed text is never recorded');
  } finally {
    for (const ws of sockets) ws.terminate();
    if (previous === undefined) delete process.env.RC_HERDR_BINARY;
    else process.env.RC_HERDR_BINARY = previous;
    await f.close();
  }
});

test('queue: work stuck on a replaced process does not hold new tasks; dismiss and retry are explicit', async () => {
  const f = await fixture({ startRuntime: false });
  try {
    const { runtime, store, app } = f.gateway;
    const id = f.session.id;
    const add = (prompt: string) => runtime.queue.add(id, { prompt, idempotencyKey: randomUUID() });
    const stuck = add('Old work');
    store.saveTask({ ...store.task(stuck.id), status: 'uncertain', delivery: 'immediate' });
    const next = add('New work');
    // Same process: an unconfirmed delivery still blocks, because the agent may be acting on it.
    await runtime.queue.tick(id);
    assert.deepEqual(f.mock.prompts, []);
    const post = (task: string, action: string, payload?: object) =>
      app.inject({
        method: 'POST',
        url: `/api/sessions/${id}/tasks/${task}/${action}`,
        headers: f.headers,
        payload,
      });
    assert.notEqual((await post(next.id, 'dismiss')).statusCode, 200);
    // Retrying twice with one key queues it once, behind what is already waiting.
    const idempotencyKey = randomUUID();
    const retried = await post(stuck.id, 'retry', { idempotencyKey });
    assert.equal(retried.statusCode, 200, retried.body);
    assert.equal(
      (await post(stuck.id, 'retry', { idempotencyKey })).json().task.id,
      retried.json().task.id,
    );
    assert.equal(store.task(stuck.id).status, 'cancelled');
    assert.deepEqual(
      store
        .tasks(id)
        .filter((t) => t.status === 'pending')
        .map((t) => t.prompt),
      ['New work', 'Old work'],
    );
    await runtime.queue.tick(id);
    assert.deepEqual(f.mock.prompts, ['New work']);
    // The process is replaced while that task runs: its result is unknowable, but later work goes out.
    f.mock.foregroundPid++;
    f.mock.status = 'idle';
    await runtime.refresh('test');
    const after = add('After restart');
    await runtime.queue.tick(id);
    await runtime.queue.tick(id);
    assert.equal(store.task(next.id).status, 'uncertain');
    assert.equal(store.task(retried.json().task.id).status, 'failed');
    assert.notEqual(store.task(after.id).status, 'pending');
    assert.equal(f.mock.prompts.at(-1), 'After restart');
    assert.equal((await post(next.id, 'dismiss')).json().task.status, 'cancelled');
  } finally {
    await f.close();
  }
});
