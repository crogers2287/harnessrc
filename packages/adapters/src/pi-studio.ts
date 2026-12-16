import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import {
  capabilities,
  DeliveryDeferred,
  type Adapter,
  type Interaction,
  type InteractionInput,
  type ModelCatalog,
  type ModelSelection,
  type Session,
  type SourceEvent,
  type Task,
} from '@harnessrc/protocol';

/**
 * pi-studio daemon client (WebSocket, protocol version 1).
 * Frames: {type:"hello"} first, then RPCs and pushes wrapped as {type:"session",message}.
 * Replies are matched by requestId; failures come back as message.type "rpc_error".
 * No Origin header is sent: the daemon refuses upgrades that carry one.
 */
export type PiStudioPush = Record<string, any> & { type: string };
export class PiStudioClient {
  private ws?: WebSocket;
  private opening?: Promise<WebSocket>;
  private pending = new Map<
    string,
    { resolve: (m: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  private listeners = new Set<(m: PiStudioPush) => void>();
  private reconnectListeners = new Set<() => void>();
  /** Changes on every new connection; subscriptions belong to one connection. */
  connection = 0;
  serverId?: string;
  version?: string;
  closed = false;
  constructor(
    public url: string,
    private password?: string,
    private clientId = `relay-gateway-${randomUUID()}`,
  ) {}
  onPush(fn: (m: PiStudioPush) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  onReconnect(fn: () => void) {
    this.reconnectListeners.add(fn);
    return () => this.reconnectListeners.delete(fn);
  }
  private open(): Promise<WebSocket> {
    if (this.ws?.readyState === WebSocket.OPEN) return Promise.resolve(this.ws);
    return (this.opening ??= new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(
        this.url,
        this.password ? [`pi-studio.bearer.${this.password}`] : [],
        {
          handshakeTimeout: 5000,
          maxPayload: 32 * 1024 * 1024,
          perMessageDeflate: false,
        },
      );
      const fail = (e: Error) => {
        clearTimeout(helloTimer);
        reject(e);
        ws.terminate();
      };
      const helloTimer = setTimeout(() => fail(new Error('pi-studio did not answer hello')), 8000);
      ws.on('open', () =>
        ws.send(
          JSON.stringify({
            type: 'hello',
            clientId: this.clientId,
            clientType: 'cli',
            protocolVersion: 1,
            platform: 'relay-gateway',
          }),
        ),
      );
      ws.on('message', (data) => {
        let frame: any;
        try {
          frame = JSON.parse(String(data));
        } catch {
          return;
        }
        if (frame.type === 'status' && frame.payload?.status === 'server_info') {
          clearTimeout(helloTimer);
          const reconnected = this.connection > 0;
          this.connection++;
          this.serverId = String(frame.payload.serverId ?? '');
          this.version = String(frame.payload.version ?? '');
          this.ws = ws;
          resolve(ws);
          if (reconnected) for (const fn of this.reconnectListeners) fn();
          return;
        }
        if (frame.type === 'ping')
          return ws.send(JSON.stringify({ type: 'pong', requestId: frame.requestId }));
        if (frame.type !== 'session' || !frame.message) return;
        const m = frame.message;
        const waiter = m.requestId ? this.pending.get(m.requestId) : undefined;
        if (waiter) {
          this.pending.delete(m.requestId);
          clearTimeout(waiter.timer);
          if (m.type === 'rpc_error')
            waiter.reject(new Error(`pi-studio ${m.code ?? 'error'}: ${m.message ?? ''}`));
          else waiter.resolve(m);
          return;
        }
        for (const fn of this.listeners) fn(m);
      });
      const drop = (e: Error) => {
        clearTimeout(helloTimer);
        if (this.ws === ws) this.ws = undefined;
        for (const [id, w] of this.pending) {
          clearTimeout(w.timer);
          w.reject(e);
          this.pending.delete(id);
        }
      };
      ws.on('unexpected-response', (_req, res) =>
        fail(new Error(`pi-studio refused the connection (HTTP ${res.statusCode})`)),
      );
      ws.on('error', (e) => {
        drop(e);
        reject(e);
      });
      ws.on('close', () => drop(new Error('pi-studio connection closed')));
    }).finally(() => {
      this.opening = undefined;
    }));
  }
  async rpc(message: Record<string, unknown> & { type: string }, timeoutMs = 15000) {
    if (this.closed) throw new Error('pi-studio client is closed');
    const ws = await this.open();
    const requestId = randomUUID();
    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`pi-studio did not answer ${message.type}`));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      ws.send(JSON.stringify({ type: 'session', message: { ...message, requestId } }));
    });
  }
  close() {
    this.closed = true;
    this.ws?.close();
  }
}

