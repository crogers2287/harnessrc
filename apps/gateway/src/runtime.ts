import { ClaudeQuestions } from './claude-questions.ts';
import { answeredBlock, lastProgress } from './terminal-prompt.ts';
import { ClaudeGoals } from '../../../packages/adapters/src/transcripts.ts';
import { SubagentReader } from '../../../packages/adapters/src/subagents.ts';
import {
  claudeProjectDir,
  teamLeadFromConfig,
  teamMarker,
} from '../../../packages/adapters/src/claude-teams.ts';
import path from 'node:path';
import { CodexExecWorkers } from './codex-exec-workers.ts';
import { importNativeImage } from './artifacts.ts';
import { ClaudeSteering } from './claude-steering.ts';
import { DshHost } from './dsh-host.ts';
import { ZcodeHost } from './zcode-host.ts';
import { PiStudioHost } from './pi-studio-host.ts';
import { CodexLinks } from './codex-links.ts';
import { CodexDaemon } from '../../../packages/adapters/src/codex-daemon.ts';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { matchesTaskReceipt, capabilities, type Session, type Adapter } from '@harnessrc/protocol';
import { Store } from '@harnessrc/storage';
import { Attachments } from '../../../packages/storage/src/attachments.ts';
import { HerdrClient, sessionFromAgent } from '@harnessrc/herdr';
import {
  JsonlAdapter,
  HerdrCliAdapter,
  HermesAdapter,
  OpenCodeAdapter,
  CodexBridgeAdapter,
  bridgeRequest,
} from '@harnessrc/adapters';
import { TaskQueue } from '@harnessrc/task-queue';
import { InteractionBroker } from '@harnessrc/interaction-broker';
import type { Config } from './config.ts';
import { prune } from './prune.ts';
import type { ClaudeModels } from './claude-model.ts';
import type { ClaudePermissions } from './claude-permissions.ts';
import type { PiModels } from './pi-model.ts';
export class Runtime extends EventEmitter {
  subagents: SubagentReader;
  execWorkers: CodexExecWorkers;
  claudeQuestions = new ClaudeQuestions(this);
  claudeSteering = new ClaudeSteering(this);
  /** Set by the server once the launcher exists. */
  claudeModels?: ClaudeModels;
  claudePermissions?: ClaudePermissions;
  piModels?: PiModels;
  private claudeGoals: ClaudeGoals;
  dshHosts = new Map<string, DshHost>();
  zcodeHosts = new Map<string, ZcodeHost>();
  piStudioHosts = new Map<string, PiStudioHost>();
  clients = new Map<string, HerdrClient>();
  private codexLinks = new Map<string, CodexLinks>();
  adapters = new Map<string, Adapter>();
  queue: TaskQueue;
  attachments: Attachments;
  broker: InteractionBroker;
  private interval?: NodeJS.Timeout;
  private pruneTimer?: NodeJS.Timeout;
  private conversationTimer?: NodeJS.Timeout;
  private reading = new Map<string, Promise<void>>();
  private refreshing = new Set<string>();
  private tickBusy = false;
  /** Read/delivery failures from tick(); refresh() rebuilds sessions and must keep them. */
  private tickErrors = new Map<string, { message: string; at: number }>();
  constructor(
    public store: Store,
    public config: Config,
  ) {
    super();
    this.claudeGoals = new ClaudeGoals(config.transcripts.claude);
    this.execWorkers = new CodexExecWorkers(
      store,
      new Set(config.hosts.filter((h) => h.localFiles).map((h) => h.id)),
    );
    this.subagents = new SubagentReader(config.transcripts, (s) => this.execWorkers.list(s));
    for (const s of store.sessions()) {
      s.connected = false;
      s.status = 'offline';
      store.saveSession(s);
    }
    for (const h of config.hosts) {
      const client = new HerdrClient(h.id, h.socket, h.name);
      this.clients.set(h.id, client);
      client.on('connected', () => void this.refresh(h.id));
      client.on('invalidate', () => void this.refresh(h.id));
      client.on('disconnected', () => {
        for (const s of store.sessions().filter((s) => s.hostId === h.id)) {
          s.connected = false;
          s.status = 'offline';
          store.saveSession(s);
        }
        this.emit('change');
      });
    }
    for (const daemon of config.codexDaemons)
      this.codexLinks.set(
        daemon.hostId,
        new CodexLinks(daemon.hostId, store, new CodexDaemon(daemon.socket)),
      );
    this.attachments = new Attachments(store, config.dataDir);
    for (const host of config.dsh ?? []) {
      if (this.clients.has(host.id) || this.dshHosts.has(host.id))
        throw new Error('DSH host IDs must be unique');
      this.dshHosts.set(host.id, new DshHost(host, store, this.attachments));
    }
    for (const host of config.zcode ?? []) {
      if (this.clients.has(host.id) || this.dshHosts.has(host.id) || this.zcodeHosts.has(host.id))
        throw new Error('Zcode host IDs must be unique');
      this.zcodeHosts.set(host.id, new ZcodeHost(host, store));
    }
    for (const host of config.piStudio ?? []) {
      if (
        this.clients.has(host.id) ||
        this.dshHosts.has(host.id) ||
        this.zcodeHosts.has(host.id) ||
        this.piStudioHosts.has(host.id)
      )
        throw new Error('pi-studio host IDs must be unique');
      this.piStudioHosts.set(host.id, new PiStudioHost(host, store));
    }
    this.queue = new TaskQueue(
      store,
      (id) => this.adapters.get(id),
      (id, files, prompt) => {
        for (const file of files) this.attachments.get(store.session(id), file);
        if (
          this.attachments.prompt(store.session(id), {
            id: '00000000-0000-0000-0000-000000000000',
            prompt,
            attachments: files,
          }).length > 32000
        )
          throw new Error('Message and file references exceed the agent input limit');
      },
    );
    this.broker = new InteractionBroker(
      store,
      (id) => this.adapters.get(id),
      (s) => this.assertBinding(s),
      (i, response) => {
        if (i.metadata.questionFormat === 'choice-batch') this.claudeQuestions.answers(i, response);
      },
    );
  }
  async assertBinding(s: Session) {
    if (this.zcodeHosts.has(s.hostId)) return this.zcodeHosts.get(s.hostId)!.assertBinding(s);
    if (this.piStudioHosts.has(s.hostId)) return this.piStudioHosts.get(s.hostId)!.assertBinding(s);
    if (this.dshHosts.has(s.hostId)) return this.dshHosts.get(s.hostId)!.assertBinding(s);
    await this.clients.get(s.hostId)!.assertBinding(s);
    if (s.processIdentity) {
      const { process_info } = await this.clients
        .get(s.hostId)!
        .request('pane.process_info', { pane_id: s.paneId });
      if (processIdentity(process_info) !== s.processIdentity)
        throw new Error('Herdr process replaced');
    }
    if (!this.store.session(s.id).connected || this.store.session(s.id).generation !== s.generation)
      throw new Error('Session binding changed');
  }
  start() {
    for (const c of this.clients.values()) c.start();
    this.interval = setInterval(() => void this.tick(), 700);
    // Transcript ingestion must progress even while discovery or native controls wait.
    this.conversationTimer = setInterval(() => void this.readConversations(), 700);
    this.pruneTimer = setInterval(() => void this.prune(), 3_600_000);
  }
  async prune() {
    try {
      const result = await prune(this.store, this.clients);
      if (result.archived.length || result.closed.length) this.emit('change');
    } catch (error) {
      console.warn(`prune failed: ${(error as Error).message}`);
    }
  }
  async refresh(hostId: string) {
    if (this.refreshing.has(hostId)) return;
    this.refreshing.add(hostId);
    try {
      const client = this.clients.get(hostId)!;
      if (!client.host.connected) return;
      const snapshot = await client.snapshot();
      const linker = this.codexLinks.get(hostId);
      if (linker) {
        try {
          snapshot.agents = await linker.refresh(client, snapshot.agents);
          if (linker.diagnostic) client.host.diagnostic = `Codex binding: ${linker.diagnostic}`;
          else if (client.host.diagnostic?.startsWith('Codex binding:'))
            client.host.diagnostic = undefined;
        } catch (error) {
          client.host.diagnostic = (error as Error).message;
          // Fail closed on daemon failures, including stale IDs previously reported to Herdr.
          snapshot.agents = linker.unavailable(snapshot.agents);
        }
      }
      const seen = new Set<string>();
      const counts = new Map<string, number>();
      for (const a of snapshot.agents) {
        const s = sessionFromAgent(
          hostId,
          a,
          snapshot.workspaces.find((w) => w.workspace_id === a.workspace_id)?.label ?? 'Workspace',
        );
        counts.set(s.id, (counts.get(s.id) ?? 0) + 1);
      }
      for (const a of snapshot.agents) {
        const s = sessionFromAgent(
          hostId,
          a,
          snapshot.workspaces.find((w) => w.workspace_id === a.workspace_id)?.label ?? 'Workspace',
        );
        if (a.name?.startsWith('relay-')) {
          const launch = this.store.db
            .prepare(
              "SELECT body FROM launches WHERE json_extract(receipt,'$.terminalId')=? AND json_extract(receipt,'$.hostId')=?",
            )
            .get(s.terminalId, s.hostId);
          if (launch) {
            const created = JSON.parse(launch.body as string);
            if (a.name === `relay-${created.requestId.replaceAll('-', '').slice(0, 24)}`)
              s.sessionName = created.name;
          }
        }
        s.tabName = snapshot.tabs.find((t) => t.tab_id === a.tab_id)?.label;
        if (a.name?.startsWith('relay-swap-')) {
          const swap = this.store.db
            .prepare(
              "SELECT id,session_id FROM provider_swaps WHERE json_extract(receipt,'$.terminalId')=?",
            )
            .get(s.terminalId);
          if (swap && a.name === `relay-swap-${String(swap.id).replaceAll('-', '').slice(0, 20)}`) {
            const original = this.store.session(String(swap.session_id));
            const savedName = this.store.db
              .prepare('SELECT name FROM session_preferences WHERE session_id=?')
              .get(original.id)?.name;
            s.sessionName = String(savedName || original.sessionName || original.project);
          }
        }
        s.paneName = snapshot.panes.find((p) => p.pane_id === a.pane_id)?.label;
        seen.add(s.id);
        const old = this.store.sessions().find((x) => x.id === s.id);
        if (old) {
          s.lastActivity = old.lastActivity;
          s.preview = old.preview;
          s.queuePaused = old.queuePaused;
          s.model = old.model;
          s.modelUpdatedAt = old.modelUpdatedAt;
        }
        const nativeModel = this.codexLinks.get(hostId)?.model(s.terminalId);
        if (
          nativeModel?.model &&
          (!s.modelUpdatedAt || nativeModel.modelUpdatedAt! >= s.modelUpdatedAt)
        )
          Object.assign(s, nativeModel);
        let adapter: Adapter | undefined;
        try {
          const { process_info } = await client.request('pane.process_info', { pane_id: s.paneId });
          s.processIdentity = processIdentity(process_info);
          const foregroundOwner =
            process_info.foreground_processes?.find((p: any) => p.name === s.harness) ??
            process_info.foreground_processes?.find(
              (p: any) => p.pid === process_info.foreground_process_group_id,
            );
          s.cwd = foregroundOwner?.cwd || a.cwd || a.foreground_cwd || '';
          s.generation = createHash('sha256')
            .update(`${s.generation}:${s.processIdentity}`)
            .digest('hex');
        } catch {
          s.diagnostic =
            'Process identity unavailable; native turn control requires a verifiable owner.';
        }
        const bridge = this.config.bridges.find(
          (b) => b.hostId === hostId && b.nativeSessionId === s.nativeSessionId,
        );
        if (bridge) {
          adapter =
            this.adapters.get(s.id) ??
            new CodexBridgeAdapter(
              bridge.socket,
              (session) => this.assertBinding(session),
              this.config.hosts.find((h) => h.id === hostId)?.localFiles
                ? (session, task) => this.attachments.prompt(session, task)
                : undefined,
            );
          try {
            const native = await bridgeRequest(bridge.socket, 'snapshot', {
              sessionId: s.nativeSessionId,
              includeEvents: false,
            });
            if (native.sessionId !== s.nativeSessionId)
              throw new Error('Bridge native identity mismatch');
            s.ownership = 'gateway-native';
            s.status = native.status;
            adapter.capabilities = capabilities(
              Object.entries(native.capabilities ?? {})
                .filter(([, value]) => value)
                .map(([key]) => key) as any,
            );
            adapter.capabilities.attachFiles =
              !!this.config.hosts.find((h) => h.id === hostId)?.localFiles &&
              adapter.capabilities.sendMessage;
            s.capabilities = s.processIdentity
              ? adapter.capabilities
              : capabilities(['readConversation', 'streamConversation']);
          } catch (e) {
            s.diagnostic = (e as Error).message;
            s.connected = false;
          }
        } else if (a.agent_session) {
          adapter = this.adapters.get(s.id);
          if (!adapter) {
            if (['claude', 'codex', 'omp', 'pi'].includes(s.harness))
              adapter = new JsonlAdapter(
                this.config.transcripts[s.harness as 'claude' | 'codex' | 'omp' | 'pi'],
                s.harness as 'claude' | 'codex' | 'omp' | 'pi',
              );
            if (s.harness === 'hermes') adapter = new HermesAdapter(this.config.transcripts.hermes);
            if (s.harness === 'opencode' && this.config.opencode[hostId]) {
              const oc = this.config.opencode[hostId];
              adapter = new OpenCodeAdapter(
                oc.endpoint,
                oc.authorizationEnv ? process.env[oc.authorizationEnv] : undefined,
              );
            }
          }
          if (
            adapter &&
            s.processIdentity &&
            ['claude', 'codex', 'omp', 'pi'].includes(s.harness)
          ) {
            // Refresh native callbacks as links appear/disappear, preserving the reader cursor.
            adapter = new HerdrCliAdapter(
              adapter instanceof HerdrCliAdapter ? adapter.reader : adapter,
              client,
              this.store,
              (session) => this.assertBinding(session),
              this.config.hosts.find((h) => h.id === hostId)?.localFiles
                ? (session, task) => this.attachments.prompt(session, task)
                : undefined,
              s.harness === 'codex' && this.codexLinks.has(hostId)
                ? (session) => this.codexLinks.get(hostId)!.assertDelivery(client, session)
                : undefined,
              s.harness === 'claude'
                ? (session, prompt, _images, input) =>
                    this.claudeSteering.submit(session, prompt, input)
                : this.codexLinks.get(hostId)?.hasLink(s)
                  ? (session, prompt, images) =>
                      this.codexLinks.get(hostId)!.steer(client, session, prompt, images)
                  : undefined,
              this.codexLinks.get(hostId)?.hasLink(s)
                ? (session) => this.codexLinks.get(hostId)!.turnState(client, session)
                : undefined,
              this.codexLinks.get(hostId)?.hasLink(s)
                ? (session) => this.codexLinks.get(hostId)!.interrupt(client, session)
                : undefined,
              this.codexLinks.get(hostId)?.hasLink(s)
                ? this.codexLinks.get(hostId)!.settings(
                    client,
                    (session, task) => this.attachments.prompt(session, task),
                    (session, task) => this.attachments.imagePaths(session, task.attachments),
                  )
                : undefined,
            );
          }
          if (
            adapter &&
            s.harness === 'claude' &&
            this.config.hosts.find((h) => h.id === hostId)?.localFiles
          )
            adapter.goal = (session) => this.claudeGoals.read(session);
          if (adapter && !adapter.models && s.harness === 'claude' && this.claudeModels) {
            const models = this.claudeModels;
            adapter.models = (session) => models.models(session);
            adapter.setModel = (session, value) => models.setModel(session, value);
            adapter.capabilities.changeModel = true;
          }
          if (adapter && !adapter.permissions && s.harness === 'claude' && this.claudePermissions) {
            const permissions = this.claudePermissions;
            adapter.permissions = (session) => permissions.permissions(session);
            adapter.setPermissions = (session, value, expected) =>
              permissions.setPermissions(session, value, expected);
          }
          if (
            adapter &&
            !adapter.models &&
            s.harness === 'pi' &&
            this.piModels &&
            this.config.hosts.find((h) => h.id === hostId)?.localFiles
          ) {
            const models = this.piModels;
            adapter.models = (session) => models.models(session);
            adapter.setModel = (session, value) => models.setModel(session, value);
            adapter.capabilities.changeModel = true;
          }
          s.capabilities = adapter?.capabilities ?? capabilities([]);
          if (s.harness === 'claude')
            s.capabilities = {
              ...s.capabilities,
              steerActiveTurn: this.claudeSteering.available(s),
            };
          s.ownership = 'herdr-cli';
          s.diagnostic = s.capabilities.steerActiveTurn
            ? undefined
            : s.harness === 'codex'
              ? 'Connecting live controls. You can queue a follow-up while Relay reconnects.'
              : s.harness === 'claude'
                ? 'Live steering is not connected. Queue a follow-up or send when the agent is ready.'
                : undefined;
          if (
            s.harness === 'claude' &&
            this.store
              .interactions(s.id)
              .some(
                (i) =>
                  i.route === 'claude-hook' && i.status === 'pending' && i.leaseUntil > Date.now(),
              )
          ) {
            s.capabilities = {
              ...s.capabilities,
              answerQuestion: true,
              approveAction: true,
              rejectAction: true,
            };
          }
        } else s.diagnostic = 'Herdr has not reported a native session identity yet.';
        s.diagnostic ??= this.tickErrors.get(s.id)?.message;
        if (counts.get(s.id)! > 1) {
          s.connected = false;
          s.capabilities = capabilities(['readConversation']);
          s.diagnostic = 'Multiple live processes report this native session; control disabled.';
        }
        if (old && old.generation !== s.generation) {
          for (const i of this.store
            .interactions(s.id)
            .filter((i) => ['pending', 'answered', 'responding'].includes(i.status))) {
            i.status = 'stale';
            this.store.saveInteraction(i);
          } /* Queue generation checks prevent delivery to replacements. */
        }
        if (s.status !== 'blocked') this.blockedSince.delete(s.id);
        else {
          if (!this.blockedSince.has(s.id)) this.blockedSince.set(s.id, Date.now());
          // Herdr can keep reporting a prompt that was already answered here.
          if (this.blockAnswered(s.id)) s.status = 'working';
        }
        await this.linkTeammate(s);
        s.parentSessionId ??= old?.parentSessionId;
        this.store.saveSession(s);
        if (adapter) this.adapters.set(s.id, adapter);
      }
      for (const s of this.store.sessions().filter((s) => s.hostId === hostId && !seen.has(s.id))) {
        s.status = 'ended';
        s.connected = false;
        if (!s.parentSessionId) await this.linkTeammate(s);
        this.store.saveSession(s);
      }
      this.emit('change');
    } catch (e) {
      const client = this.clients.get(hostId)!;
      client.host.diagnostic = (e as Error).message;
      for (const s of this.store.sessions().filter((s) => s.hostId === hostId)) {
        s.connected = false;
        s.status = 'offline';
        this.store.saveSession(s);
      }
    } finally {
      this.refreshing.delete(hostId);
    }
  }
  /**
   * Claude Code agent-team teammates that run as their own process (one Herdr pane each) name
   * their team in their transcript; the team names its lead. Nest them under the lead's session.
   */
  private async linkTeammate(s: Session) {
    if (s.harness !== 'claude' || s.nativeSessionKind !== 'id' || !s.cwd) return;
    if (!/^[0-9a-f-]{36}$/.test(s.nativeSessionId)) return;
    const root = this.config.transcripts.claude;
    const marker = await teamMarker(
      path.join(claudeProjectDir(root, s.cwd), `${s.nativeSessionId}.jsonl`),
    ).catch(() => undefined);
    if (!marker) return;
    const configured = await teamLeadFromConfig(root, marker.team);
    const prefix = /^session-([0-9a-f]{8})$/.exec(marker.team)?.[1];
    const leads = this.store
      .sessions()
      .filter(
        (x) =>
          x.id !== s.id &&
          x.hostId === s.hostId &&
          x.harness === 'claude' &&
          x.nativeSessionKind === 'id' &&
          x.nativeSessionId !== s.nativeSessionId &&
          (configured
            ? x.nativeSessionId === configured
            : !!prefix && x.nativeSessionId.startsWith(prefix)),
      )
      .sort(
        (a, b) =>
          Number(b.status !== 'ended') - Number(a.status !== 'ended') ||
          b.lastActivity.localeCompare(a.lastActivity),
      );
    if (!leads.length || (!configured && new Set(leads.map((x) => x.nativeSessionId)).size > 1))
      return;
    s.parentSessionId = leads[0].id;
  }
  async readConversations() {
    await Promise.allSettled(
      this.store
        .sessions()
        .filter((s) => s.connected)
        .map(async (s) => {
          const adapter = this.adapters.get(s.id);
          if (adapter) await this.readConversation(s, adapter);
        }),
    );
  }
  private readConversation(s: Session, adapter: Adapter): Promise<void> {
    const pending = this.reading.get(s.id);
    if (pending) return pending;
    const read = (async () => {
      for (const e of await adapter.read(s)) {
        if (e.kind === 'artifact.created' && typeof e.data.nativeImageDataUrl === 'string') {
          importNativeImage(this.store, this.attachments, s, e);
          continue;
        }
        if (e.kind === 'user.message') {
          let task: { id: string; prompt: string; attachments: string[] } | undefined = this.store
            .tasks(s.id)
            .find(
              (t) =>
                (t.attachments.length ||
                  String(e.data.text ?? '').includes(`[Relay request ${t.id}]`)) &&
                t.generation === s.generation &&
                Date.parse(e.timestamp) >= Date.parse(t.createdAt) &&
                matchesTaskReceipt(
                  e.data.text,
                  t.id,
                  this.attachments.prompt(s, t) +
                    (t.attachments.length ? '' : `\n\n[Relay request ${t.id}]`),
                ),
            );
          if (!task) {
            const match = String(e.data.text ?? '').match(/\[Relay request ([a-f0-9-]{36})\]/);
            if (match) {
              const refs = this.store.db
                .prepare(
                  `SELECT m.attachment_id, m.prompt, r.created_at
                FROM message_attachments m JOIN message_receipts r ON r.request_id=m.request_id
                WHERE m.request_id=? AND r.session_id=?`,
                )
                .all(match[1], s.id);
              if (refs.length) {
                const candidate = {
                  id: match[1],
                  prompt: String(refs[0].prompt),
                  attachments: refs.map((r) => String(r.attachment_id)),
                };
                if (
                  matchesTaskReceipt(
                    e.data.text,
                    candidate.id,
                    this.attachments.prompt(s, candidate),
                  )
                )
                  task = candidate;
              }
            }
          }
          if (task)
            e.data = {
              ...e.data,
              text: task.prompt,
              attachments: task.attachments.map((id) => {
                const a = this.attachments.get(s, id);
                return { id, name: a.name, mime: a.mime, size: a.size };
              }),
              taskId: task.id,
            };
        }
        this.store.event(s, e);
      }
    })();
    this.reading.set(s.id, read);
    return read.finally(() => {
      if (this.reading.get(s.id) === read) this.reading.delete(s.id);
    });
  }
  /** When each session was first seen blocked without a break; lost on restart, which is safe. */
  private blockedSince = new Map<string, number>();
  blockAnswered(id: string) {
    return answeredBlock(
      this.store.interactions(id),
      this.blockedSince.get(id),
      lastProgress(this, id),
    );
  }
  async tick() {
    if (this.tickBusy) return;
    this.tickBusy = true;
    try {
      for (const id of this.clients.keys()) await this.refresh(id);
      await this.execWorkers.refresh();
      for (const host of this.dshHosts.values()) {
        await host.refresh();
        for (const [id, a] of host.adapters) this.adapters.set(id, a);
      }
      for (const host of this.zcodeHosts.values()) {
        await host.refresh();
        for (const [id, a] of host.adapters) this.adapters.set(id, a);
      }
      for (const host of this.piStudioHosts.values()) {
        await host.refresh();
        for (const [id, a] of host.adapters) this.adapters.set(id, a);
      }
      for (const s of this.store.sessions().filter((s) => s.connected)) {
        const adapter = this.adapters.get(s.id);
        if (!adapter) continue;
        try {
          // Read and controls recover independently: either side may be unavailable.
          const conversation = this.readConversation(s, adapter).then(
            () => ({ ok: true as const }),
            (error: unknown) => ({ ok: false as const, error }),
          );
          if (adapter.interactions) {
            const native = await adapter.interactions(s);
            const ids = new Set(native.map((i) => i.nativeRequestId));
            for (const i of native) {
              const pending = this.broker.open(s.id, i);
              this.broker.heartbeat(pending.id);
            }
            for (const old of this.store
              .interactions(s.id)
              .filter(
                (i) =>
                  i.route !== 'claude-hook' &&
                  (i.status === 'pending' ||
                    (['dsh-native', 'codex-native', 'zcode-native', 'pi-studio-ui'].includes(
                      i.route,
                    ) &&
                      i.status === 'uncertain')) &&
                  !ids.has(i.nativeRequestId),
              )) {
              old.status = 'stale';
              this.store.saveInteraction(old);
            }
          }
          const read = await conversation;
          if (!read.ok) throw read.error;
          await this.queue.tick(s.id);
          // Intermittent native errors alternate with successes; clear only once stable.
          const cleared = this.tickErrors.get(s.id);
          if (cleared && Date.now() - cleared.at > 30000) {
            this.tickErrors.delete(s.id);
            const current = this.store.session(s.id);
            if (current.diagnostic === cleared.message) {
              current.diagnostic = undefined;
              this.store.saveSession(current);
            }
          }
        } catch (e) {
          const current = this.store.session(s.id);
          const diagnostic = (e as Error).message;
          this.tickErrors.set(s.id, { message: diagnostic, at: Date.now() });
          if (current.diagnostic !== diagnostic) {
            current.diagnostic = diagnostic;
            this.store.saveSession(current);
          }
        }
      }
      this.broker.expire();
    } finally {
      this.tickBusy = false;
    }
  }
  async prepareConversation(id: string) {
    const s = this.store.session(id);
    const pi = this.piStudioHosts.get(s.hostId);
    if (pi) {
      if (!pi.adapters.has(id)) await pi.refresh();
      const adapter = pi.adapters.get(id);
      if (!adapter)
        throw new Error('pi-studio conversation is not available yet. Reopen the session.');
      this.adapters.set(id, adapter);
      await this.readConversation(s, adapter);
      return;
    }
    const zcode = this.zcodeHosts.get(s.hostId);
    if (zcode) {
      if (!zcode.adapters.has(id)) await zcode.refresh();
      const adapter = zcode.adapters.get(id);
      if (!adapter) throw new Error('Zcode conversation is not available yet. Reopen the session.');
      this.adapters.set(id, adapter);
      await this.readConversation(s, adapter);
      return;
    }
    const host = this.dshHosts.get(s.hostId);
    if (!host) return;
    // Discovery publishes sessions before the next scheduler tick copies their
    // adapters. Opening a newly launched chat must still load and watch history.
    if (!host.adapters.has(id)) await host.refresh();
    const adapter = host.adapters.get(id);
    if (!adapter) throw new Error('DSH conversation is not available yet. Reopen the session.');
    this.adapters.set(id, adapter);
    adapter.watch(s);
    await this.readConversation(s, adapter);
  }
  async stop() {
    for (const host of this.dshHosts.values()) host.close();
    for (const host of this.piStudioHosts.values()) host.close();
    clearInterval(this.interval);
    clearInterval(this.conversationTimer);
    clearInterval(this.pruneTimer);
    for (const c of this.clients.values()) c.stop();
    await Promise.allSettled(this.reading.values());
    while (this.tickBusy || this.refreshing.size) await new Promise((r) => setTimeout(r, 10));
    for (const linker of this.codexLinks.values()) linker.close();
  }
}
function processIdentity(info: any): string {
  if (
    !info ||
    typeof info.shell_pid !== 'number' ||
    typeof info.foreground_process_group_id !== 'number'
  )
    throw new Error('Herdr process identity is unavailable');
  return `${info.shell_pid}:${info.foreground_process_group_id}`;
}
