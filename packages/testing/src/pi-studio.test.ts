import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { interactionInputSchema, sourceEventSchema } from '@harnessrc/protocol';
import {
  PiStudioAdapter,
  PiStudioClient,
  PiStudioTimeline,
  piStudioStatus,
  piStudioUiResponse,
} from '../../adapters/src/pi-studio.ts';

const T = '2026-12-10T19:56:44.697Z';

test('pi-studio history items become one message per collapsed block, tools keyed by callId', () => {
  const tl = new PiStudioTimeline('agent-1');
  tl.timelineId = 'tl';
  tl.items([
    {
      kind: 'other',
      sourceSeq: 0,
      timestamp: T,
      event: { kind: 'user_message', text: 'audit this' },
    },
    { kind: 'other', sourceSeq: 1, timestamp: T, event: { kind: 'turn_started' } },
    {
      kind: 'assistant',
      sourceSeqStart: 2,
      sourceSeqEnd: 3,
      timestamp: T,
      events: [
        { kind: 'reasoning', text: 'thinking', final: true },
        { kind: 'assistant_message', text: 'Looking now.', final: true },
      ],
    },
    {
      kind: 'tool_call',
      callId: 'c1',
      sourceSeqStart: 4,
      sourceSeqEnd: 4,
      timestamp: T,
      events: [
        {
          kind: 'tool_call',
          callId: 'c1',
          tool: { kind: 'shell', command: 'ls' },
          status: 'running',
        },
      ],
    },
    {
      kind: 'tool_call',
      callId: 'c1',
      sourceSeqStart: 5,
      sourceSeqEnd: 5,
      timestamp: T,
      events: [
        {
          kind: 'tool_call',
          callId: 'c1',
          tool: { kind: 'shell', output: 'a\nb' },
          status: 'completed',
        },
      ],
    },
  ]);
  const out = tl.drain();
  for (const e of out) sourceEventSchema.parse(e);
  assert.deepEqual(
    out.map((e) => e.kind),
    [
      'user.message',
      'turn.started',
      'reasoning.summary',
      'assistant.message',
      'tool.invocation',
      'tool.invocation',
      'tool.output',
    ],
  );
  assert.equal(out[3].data.text, 'Looking now.');
  assert.equal(
    out[4].sourceId,
    out[5].sourceId,
    'second snapshot of the same call dedupes by sourceId',
  );
  assert.deepEqual(out[4].data.input, { command: 'ls' });
  assert.equal(out[6].data.text, 'a\nb');
  assert.equal(tl.seqEnd, 5);
  // A re-sent page (reconnect) adds nothing already seen.
  tl.items([
    {
      kind: 'other',
      sourceSeq: 0,
      timestamp: T,
      event: { kind: 'user_message', text: 'audit this' },
    },
  ]);
  assert.equal(tl.drain().length, 0);
});

test('pi-studio live deltas stream, then one message replaces them in place before the next tool', () => {
  const tl = new PiStudioTimeline('agent-1');
  tl.timelineId = 'tl';
  tl.event({ kind: 'turn_started' }, T, 10);
  tl.event({ kind: 'assistant_message', text: 'Hel' }, T, 11);
  tl.event({ kind: 'assistant_message', text: 'lo' }, T, 12);
  const streaming = tl.drain();
  assert.deepEqual(
    streaming.map((e) => e.kind),
    ['turn.started', 'assistant.delta', 'assistant.delta'],
  );
  assert.equal(streaming[1].data.itemId, streaming[2].data.itemId);
  tl.event(
    { kind: 'tool_call', callId: 'c9', tool: { kind: 'read', path: '/x' }, status: 'running' },
    T,
    13,
  );
  const closed = tl.drain();
  assert.deepEqual(
    closed.map((e) => e.kind),
    ['assistant.message', 'tool.invocation'],
  );
  assert.equal(closed[0].data.text, 'Hello');
  assert.equal(closed[0].data.itemId, streaming[1].data.itemId);
  assert.deepEqual(
    closed[0].data.replacesEventSourceIds,
    streaming.slice(1).map((e) => e.sourceId),
  );
  // Partial snapshot without seq, then completion.
  tl.event(
    {
      kind: 'tool_call',
      callId: 'c9',
      tool: { kind: 'read', output: 'x' },
      status: 'completed',
      partial: true,
    },
    T,
    undefined,
  );
  tl.event(
    {
      kind: 'tool_call',
      callId: 'c9',
      tool: { kind: 'read', output: 'body' },
      status: 'completed',
    },
    T,
    14,
  );
  tl.event({ kind: 'turn_completed' }, T, 15);
  const rest = tl.drain();
  assert.deepEqual(
    rest.map((e) => e.kind),
    ['tool.invocation', 'tool.invocation', 'tool.output', 'turn.completed'],
  );
  assert.equal(rest[2].data.text, 'body');
});