export function piStudioStatus(status: string, waiting = false): Session['status'] {
  if (waiting) return 'blocked';
  if (status === 'running' || status === 'initializing') return 'working';
  if (status === 'closed') return 'ended';
  return 'idle';
}

const toolName = (tool: any) =>
  tool?.kind === 'tool'
    ? String(tool.name ?? tool.toolName ?? 'tool')
    : String(tool?.kind ?? 'tool');
const toolInput = (tool: any) => {
  if (!tool || typeof tool !== 'object') return tool;
  const { output: _output, kind: _kind, ...input } = tool;
  return input;
};
const toolOutput = (tool: any, error?: unknown) => {
  const value = tool?.output ?? tool?.error ?? error ?? '';
  return typeof value === 'string' ? value : JSON.stringify(value);
};

/**
 * Turns daemon timeline items and live stream pushes into Relay events.
 * IDs are stable across reconnects: `pi:<timelineId>:...` for sequenced items and
 * `pi:<agentId>:tool:<callId>` for tool calls. Streaming text arrives as deltas
 * (`pi:<timelineId>:seq:<n>`); when the block closes, one assistant.message carries
 * the full text and replaces those deltas, so it lands where the stream was.
 */
export class PiStudioTimeline {
  timelineId?: string;
  seqEnd = -1;
  private out: SourceEvent[] = [];
  private block?: {
    kind: 'assistant_message' | 'reasoning';
    firstSeq: number;
    text: string;
    ids: string[];
    turnId?: string;
  };
  private turn = 0;
  constructor(public agentId: string) {}
  drain() {
    const out = this.out;
    this.out = [];
    return out;
  }
  private turnId() {
    return `${this.timelineId}:turn:${this.turn}`;
  }
  private emit(e: SourceEvent) {
    this.out.push(e);
  }
  private closeBlock(timestamp: string, finalText?: string) {
    const b = this.block;
    if (!b) return;
    this.block = undefined;
    const text = finalText ?? b.text;
    if (!text) return;
    this.emit({
      sourceId: `pi:${this.timelineId}:${b.kind}:${b.firstSeq}`,
      timestamp,
      turnId: b.turnId,
      kind: b.kind === 'reasoning' ? 'reasoning.summary' : 'assistant.message',
      data: {
        text,
        itemId: `pi:${this.timelineId}:${b.kind}:${b.firstSeq}`,
        replacesEventSourceIds: b.ids,
      },
    });
  }
  /** One daemon event. `seq` is absent for partial tool-call snapshots. */
  event(event: any, timestamp: string, seq: number | undefined) {
    if (!event || typeof event.kind !== 'string') return;
    if (seq !== undefined) this.seqEnd = Math.max(this.seqEnd, seq);
    const at = seq ?? `t${Date.parse(timestamp) || 0}`;
    const kind = event.kind;
    if (kind === 'assistant_message' || kind === 'reasoning') {
      if (this.block && this.block.kind !== kind) this.closeBlock(timestamp);
      const text = String(event.text ?? '');
      if (!this.block)
        this.block = { kind, firstSeq: Number(seq ?? 0), text: '', ids: [], turnId: this.turnId() };
      const id = `pi:${this.timelineId}:seq:${at}`;
      if (event.final) {
        // A final event carries the whole block (history) or closes a streamed one.
        this.closeBlock(timestamp, text.length >= this.block.text.length ? text : undefined);
        return;
      }
      this.block.text += text;
      this.block.ids.push(id);
      if (kind === 'assistant_message')
        this.emit({
          sourceId: id,
          timestamp,
          turnId: this.turnId(),
          kind: 'assistant.delta',
          data: { text, itemId: `pi:${this.timelineId}:${kind}:${this.block.firstSeq}` },
        });
      return;
    }
    this.closeBlock(timestamp);
    if (kind === 'user_message') {
      this.emit({
        sourceId: `pi:${this.timelineId}:user:${at}`,
        timestamp,
        kind: 'user.message',
        data: { text: String(event.text ?? '') },
      });
    } else if (kind === 'turn_started') {
      this.turn++;
      this.emit({
        sourceId: `pi:${this.timelineId}:turn:${at}`,
        timestamp,
        turnId: this.turnId(),
        kind: 'turn.started',
        data: {},
      });
    } else if (kind === 'turn_completed' || kind === 'turn_canceled') {
      this.emit({
        sourceId: `pi:${this.timelineId}:turn:${at}`,
        timestamp,
        turnId: this.turnId(),
        kind: 'turn.completed',
        data: { canceled: kind === 'turn_canceled' },
      });
    } else if (kind === 'turn_failed' || kind === 'error') {
      this.emit({
        sourceId: `pi:${this.timelineId}:${kind}:${at}`,
        timestamp,
        turnId: this.turnId(),
        kind: 'turn.failed',
        data: {
          text: String(event.error ?? event.message ?? event.text ?? 'pi-studio turn failed'),
        },
      });
    } else if (kind === 'tool_call') {
      const callId = String(event.callId ?? at);
      const base = `pi:${this.agentId}:tool:${callId}`;
      this.emit({
        sourceId: `${base}:input`,
        timestamp,
        turnId: this.turnId(),
        kind: 'tool.invocation',
        data: { toolCallId: callId, tool: toolName(event.tool), input: toolInput(event.tool) },
      });
      if ((event.status === 'completed' || event.status === 'error') && !event.partial)
        this.emit({
          sourceId: `${base}:output`,
          timestamp,
          turnId: this.turnId(),
          kind: 'tool.output',
          data: {
            toolCallId: callId,
            text: toolOutput(event.tool, event.error),
            isError: event.status === 'error',
          },
        });
    } else if (kind === 'compaction') {
      this.emit({
        sourceId: `pi:${this.timelineId}:compaction:${at}`,
        timestamp,
        kind: 'progress',
        data: { text: 'Context compacted' },
      });
    }
  }
  /** Collapsed history items from subscribe/fetch. Items at or below seqEnd were already seen. */
  items(items: any[]) {
    for (const item of items) {
      const end = Number(item.sourceSeqEnd ?? item.sourceSeq ?? -1);
      if (end <= this.seqEnd) continue;
      const start = Number(item.sourceSeqStart ?? item.sourceSeq ?? end);
      const events = item.events ?? (item.event ? [item.event] : []);
      events.forEach((e: any, i: number) => {
        // Collapsed blocks are complete; mark them final so they become one message each.
        const ev =
          e.kind === 'assistant_message' || e.kind === 'reasoning' ? { ...e, final: true } : e;
        this.event(ev, item.timestamp, Math.min(start + i, end));
      });
      this.seqEnd = Math.max(this.seqEnd, end);
    }
  }
}

