import { lstat, open, readFile, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { redact, type Event, type Session } from '@harnessrc/protocol';
import { JsonlAdapter, resolveTranscript } from './transcripts.ts';
import { SubagentMetadata, type TeamMessage } from './subagent-metadata.ts';
import { teamLedBy, teamMarker, type TeamMarker } from './claude-teams.ts';

export type Subagent = {
  id: string;
  nativeSessionId: string;
  name: string;
  model?: string;
  updatedAt: string;
  status: string;
  /** teammate = Claude Code agent team member; workflow = a Workflow (swarm) agent; subagent = a plain spawned agent. */
  kind?: 'teammate' | 'workflow' | 'subagent';
  /** Team name or workflow run that groups this agent with its siblings. */
  group?: string;
  groupLabel?: string;
  phase?: string;
  color?: string;
  description?: string;
  lastAction?: string;
  /** Pane teammates run as their own Claude Code process; this is that process's native session. */
  pane?: boolean;
  /** The teammate's own Relay session, when the device may open it (set by the gateway). */
  sessionId?: string;
};
export type TeamFeedMessage = TeamMessage & { to: string };
export type AgentCatalogResult = { subagents: Subagent[]; messages: TeamFeedMessage[] };
type Entry = Subagent & {
  file: string;
  inbox: TeamMessage[];
  sent: { to: string; summary: string; at: string }[];
};
type Meta = {
  name?: string;
  description?: string;
  agentType?: string;
  taskKind?: string;
  teamName?: string;
  color?: string;
  workflowPhase?: string;
  model?: string;
};
const str = (v: unknown, size = 200) =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, size) : undefined;
/** The `.meta.json` Claude Code writes beside each agent transcript. Small, regular files only. */
async function readMeta(file: string): Promise<Meta> {
  const metaFile = file.replace(/\.jsonl$/, '.meta.json');
  const info = await lstat(metaFile).catch(() => undefined);
  if (!info?.isFile() || info.size > 65536) return {};
  try {
    const raw = JSON.parse(await readFile(metaFile, 'utf8'));
    return {
      name: str(raw.name, 80),
      description: str(raw.description),
      agentType: str(raw.agentType, 80),
      taskKind: str(raw.taskKind, 80),
      teamName: str(raw.teamName, 120),
      color: /^[a-z]{1,20}$/.test(raw.color ?? '') ? raw.color : undefined,
      workflowPhase: str(raw.workflowPhase, 120),
      model: str(raw.model, 160),
    };
  } catch {
    return {};
  }
}
const COLORS = new Set(['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan']);
export type ExecWorker = { nativeSessionId: string; name: string; status?: string };
/** Native parent linkage only: never infer children from names, CWD or model text. */
export class SubagentReader {
  private catalogs = new Map<string, { at: number; entries: Entry[] }>();
  private metadata = new Map<string, { modified: number; records: any[] }>();
  private histories = new Map<string, { adapter: JsonlAdapter; events: Event[] }>();
  private summaries = new SubagentMetadata();
  constructor(
    private roots: { claude: string; codex: string },
    private execWorkers?: (parent: Session) => Promise<ExecWorker[]>,
  ) {}
  supported(s: Session) {
    return ['claude', 'codex'].includes(s.harness) && s.nativeSessionKind === 'id';
  }
  async list(s: Session): Promise<Subagent[]> {
    return (await this.entries(s)).map(({ file: _file, inbox: _inbox, sent: _sent, ...entry }) => ({
      ...entry,
      name: String(redact(entry.name)),
      description: entry.description && String(redact(entry.description)),
      lastAction: entry.lastAction && String(redact(entry.lastAction)),
    }));
  }
  private async entries(s: Session): Promise<Entry[]> {
    if (!this.supported(s)) return [];
    const key = `${s.hostId}:${s.harness}:${s.nativeSessionId}`;
    const cached = this.catalogs.get(key);
    if (cached && Date.now() - cached.at < 1500) return cached.entries;
    const root = await realpath(this.roots[s.harness as 'claude' | 'codex']);
    const candidates: string[] = [];
    const workflowOf = new Map<string, { id: string; label?: string }>();
    const paneOf = new Map<string, TeamMarker>();
    let parentSummary: Awaited<ReturnType<SubagentMetadata['read']>> | undefined;
    if (s.harness === 'claude') {
      const parent = await resolveTranscript(s, root);
      const dir = path.join(path.dirname(parent), s.nativeSessionId, 'subagents');
      const canonicalDir = await realpath(dir).catch((e) => {
        if (e.code === 'ENOENT') return undefined;
        throw e;
      });
      if (canonicalDir && canonicalDir !== dir)
        throw new Error('Subagent folder must not be a symlink');
      const children = await readdir(dir, { withFileTypes: true }).catch((e) => {
        if (e.code === 'ENOENT') return [];
        throw e;
      });
      for (const child of children)
        if (child.isFile() && /^agent-[\w-]+\.jsonl$/.test(child.name))
          candidates.push(path.join(dir, child.name));
      // Workflow (swarm) agents: subagents/workflows/<run>/agent-*.jsonl, named by the run's state file.
      const runs = await readdir(path.join(dir, 'workflows'), { withFileTypes: true }).catch(
        () => [],
      );
      for (const run of runs.slice(0, 200)) {
        if (!run.isDirectory() || !/^wf_[\w-]{1,80}$/.test(run.name)) continue;
        const label = await this.workflowName(
          path.join(path.dirname(parent), s.nativeSessionId, 'workflows', `${run.name}.json`),
        );
        const agents = await readdir(path.join(dir, 'workflows', run.name), {
          withFileTypes: true,
        }).catch(() => []);
        for (const agent of agents.slice(0, 2000))
          if (agent.isFile() && /^agent-[\w-]+\.jsonl$/.test(agent.name)) {
            const file = path.join(dir, 'workflows', run.name, agent.name);
            candidates.push(file);
            workflowOf.set(file, { id: run.name, label });
          }
      }
      // Pane teammates: separate Claude Code processes whose transcripts sit beside the lead's and
      // name the lead's team. Only transcripts touched since the lead's own began can belong to it.
      const born = (await stat(parent)).birthtimeMs || 0;
      const siblings = await readdir(path.dirname(parent), { withFileTypes: true }).catch(() => []);
      for (const sibling of siblings.slice(0, 5000)) {
        if (!sibling.isFile() || !/^[0-9a-f-]{36}\.jsonl$/.test(sibling.name)) continue;
        if (sibling.name === `${s.nativeSessionId}.jsonl`) continue;
        const file = path.join(path.dirname(parent), sibling.name);
        const info = await stat(file).catch(() => undefined);
        if (!info || info.mtimeMs < born) continue;
        const marker = await teamMarker(file);
        if (!marker || !(await teamLedBy(root, marker.team, s.nativeSessionId))) continue;
        candidates.push(file);
        paneOf.set(file, marker);
      }
      if (candidates.length) parentSummary = await this.summaries.read(parent, s.harness);
    } else {
      const walk = async (dir: string, depth = 0) => {
        if (depth > 5) return;
        for (const e of await readdir(dir, { withFileTypes: true })) {
          if (e.isSymbolicLink()) continue;
          if (e.isDirectory()) await walk(path.join(dir, e.name), depth + 1);
          else if (e.isFile() && e.name.endsWith('.jsonl')) candidates.push(path.join(dir, e.name));
          if (candidates.length > 20000) throw new Error('Subagent catalog limit exceeded');
        }
      };
      await walk(root);
    }
    const entries: Entry[] = [];
    const workers = new Map(
      (s.harness === 'codex' ? ((await this.execWorkers?.(s)) ?? []) : []).map((w) => [
        w.nativeSessionId,
        w,
      ]),
    );
    for (const candidate of candidates) {
      const file = await realpath(candidate);
      if (!file.startsWith(root + path.sep)) continue;
      const info = await stat(file);
      const cachedMeta = this.metadata.get(file);
      let records: any[] = cachedMeta?.records ?? [];
      if (!cachedMeta || cachedMeta.modified !== info.mtimeMs) {
        const h = await open(file, 'r');
        try {
          const buffer = Buffer.alloc(65536);
          const { bytesRead } = await h.read(buffer, 0, buffer.length, 0);
          records = buffer
            .subarray(0, bytesRead)
            .toString('utf8')
            .split('\n')
            .flatMap((line) => {
              try {
                return [JSON.parse(line)];
              } catch {
                return [];
              }
            });
        } finally {
          await h.close();
        }
        records = records
          .filter(
            (r) =>
              r.type === 'session_meta' ||
              r.type === 'turn_context' ||
              (r.type === 'assistant' && r.message?.model),
          )
          .slice(0, 8)
          .map((r) => ({
            type: r.type,
            payload:
              r.type === 'session_meta'
                ? { id: r.payload?.id, source: r.payload?.source }
                : { model: r.payload?.model },
            message: { model: r.message?.model },
          }));
        if (this.metadata.size >= 20000) this.metadata.clear();
        this.metadata.set(file, { modified: info.mtimeMs, records });
      }
      const meta = records.find((r) => r.type === 'session_meta')?.payload;
      const spawn = meta?.source?.subagent?.thread_spawn;
      const worker = meta?.source === 'exec' ? workers.get(meta.id) : undefined;
      if (s.harness === 'codex' && spawn?.parent_thread_id !== s.nativeSessionId && !worker)
        continue;
      const pane = paneOf.get(candidate);
      const nativeSessionId =
        s.harness === 'codex'
          ? meta.id
          : pane
            ? path.basename(file, '.jsonl')
            : path.basename(file, '.jsonl').slice(6);
      if (typeof nativeSessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(nativeSessionId))
        continue;
      const summary = await this.summaries.read(file, s.harness);
      const agentMeta: Meta = pane
        ? { name: pane.agent, teamName: pane.team }
        : s.harness === 'claude'
          ? await readMeta(file)
          : {};
      const workflow = workflowOf.get(candidate);
      const ended =
        parentSummary?.ended.get(nativeSessionId) ??
        (agentMeta.name ? parentSummary?.ended.get(agentMeta.name) : undefined);
      const kind: Subagent['kind'] = workflow
        ? 'workflow'
        : agentMeta.taskKind === 'in_process_teammate' || agentMeta.teamName
          ? 'teammate'
          : 'subagent';
      entries.push({
        id: createHash('sha256').update(`${key}:${nativeSessionId}`).digest('hex'),
        nativeSessionId,
        name: String(
          spawn?.agent_path ??
            spawn?.agent_nickname ??
            worker?.name ??
            agentMeta.name ??
            agentMeta.description ??
            `Agent ${nativeSessionId}`,
        ).slice(0, 256),
        model: summary.model ?? agentMeta.model,
        updatedAt: info.mtime.toISOString(),
        status:
          worker?.status ??
          (pane && summary.shutdownAt
            ? 'ended'
            : ended && ended.at + 15000 >= summary.at
              ? ended.status
              : summary.status),
        kind,
        group: workflow?.id ?? agentMeta.teamName,
        groupLabel: workflow ? (workflow.label ?? workflow.id) : agentMeta.teamName,
        phase: agentMeta.workflowPhase,
        color: agentMeta.color && COLORS.has(agentMeta.color) ? agentMeta.color : undefined,
        description: agentMeta.description,
        lastAction: summary.lastAction,
        ...(pane ? { pane: true } : {}),
        file,
        inbox: summary.messages,
        sent: summary.sent,
      });
    }
    entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    this.leadInbox.set(key, {
      inbox: parentSummary?.messages ?? [],
      sent: parentSummary?.sent ?? [],
    });
    this.catalogs.set(key, { at: Date.now(), entries });
    return entries.map((e) => ({ ...e, name: String(redact(e.name)) }));
  }
  private leadInbox = new Map<
    string,
    { inbox: TeamMessage[]; sent: { to: string; summary: string; at: string }[] }
  >();
  private workflowNames = new Map<string, { modified: number; label?: string }>();
  /** A workflow run's name from its state file; bounded and never follows symlinks. */
  private async workflowName(file: string) {
    const info = await lstat(file).catch(() => undefined);
    if (!info?.isFile() || info.size > 8 * 1024 * 1024) return undefined;
    const cached = this.workflowNames.get(file);
    if (cached?.modified === info.mtimeMs) return cached.label;
    let label: string | undefined;
    try {
      const raw = JSON.parse(await readFile(file, 'utf8'));
      label = str(raw.workflowName, 120);
    } catch {
      label = undefined;
    }
    if (this.workflowNames.size >= 512) this.workflowNames.clear();
    this.workflowNames.set(file, { modified: info.mtimeMs, label });
    return label;
  }
  /** Catalog plus the agent-team message feed (who told whom what, by the sender's own summary). */
  async catalog(s: Session): Promise<AgentCatalogResult> {
    const entries = await this.entries(s);
    const key = `${s.hostId}:${s.harness}:${s.nativeSessionId}`;
    const lead = this.leadInbox.get(key) ?? { inbox: [], sent: [] };
    // A message shows up both in the sender's SendMessage call and the recipient's transcript,
    // and agents often resend. Keep one row per sender, recipient and summary.
    const unique = new Map<string, TeamFeedMessage>();
    for (const m of [
      ...lead.inbox.map((m) => ({ ...m, to: 'team-lead' })),
      ...lead.sent.map((m) => ({ ...m, from: 'team-lead' })),
      ...entries.flatMap((e) => [
        ...e.inbox.map((m) => ({ ...m, to: e.name })),
        ...e.sent.map((m) => ({ ...m, from: e.name, to: m.to === 'main' ? 'team-lead' : m.to })),
      ]),
    ]) {
      const id = `${m.from}\n${m.to}\n${m.summary}`;
      const seen = unique.get(id);
      if (!seen || m.at < seen.at) unique.set(id, m);
    }
    const messages = [...unique.values()]
      .sort((a, b) => a.at.localeCompare(b.at))
      .slice(-300)
      .map((m) => ({
        ...m,
        from: String(redact(m.from)),
        to: String(redact(m.to)),
        summary: String(redact(m.summary)),
      }));
    return { subagents: await this.list(s), messages };
  }
  async conversation(s: Session, id: string, before: number, limit: number) {
    const entry = (await this.entries(s)).find((e) => e.id === id);
    if (!entry) throw new Error('Subagent does not belong to this session');
    const child: Session = {
      ...s,
      id,
      nativeSessionId: entry.file,
      nativeSessionKind: 'path',
      ownership: 'observed',
      capabilities: { readConversation: true },
    };
    let history = this.histories.get(id);
    if (!history) {
      history = {
        adapter: new JsonlAdapter(
          this.roots[s.harness as 'claude' | 'codex'],
          s.harness as 'claude' | 'codex',
        ),
        events: [],
      };
      if (this.histories.size >= 32) this.histories.delete(this.histories.keys().next().value!);
      this.histories.set(id, history);
    }
    // Chunked native history import. Every source identity survives restart/replay.
    for (let chunk = 0; chunk < 32; chunk++) {
      const incoming = await history.adapter.read(child);
      const seen = new Set(history.events.map((e) => e.sourceId));
      for (const e of incoming)
        if (!seen.has(e.sourceId)) {
          seen.add(e.sourceId);
          if (history.events.length >= 100000)
            throw new Error('Subagent history exceeds the viewer limit');
          history.events.push({
            ...e,
            raw: undefined,
            data: redact(e.data) as Record<string, unknown>,
            id: createHash('sha256').update(`${id}:${e.sourceId}`).digest('hex'),
            sessionId: id,
            nativeSessionId: entry.nativeSessionId,
            source: s.harness,
            sequence: history.events.length + 1,
          });
        }
      if (!incoming.length) break;
    }
    return {
      subagent: await this.list(s).then((list) => list.find((e) => e.id === id)),
      events: history.events.filter((e) => e.sequence < before).slice(-limit),
    };
  }
}