test('pi-studio final event with the whole block closes the stream with the full text', () => {
  const tl = new PiStudioTimeline('a');
  tl.timelineId = 'tl';
  tl.event({ kind: 'assistant_message', text: 'Par' }, T, 1);
  tl.event({ kind: 'assistant_message', text: 'Partial answer', final: true }, T, 2);
  const out = tl.drain();
  assert.equal(out.at(-1)!.kind, 'assistant.message');
  assert.equal(out.at(-1)!.data.text, 'Partial answer');
});

test('pi-studio statuses and answers map strictly', () => {
  assert.equal(piStudioStatus('running'), 'working');
  assert.equal(piStudioStatus('initializing'), 'working');
  assert.equal(piStudioStatus('idle'), 'idle');
  assert.equal(piStudioStatus('error'), 'idle');
  assert.equal(piStudioStatus('closed'), 'ended');
  assert.equal(piStudioStatus('idle', true), 'blocked');
  assert.deepEqual(piStudioUiResponse({ metadata: { method: 'confirm' } }, 'yes'), {
    confirmed: true,
  });
  assert.deepEqual(piStudioUiResponse({ metadata: { method: 'confirm' } }, 'no'), {
    confirmed: false,
  });
  assert.throws(() => piStudioUiResponse({ metadata: { method: 'confirm' } }, 'maybe'));
  assert.deepEqual(
    piStudioUiResponse({ metadata: { method: 'select', options: ['Allow', 'Block'] } }, '1'),
    { value: 'Block' },
  );
  assert.throws(() =>
    piStudioUiResponse({ metadata: { method: 'select', options: ['Allow'] } }, '3'),
  );
  assert.throws(() =>
    piStudioUiResponse({ metadata: { method: 'select', options: ['Allow'] } }, 'Allow'),
  );
  assert.deepEqual(piStudioUiResponse({ metadata: { method: 'input' } }, 'v2.4.1'), {
    value: 'v2.4.1',
  });
  assert.throws(() => piStudioUiResponse({ metadata: { method: 'input' } }, '  '));
});

test('pi-studio client: hello first, no Origin, RPC by requestId, pushes reach the adapter, interactions validate', async () => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  const port = (wss.address() as { port: number }).port;
  const seen: any[] = [];
  let origin: string | undefined = 'unset';
  wss.on('connection', (ws, req) => {
    origin = req.headers.origin;
    ws.on('message', (d) => {
      const f = JSON.parse(String(d));
      seen.push(f);
      if (f.type === 'hello')
        return ws.send(
          JSON.stringify({
            type: 'status',
            payload: { status: 'server_info', serverId: 'srv', version: '0.3.24' },
          }),
        );
      const m = f.message;
      if (m.type === 'agent_stream_subscribe_request') {
        ws.send(
          JSON.stringify({
            type: 'session',
            message: {
              type: 'agent_stream_subscribe_response',
              requestId: m.requestId,
              ok: true,
              agentId: 'a1',
              timelineId: 'tl',
              items: [
                {
                  kind: 'other',
                  sourceSeq: 0,
                  timestamp: T,
                  event: { kind: 'user_message', text: 'hi' },
                },
              ],
              seqStart: 0,
              seqEnd: 0,
            },
          }),
        );
        ws.send(
          JSON.stringify({
            type: 'session',
            message: {
              type: 'agent_stream',
              agentId: 'a1',
              seq: 1,
              timestamp: T,
              event: { kind: 'assistant_message', text: 'yo' },
            },
          }),
        );
      } else if (m.type === 'send_agent_prompt')
        ws.send(
          JSON.stringify({
            type: 'session',
            message: {
              type: 'agent_prompt_response',
              requestId: m.requestId,
              payload: { agentId: m.agentId },
            },
          }),
        );
      else
        ws.send(
          JSON.stringify({
            type: 'session',
            message: {
              type: 'rpc_error',
              requestId: m.requestId,
              code: 'unknown_message_type',
              message: 'nope',
            },
          }),
        );
    });
  });
  const client = new PiStudioClient(`ws://127.0.0.1:${port}`);
  const ui = [
    {
      requestId: 'u1',
      agentId: 'a1',
      method: 'select',
      expectsResponse: true,
      payload: { title: 'Pick', options: ['A', 'B'] },
    },
  ];
  const adapter = new PiStudioAdapter(
    client,
    'a1',
    async () => {},
    () => ui,
  );
  client.onPush((m) => adapter.push(m));
  const s = { nativeSessionId: 'a1' } as any;
  try {
    const first = await adapter.read(s);
    assert.equal(origin, undefined);
    assert.equal(seen[0].type, 'hello');
    assert.equal(seen[0].protocolVersion, 1);
    // The push sent right behind the subscribe reply is kept, not lost.
    await new Promise((r) => setTimeout(r, 50));
    const all = [...first, ...(await adapter.read(s))];
    assert.deepEqual(
      all.map((e) => e.kind),
      ['user.message', 'assistant.delta'],
    );
    assert.deepEqual(await adapter.send(s, { id: 't1', prompt: 'go' } as any), {
      correlation: 't1',
    });
    await assert.rejects(adapter.send(s, { id: 't2', prompt: 'again' } as any), /busy/);
    await assert.rejects(client.rpc({ type: 'bogus' }), /unknown_message_type/);
    const [i] = await adapter.interactions(s);
    interactionInputSchema.parse(i);
    assert.deepEqual(
      i.choices.map((c) => c.label),
      ['A', 'B'],
    );
  } finally {
    client.close();
    for (const c of wss.clients) c.terminate();
    await new Promise((r) => wss.close(r));
  }
});