type UiRequest = {
  requestId: string;
  agentId: string;
  method: string;
  expectsResponse: boolean;
  payload: any;
};
const answerable = ['confirm', 'select', 'input', 'editor'];

export class PiStudioAdapter implements Adapter {
  capabilities = capabilities([
    'readConversation',
    'streamConversation',
    'sendMessage',
    'steerActiveTurn',
    'queueTask',
    'interruptTurn',
    'answerQuestion',
    'approveAction',
    'rejectAction',
    'changeModel',
  ]);
  timeline: PiStudioTimeline;
  private subscribedOn = -1;
  private subscribing?: Promise<void>;
  private status = 'idle';
  private outcomes: ('completed' | 'failed')[] = [];
  private sent: string[] = [];
  private results = new Map<string, 'completed' | 'failed'>();
  constructor(
    private client: PiStudioClient,
    public agentId: string,
    private checkBinding: (s: Session) => Promise<void>,
    private uiRequests: () => UiRequest[],
  ) {
    this.timeline = new PiStudioTimeline(agentId);
  }
  setStatus(status: string) {
    this.status = status;
  }
  private early: PiStudioPush[] = [];
  /** A live push for this agent; buffered until the next read. */
  push(m: PiStudioPush) {
    if (m.type !== 'agent_stream' || m.agentId !== this.agentId) return;
    // Pushes can overtake the subscribe reply's continuation; hold them until the
    // timeline is known, then replay only what is newer than the history page.
    if (this.subscribedOn !== this.client.connection || !this.timeline.timelineId) {
      this.early.push(m);
      return;
    }
    if (typeof m.seq === 'number' && m.seq <= this.timeline.seqEnd) return;
    const kind = m.event?.kind;
    this.timeline.event(
      m.event,
      String(m.timestamp ?? new Date().toISOString()),
      typeof m.seq === 'number' ? m.seq : undefined,
    );
    if (kind === 'turn_completed' || kind === 'turn_canceled' || kind === 'turn_failed') {
      const outcome = kind === 'turn_failed' ? 'failed' : 'completed';
      const task = this.sent.shift();
      if (task) this.results.set(task, outcome);
    }
  }
  resubscribe() {
    this.subscribedOn = -1;
    this.early = [];
  }
  private async subscribe() {
    if (this.subscribedOn === this.client.connection && this.client.connection > 0) return;
    await (this.subscribing ??= (async () => {
      const known =
        this.timeline.timelineId && this.timeline.seqEnd >= 0
          ? { timelineId: this.timeline.timelineId, seqEnd: this.timeline.seqEnd }
          : undefined;
      const r = await this.client.rpc({
        type: 'agent_stream_subscribe_request',
        agentId: this.agentId,
        limit: 500,
        ...(known ? { known } : {}),
      });
      const res = r.payload ?? r;
      if (res.ok === false) throw new Error(`pi-studio could not open this session (${res.error})`);
      if (res.timelineId && res.timelineId !== this.timeline.timelineId) {
        // New or reset timeline (fork): start over; stable IDs dedupe what Relay already has.
        this.timeline = new PiStudioTimeline(this.agentId);
        this.timeline.timelineId = res.timelineId;
      }
      if (!res.unchanged && Array.isArray(res.items)) this.timeline.items(res.items);
      this.subscribedOn = this.client.connection;
      const early = this.early;
      this.early = [];
      for (const m of early) this.push(m);
    })().finally(() => {
      this.subscribing = undefined;
    }));
  }
  async read(_s: Session) {
    await this.subscribe();
    return this.timeline.drain();
  }
  async turnState(_s: Session): Promise<Session['status']> {
    return piStudioStatus(
      this.status,
      this.uiRequests().some((r) => r.expectsResponse),
    );
  }
  async send(s: Session, task: Task) {
    await this.checkBinding(s);
    if (this.status === 'running' || this.status === 'initializing')
      throw new DeliveryDeferred('pi is busy. Steer the current turn or wait for it to finish.');
    const r = await this.client.rpc({
      type: 'send_agent_prompt',
      agentId: this.agentId,
      prompt: task.prompt,
      clientMessageId: task.id,
    });
    if ((r.payload?.agentId ?? r.agentId) !== this.agentId)
      throw new Error('pi-studio did not confirm this message');
    this.sent.push(task.id);
    this.status = 'running';
    return { correlation: task.id };
  }
  async reconcile(_s: Session, task: Task) {
    return this.results.get(task.id) ?? (task.status === 'uncertain' ? 'uncertain' : 'running');
  }
  async steer(s: Session, prompt: string) {
    await this.checkBinding(s);
    await this.client.rpc({ type: 'steer_agent_request', agentId: this.agentId, message: prompt });
  }
  async interrupt(s: Session) {
    await this.checkBinding(s);
    const r = await this.client.rpc({ type: 'interrupt_agent', agentId: this.agentId });
    if ((r.payload?.ok ?? r.ok) === false) throw new Error('pi-studio did not stop the turn');
  }
  private async agentInfo() {
    const listed = await this.client.rpc({ type: 'list_agents_request' });
    const agent = (listed.payload?.agents ?? listed.agents ?? []).find(
      (a: any) => a.agentId === this.agentId,
    );
    if (!agent) throw new Error('pi-studio no longer has this session');
    return agent;
  }
  async models(_s: Session): Promise<ModelCatalog> {
    const agent = await this.agentInfo();
    const listed = await this.client.rpc({
      type: 'list_provider_models',
      provider: agent.provider ?? 'pi',
      agentId: this.agentId,
      ...(agent.cwd ? { cwd: agent.cwd } : {}),
    });
    const groups = new Map<string, ModelCatalog['groups'][number]>();
    const add = (provider: string, m: ModelCatalog['groups'][number]['models'][number]) => {
      const group = groups.get(provider) ?? { id: provider, name: provider, models: [] };
      group.models.push(m);
      groups.set(provider, group);
    };
    for (const m of listed.payload?.models ?? listed.models ?? [])
      add(String(m.provider), {
        id: String(m.id),
        name: String(m.label ?? m.id),
        reasoningEfforts:
          m.reasoning && Array.isArray(m.thinkingLevels) ? m.thinkingLevels : undefined,
      });
    const current: ModelSelection | undefined = agent.model
      ? {
          provider: String(agent.modelProvider ?? ''),
          model: String(agent.model),
          ...(agent.thinkingLevel ? { reasoningEffort: String(agent.thinkingLevel) } : {}),
        }
      : undefined;
    // pi can run a model its catalogue does not list (a custom provider); keep it selectable.
    if (current && !groups.get(current.provider)?.models.some((m) => m.id === current.model))
      add(current.provider, { id: current.model, name: current.model });
    let fallback = current;
    if (!fallback) {
      const d = await this.client.rpc({
        type: 'resolve_default_model',
        provider: agent.provider ?? 'pi',
        cwd: agent.cwd ?? '',
      });
      const r = d.payload ?? d;
      fallback = {
        provider: String(r.modelProvider ?? ''),
        model: String(r.model ?? ''),
        ...(r.thinkingLevel ? { reasoningEffort: String(r.thinkingLevel) } : {}),
      };
    }
    return { groups: [...groups.values()], current, default: fallback };
  }
  async setModel(s: Session, selection: ModelSelection) {
    await this.checkBinding(s);
    const catalog = await this.models(s);
    const option = catalog.groups
      .find((g) => g.id === selection.provider)
      ?.models.find((m) => m.id === selection.model);
    if (
      !option ||
      (selection.reasoningEffort && !option.reasoningEfforts?.includes(selection.reasoningEffort))
    )
      throw new Error('Choose an available pi model');
    const now = catalog.current;
    if (now?.provider !== selection.provider || now?.model !== selection.model)
      await this.client.rpc({
        type: 'agent_set_model_request',
        agentId: this.agentId,
        provider: selection.provider,
        modelId: selection.model,
      });
    if (selection.reasoningEffort)
      await this.client.rpc({
        type: 'agent_set_thinking_request',
        agentId: this.agentId,
        level: selection.reasoningEffort,
      });
    const after = await this.models(s);
    if (
      after.current?.provider !== selection.provider ||
      after.current?.model !== selection.model ||
      (selection.reasoningEffort && after.current?.reasoningEffort !== selection.reasoningEffort)
    )
      throw new Error('pi-studio did not confirm the model change');
    return after;
  }
  async interactions(_s: Session): Promise<InteractionInput[]> {
    return this.uiRequests()
      .filter(
        (r) => r.agentId === this.agentId && r.expectsResponse && answerable.includes(r.method),
      )
      .map((r) => {
        const p = r.payload ?? {};
        const title = [p.title, p.message].filter(Boolean).join('\n');
        if (r.method === 'confirm')
          return {
            nativeRequestId: r.requestId,
            route: 'pi-studio-ui',
            type: 'command-approval' as const,
            prompt: title || 'Confirm?',
            choices: [
              { id: 'yes', label: 'Yes' },
              { id: 'no', label: 'No' },
            ],
            responseSchema: { type: 'string', enum: ['yes', 'no'] },
            expiresAt: '9999-12-31T23:59:59.999Z',
            metadata: { method: r.method },
          };
        if (r.method === 'select') {
          const options: string[] = (p.options ?? []).map(String);
          return {
            nativeRequestId: r.requestId,
            route: 'pi-studio-ui',
            type: 'command-approval' as const,
            prompt: title || 'Choose an option',
            choices: options.map((o, i) => ({ id: String(i), label: o })),
            responseSchema: { type: 'string', enum: options.map((_, i) => String(i)) },
            expiresAt: '9999-12-31T23:59:59.999Z',
            metadata: { method: r.method, options },
          };
        }
        return {
          nativeRequestId: r.requestId,
          route: 'pi-studio-ui',
          type: 'free-text' as const,
          prompt: title || 'pi needs an answer',
          choices: [],
          responseSchema: { type: 'string', minLength: 1 },
          expiresAt: '9999-12-31T23:59:59.999Z',
          metadata: { method: r.method, placeholder: p.placeholder, prefill: p.prefill },
        };
      });
  }
  validateInteractionResponse(_s: Session, interaction: Interaction, response: unknown) {
    piStudioUiResponse(interaction, response);
  }
  async respond(s: Session, interaction: Interaction, response: unknown) {
    await this.checkBinding(s);
    if (!this.uiRequests().some((r) => r.requestId === interaction.nativeRequestId))
      throw new Error('pi is no longer waiting for this answer');
    const r = await this.client.rpc({
      type: 'agent_ui_respond_request',
      uiRequestId: interaction.nativeRequestId,
      response: piStudioUiResponse(interaction, response),
    });
    if ((r.payload?.ok ?? r.ok) === false)
      throw new Error(
        `pi-studio did not accept the answer (${r.payload?.error ?? r.error ?? 'unknown'})`,
      );
  }
}

/** Maps a Relay answer to the daemon's {value|confirmed|cancelled} response, rejecting anything not offered. */
export function piStudioUiResponse(interaction: Pick<Interaction, 'metadata'>, response: unknown) {
  const method = interaction.metadata.method;
  if (method === 'confirm') {
    if (response !== 'yes' && response !== 'no') throw new Error('Answer Yes or No');
    return { confirmed: response === 'yes' };
  }
  if (method === 'select') {
    const options = (interaction.metadata.options as string[]) ?? [];
    const index = typeof response === 'string' && /^\d+$/.test(response) ? Number(response) : -1;
    if (index < 0 || index >= options.length) throw new Error('Choose an offered option');
    return { value: options[index] };
  }
  if (typeof response !== 'string' || !response.trim()) throw new Error('Enter an answer');
  return { value: response };
}
