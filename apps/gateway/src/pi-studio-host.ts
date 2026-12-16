import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import type { Store } from '@harnessrc/storage';
import type { Session } from '@harnessrc/protocol';
import {
  PiStudioAdapter,
  PiStudioClient,
  piStudioStatus,
  type PiStudioPush,
} from '../../../packages/adapters/src/pi-studio.ts';

export const piStudioHostSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  /** ws:// or wss:// URL of the pi-studio daemon, e.g. ws://127.0.0.1:6767 */
  url: z.string().regex(/^wss?:\/\/[^/]+\/?$/),
  /** Name of an environment variable holding the daemon password, when one is set. */
  passwordEnv: z.string().optional(),
});
type UiRequest = {
  requestId: string;
  agentId: string;
  method: string;
  expectsResponse: boolean;
  payload: any;
};
const agentSchema = z.object({
  agentId: z.string(),
  status: z.string(),
  title: z.string().nullish(),
  cwd: z.string().nullish(),
  lastActivity: z.number().nullish(),
  model: z.string().nullish(),
});

/** Publishes a pi-studio daemon's agents as Relay sessions and routes its pushes to adapters. */
export class PiStudioHost {
  native: PiStudioClient;
  adapters = new Map<string, PiStudioAdapter>();
  connected = false;
  diagnostic?: string;
  private byAgent = new Map<string, string>();
  private ui = new Map<string, UiRequest>();
  private refreshing?: Promise<void>;
  constructor(
    public config: z.infer<typeof piStudioHostSchema>,
    private store: Store,
  ) {
    const password = config.passwordEnv ? process.env[config.passwordEnv] : undefined;
    this.native = new PiStudioClient(config.url, password);
    this.native.onPush((m) => this.push(m));
    this.native.onReconnect(() => {
      for (const a of this.adapters.values()) a.resubscribe();
      void this.refresh();
    });
  }
  sessionId(agentId: string) {
    return createHash('sha256')
      .update(JSON.stringify([this.config.id, 'pi-studio', agentId]))
      .digest('hex')
      .slice(0, 32);
  }
  private uiFor = (agentId: string) => () =>
    [...this.ui.values()].filter((r) => r.agentId === agentId);
  private push(m: PiStudioPush) {
    if (m.type === 'agent_stream') {
      const id = this.byAgent.get(String(m.agentId));
      if (id) this.adapters.get(id)?.push(m);
    } else if (m.type === 'agent_update') {
      const agent = m.payload?.agent ?? m.agent ?? m.payload ?? m;
      const agentId = String(agent.agentId ?? m.agentId ?? '');
      const id = this.byAgent.get(agentId);
      if (id && typeof agent.status === 'string') {
        this.adapters.get(id)?.setStatus(agent.status);
        this.saveStatus(id, agentId, agent.status);
      } else if (!id) void this.refresh();
      if (id && typeof agent.model === 'string') this.saveModel(id, agent.model);
    } else if (m.type === 'agent_ui_request') {
      const r = m.payload ?? m;
      if (r.requestId && r.agentId)
        this.ui.set(String(r.requestId), {
          requestId: String(r.requestId),
          agentId: String(r.agentId),
          method: String(r.method),
          expectsResponse: !!r.expectsResponse,
          payload: r.payload ?? {},
        });
    } else if (m.type === 'agent_ui_resolved') {
      const r = m.payload ?? m;
      this.ui.delete(String(r.requestId ?? r.uiRequestId ?? ''));
    } else if (['agent_archived', 'agent_deleted', 'agent_created'].includes(m.type)) {
      void this.refresh();
    }
  }
  private saveModel(id: string, model: string) {
    const s = this.store.sessions().find((x) => x.id === id);
    if (!s || s.model === model) return;
    s.model = model;
    s.modelUpdatedAt = new Date().toISOString();
    this.store.saveSession(s);
  }
  private saveStatus(id: string, agentId: string, status: string) {
    const s = this.store.sessions().find((x) => x.id === id);
    if (!s) return;
    const waiting = [...this.ui.values()].some((r) => r.agentId === agentId && r.expectsResponse);
    const next = piStudioStatus(status, waiting);
    if (s.status !== next) {
      s.status = next;
      s.lastActivity = new Date().toISOString();
      this.store.saveSession(s);
    }
  }
  refresh() {
    return (this.refreshing ??= this.refreshNative().finally(() => {
      this.refreshing = undefined;
    }));
  }
  private async refreshNative() {
    try {
      const listed = await this.native.rpc({ type: 'list_agents_request' });
      const agents = z.array(agentSchema).parse(listed.payload?.agents ?? listed.agents);
      const uiList = await this.native.rpc({ type: 'agent_ui_list_request' });
      this.ui.clear();
      for (const r of (uiList.payload ?? uiList).pending ?? [])
        this.ui.set(String(r.requestId), {
          requestId: String(r.requestId),
          agentId: String(r.agentId),
          method: String(r.method),
          expectsResponse: !!r.expectsResponse,
          payload: r.payload ?? {},
        });
      this.connected = true;
      this.diagnostic = undefined;
      const generation = this.native.serverId || this.config.id;
      const seen = new Set<string>();
      for (const a of agents) {
        const id = this.sessionId(a.agentId);
        seen.add(id);
        this.byAgent.set(a.agentId, id);
        const adapter =
          this.adapters.get(id) ??
          new PiStudioAdapter(
            this.native,
            a.agentId,
            (s) => this.assertBinding(s),
            this.uiFor(a.agentId),
          );
        adapter.setStatus(a.status);
        this.adapters.set(id, adapter);
        const old = this.store.sessions().find((s) => s.id === id);
        const cwd = a.cwd ?? '';
        const waiting = [...this.ui.values()].some(
          (r) => r.agentId === a.agentId && r.expectsResponse,
        );
        const session: Session = {
          id,
          hostId: this.config.id,
          harness: 'pi-studio',
          nativeSessionId: a.agentId,
          nativeSessionKind: 'id',
          terminalId: `pi-studio:${a.agentId}`,
          paneId: '',
          workspaceId: this.config.id,
          project: cwd ? path.basename(cwd) : 'pi',
          sessionName: a.title || old?.sessionName || 'pi session',
          cwd,
          status: piStudioStatus(a.status, waiting),
          ownership: 'gateway-native',
          presence: 'live',
          capabilities: adapter.capabilities,
          lastActivity: new Date(a.lastActivity ?? Date.now()).toISOString(),
          preview: old?.preview ?? '',
          generation,
          connected: true,
          queuePaused: old?.queuePaused ?? false,
          model: a.model ?? undefined,
        };
        this.store.saveSession(session);
      }
      for (const s of this.store
        .sessions()
        .filter((s) => s.hostId === this.config.id && !seen.has(s.id))) {
        s.connected = false;
        s.status = 'ended';
        this.store.saveSession(s);
        this.adapters.delete(s.id);
      }
    } catch (error) {
      this.connected = false;
      this.diagnostic = (error as Error).message;
      for (const s of this.store.sessions().filter((s) => s.hostId === this.config.id)) {
        if (!s.connected && s.status === 'offline') continue;
        s.connected = false;
        s.status = 'offline';
        s.diagnostic = this.diagnostic;
        this.store.saveSession(s);
      }
    }
  }
  /** Fails closed unless this exact daemon instance still owns the agent. */
  async assertBinding(s: Session) {
    if (
      !this.connected ||
      s.hostId !== this.config.id ||
      s.harness !== 'pi-studio' ||
      !this.adapters.has(s.id) ||
      s.generation !== (this.native.serverId || this.config.id) ||
      this.sessionId(s.nativeSessionId) !== s.id
    )
      throw new Error('pi-studio session owner changed; refresh the session');
    const listed = await this.native.rpc({ type: 'list_agents_request' });
    const agents: { agentId: string }[] = listed.payload?.agents ?? listed.agents ?? [];
    if (!agents.some((a) => a.agentId === s.nativeSessionId))
      throw new Error('pi-studio no longer has this session');
  }
  close() {
    this.native.close();
  }
}