test('pi-studio models: catalogue grouped by provider, set model then thinking, confirmed by re-read', async () => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  const port = (wss.address() as { port: number }).port;
  const agent: any = {
    agentId: 'a1',
    status: 'idle',
    cwd: '/w',
    provider: 'pi',
    model: 'randy/qengine',
    modelProvider: 'randy',
  };
  const calls: any[] = [];
  wss.on('connection', (ws) => {
    ws.on('message', (d) => {
      const f = JSON.parse(String(d));
      if (f.type === 'hello')
        return ws.send(
          JSON.stringify({ type: 'status', payload: { status: 'server_info', serverId: 'srv' } }),
        );
      const m = f.message;
      calls.push(m);
      const reply = (body: any) =>
        ws.send(JSON.stringify({ type: 'session', message: { requestId: m.requestId, ...body } }));
      if (m.type === 'list_agents_request')
        reply({ type: 'list_agents_response', payload: { agents: [{ ...agent }] } });
      else if (m.type === 'list_provider_models')
        reply({
          type: 'list_provider_models_response',
          provider: m.provider,
          models: [
            {
              id: 'claude-opus-5-5',
              label: 'Claude Opus 5.5',
              provider: 'anthropic',
              reasoning: true,
              thinkingLevels: ['off', 'low', 'high'],
            },
            { id: 'auto', label: 'auto', provider: 'cfrproxy', reasoning: false },
          ],
        });
      else if (m.type === 'agent_set_model_request') {
        agent.model = m.modelId;
        agent.modelProvider = m.provider;
        reply({ type: 'agent_set_model_response', payload: { id: m.modelId } });
      } else if (m.type === 'agent_set_thinking_request') {
        agent.thinkingLevel = m.level;
        reply({ type: 'agent_set_thinking_response', payload: { agentId: 'a1', level: m.level } });
      }
    });
  });
  const client = new PiStudioClient(`ws://127.0.0.1:${port}`);
  const adapter = new PiStudioAdapter(
    client,
    'a1',
    async () => {},
    () => [],
  );
  const s = { nativeSessionId: 'a1' } as any;
  try {
    assert.ok(adapter.capabilities.changeModel);
    const before = await adapter.models(s);
    assert.deepEqual(before.current, { provider: 'randy', model: 'randy/qengine' });
    assert.deepEqual(
      before.groups.map((g) => [g.id, g.models.map((m) => m.id)]),
      [
        ['anthropic', ['claude-opus-5-5']],
        ['cfrproxy', ['auto']],
        ['randy', ['randy/qengine']],
      ],
    );
    assert.deepEqual(before.groups[0].models[0].reasoningEfforts, ['off', 'low', 'high']);
    assert.equal(before.groups[1].models[0].reasoningEfforts, undefined);
    await assert.rejects(
      adapter.setModel(s, {
        provider: 'anthropic',
        model: 'claude-opus-5-5',
        reasoningEffort: 'max',
      }),
      /available pi model/,
    );
    const after = await adapter.setModel(s, {
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      reasoningEffort: 'high',
    });
    assert.deepEqual(after.current, {
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      reasoningEffort: 'high',
    });
    // Thinking-only change does not re-send the model.
    const n = calls.filter((c) => c.type === 'agent_set_model_request').length;
    await adapter.setModel(s, {
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      reasoningEffort: 'low',
    });
    assert.equal(calls.filter((c) => c.type === 'agent_set_model_request').length, n);
    assert.equal(agent.thinkingLevel, 'low');
  } finally {
    client.close();
    for (const c of wss.clients) c.terminate();
    await new Promise((r) => wss.close(r));
  }
});
