import { createHash } from 'node:crypto';
import { claudeUsage, codexUsage } from './usage.ts';
import { readdir, realpath, stat, open } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  capabilities,
  type Adapter,
  type Session,
  type SourceEvent,
  type GoalSnapshot,
} from '@harnessrc/protocol';
export function textContent(content: any): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((x) => x.type === 'text' || x.type === 'input_text' || x.type === 'output_text')
    .map((x) => x.text ?? '')
    .join('\n');
}
export function nativeModel(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(value)
    ? value
    : undefined;
}
function source(
  record: any,
  sourceId: string,
  kind: SourceEvent['kind'],
  data: Record<string, unknown>,
): SourceEvent {
  return {
    sourceId,
    kind,
    data: {
      ...data,
      ...(record.type === 'assistant' && nativeModel(record.message?.model)
        ? { model: nativeModel(record.message.model) }
        : {}),
      ...(record.promptId ? { nativePromptId: record.promptId } : {}),
      ...(record.isMeta ? { nativeMeta: true } : {}),
      ...(record.isCompactSummary === true ? { compactSummary: true } : {}),
    },
    timestamp: typeof record.timestamp === 'string' ? record.timestamp : new Date(0).toISOString(),
    raw: record,
  };
}
export function normalizeClaude(record: any): SourceEvent[] {
  const id = record.uuid;
  const goal = record.attachment;
  if (
    id &&
    record.type === 'attachment' &&
    goal?.type === 'goal_status' &&
    typeof goal.condition === 'string' &&
    goal.condition.trim() &&
    (typeof goal.met === 'boolean' || goal.failed === true)
  ) {
    const at = Date.parse(record.timestamp);
    return [
      source(record, id, 'agent.status', {
        nativeMeta: true,
        goal: {
          threadId: record.sessionId,
          objective: goal.condition,
          status: goal.failed
            ? 'failed'
            : goal.met
              ? goal.sentinel
                ? 'cleared'
                : 'complete'
              : 'active',
          ...(Number.isFinite(goal.tokens) && goal.tokens >= 0 ? { tokensUsed: goal.tokens } : {}),
          ...(Number.isFinite(goal.durationMs) && goal.durationMs >= 0
            ? { timeUsedSeconds: goal.durationMs / 1000 }
            : {}),
          createdAt: Number.isFinite(at) ? at : 0,
          updatedAt: Number.isFinite(at) ? at : 0,
        },
      }),
    ];
  }
  if (!id || !['user', 'assistant'].includes(record.type)) return [];
  const content = record.message?.content;
  const events: SourceEvent[] = [];
  const usage = record.type === 'assistant' ? claudeUsage(record.message) : undefined;
  if (usage) events.push(source(record, `${id}:usage`, 'progress', { usage, nativeMeta: true }));
  if (typeof content === 'string')
    return [
      ...events,
      source(record, id, record.type === 'user' ? 'user.message' : 'assistant.message', {
        text: content,
      }),
    ];
  for (const [index, block] of (Array.isArray(content) ? content : []).entries()) {
    const key = `${id}:${index}`;
    if (block.type === 'text')
      events.push(
        source(record, key, record.type === 'user' ? 'user.message' : 'assistant.message', {
          text: block.text,
        }),
      );
    if (block.type === 'tool_use')
      events.push(
        source(record, key, 'tool.invocation', {
          tool: block.name,
          toolId: block.id,
          input: block.input,
        }),
      );
    if (block.type === 'tool_result')
      events.push(
        source(record, key, 'tool.output', {
          toolId: block.tool_use_id,
          text:
            textContent(block.content) ||
            (Array.isArray(block.content) && block.content.some((b: any) => b.type === 'image')
              ? '[Image result]'
              : JSON.stringify(block.content)),
          error: block.is_error ?? false,
        }),
      ); /* Private thinking is deliberately not promoted to a reasoning summary. */
  }
  if (record.type === 'assistant' && record.message?.stop_reason === 'end_turn')
    events.push(source(record, `${id}:completed`, 'turn.completed', { turnId: id }));
  return events;
}
/** Provider errors arrive as nested JSON strings; surface the innermost message. */
function codexError(error: any): string {
  let message: any = error?.message ?? error;
  for (let i = 0; i < 3 && typeof message === 'string'; i++) {
    try {
      const inner = JSON.parse(message);
      message = inner?.error?.message ?? inner?.message ?? message;
      if (typeof message !== 'string' || message === inner) break;
    } catch {
      break;
    }
  }
  return String(typeof message === 'string' ? message : JSON.stringify(message)).slice(0, 500);
}
export function normalizeCodex(record: any, index: number): SourceEvent[] {
  const p = record.payload ?? {};
  const prefix =
    record.id ??
    `rollout:${index}:${createHash('sha256').update(JSON.stringify(record)).digest('hex').slice(0, 16)}`;
  if (record.type === 'turn_context' && nativeModel(p.model))
    return [
      source(record, prefix, 'agent.status', { model: nativeModel(p.model), nativeMeta: true }),
    ];
  if (record.type === 'response_item') {
    if (p.type === 'message' && ['user', 'assistant'].includes(p.role))
      return [
        source(record, p.id ?? prefix, p.role === 'user' ? 'user.message' : 'assistant.message', {
          text: textContent(p.content),
        }),
      ];
    // Codex's mid-turn progress updates are addressed to the user, so they belong in chat.
    if (p.type === 'function_call' && /^send_message_to_user(_async)?$/.test(p.name ?? '')) {
      let message: unknown;
      try {
        message = JSON.parse(p.arguments ?? '{}')?.message;
      } catch {
        message = undefined;
      }
      if (typeof message === 'string' && message.trim())
        return [source(record, p.id ?? prefix, 'assistant.message', { text: message })];
    }
    if (p.type === 'function_call' || p.type === 'custom_tool_call')
      return [
        source(record, p.id ?? prefix, 'tool.invocation', {
          tool: p.name,
          toolId: p.call_id,
          input: p.arguments ?? p.input,
        }),
      ];
    if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      const blocks = Array.isArray(p.output) ? p.output : [];
      const images: { url: string; imageIndex: number }[] = blocks.flatMap(
        (block: any, imageIndex: number) =>
          block.type === 'input_image' &&
          typeof block.image_url === 'string' &&
          /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(block.image_url)
            ? [{ url: block.image_url, imageIndex }]
            : [],
      );
      // Binary payloads are imported into attachment storage, never raw event JSON.
      const sanitized = blocks.length
        ? {
            ...record,
            payload: {
              ...p,
              output: blocks.map((b: any) =>
                b.type === 'input_image' ? { type: b.type, image_url: '[Image preview]' } : b,
              ),
            },
          }
        : record;
      return [
        source(sanitized, p.id ?? prefix, 'tool.output', {
          toolId: p.call_id,
          text: blocks.length
            ? textContent(blocks) || (images.length ? 'Image preview' : '')
            : p.output,
        }),
        ...images.map(({ url, imageIndex }) => ({
          sourceId: `${p.id ?? prefix}:image:${imageIndex}`,
          timestamp:
            typeof record.timestamp === 'string' ? record.timestamp : new Date(0).toISOString(),
          kind: 'artifact.created' as const,
          data: { title: 'Image preview', nativeImageDataUrl: url, toolId: p.call_id },
        })),
      ];
    }
    if (p.type === 'reasoning' && Array.isArray(p.summary) && p.summary.length)
      return [
        source(record, p.id ?? prefix, 'reasoning.summary', {
          text: p.summary.map((s: any) => s.text ?? '').join('\n'),
        }),
      ];
  }
  if (record.type === 'event_msg') {
    if (p.type === 'token_count') {
      const usage = codexUsage(p.info);
      return usage
        ? [source(record, `${prefix}:usage`, 'progress', { usage, nativeMeta: true })]
        : [];
    }
    if (p.type === 'task_started')
      return [source(record, prefix, 'turn.started', { turnId: p.turn_id })];
    if (p.type === 'turn_aborted')
      return [
        source(record, prefix, 'turn.completed', {
          turnId: p.turn_id,
          status: 'interrupted',
          text: 'Turn stopped',
        }),
      ];
    // A turn the provider rejected still ends in task_complete, but carries the error.
    if (p.type === 'task_complete' && p.error)
      return [
        source(record, prefix, 'turn.failed', {
          turnId: p.turn_id,
          text: `Turn failed: ${codexError(p.error)}`,
        }),
      ];
    if (p.type === 'task_complete')
      return [
        source(record, prefix, 'turn.completed', { turnId: p.turn_id }),
      ]; /* event_msg user_message/agent_message duplicate canonical response_item messages. */
  }
  return [];
}
export function normalizeOmp(record: any): SourceEvent[] {
  if (record.type !== 'message' || !record.id) return [];
  const m = record.message ?? {};
  if (m.role === 'toolResult')
    return [
      source(record, record.id, 'tool.output', {
        toolId: m.toolCallId,
        text: textContent(m.content),
        error: m.isError,
      }),
    ];
  if (!['user', 'assistant'].includes(m.role)) return [];
  const events: SourceEvent[] = [];
  const text = textContent(m.content);
  if (text)
    events.push(
      source(record, record.id, m.role === 'user' ? 'user.message' : 'assistant.message', {
        text,
        parentId: record.parentId,
        branch: true,
      }),
    );
  for (const [i, c] of (Array.isArray(m.content) ? m.content : []).entries())
    if (c.type === 'toolCall')
      events.push(
        source(record, `${record.id}:tool:${i}`, 'tool.invocation', {
          tool: c.name,
          toolId: c.id,
          input: c.arguments,
          parentId: record.parentId,
        }),
      );
  // Tool calls continue the turn; provider errors are retried by OMP, so only stop/abort end it.
  if (m.role === 'assistant' && ['stop', 'length'].includes(m.stopReason))
    events.push(source(record, `${record.id}:completed`, 'turn.completed', { turnId: record.id }));
  if (m.role === 'assistant' && m.stopReason === 'aborted')
    events.push(
      source(record, `${record.id}:failed`, 'turn.failed', {
        turnId: record.id,
        text: 'Turn aborted',
      }),
    );
  return events;
}
async function files(root: string, depth = 0): Promise<string[]> {
  if (depth > 5) return [];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    if (e.isSymbolicLink()) continue;
    const p = path.join(root, e.name);
    if (e.isDirectory()) out.push(...(await files(p, depth + 1)));
    else if (e.name.endsWith('.jsonl')) out.push(p);
    if (out.length > 20000) throw new Error('Transcript directory limit exceeded');
  }
  return out;
}
// Every session lookup used to walk the whole transcript tree (~3k entries) on each poll
// tick, for hundreds of sessions. Share one walk per root for a few seconds instead.
const LISTING_TTL_MS = 5000;
const listings = new Map<string, { at: number; files: Promise<string[]> }>();
function listTranscripts(root: string): Promise<string[]> {
  const cached = listings.get(root);
  if (cached && Date.now() - cached.at < LISTING_TTL_MS) return cached.files;
  const pending = files(root);
  listings.set(root, { at: Date.now(), files: pending });
  pending.catch(() => listings.delete(root));
  return pending;
}
export function clearTranscriptListing() {
  listings.clear();
}
export async function resolveTranscript(session: Session, root: string): Promise<string> {
  const canonicalRoot = await realpath(root);
  let matches: string[];
  if (session.nativeSessionKind === 'path') matches = [session.nativeSessionId];
  else {
    if (!/^[a-zA-Z0-9_-]{1,160}$/.test(session.nativeSessionId))
      throw new Error('Invalid native session id');
    matches = (await listTranscripts(canonicalRoot)).filter((p) =>
      session.harness === 'codex'
        ? path.basename(p).endsWith(`-${session.nativeSessionId}.jsonl`)
        : session.harness === 'omp' || session.harness === 'pi'
          ? path.basename(p).endsWith(`_${session.nativeSessionId}.jsonl`)
          : path.basename(p) === `${session.nativeSessionId}.jsonl`,
    );
  }
  if (matches.length !== 1)
    throw new Error(`Expected exactly one transcript; found ${matches.length}`);
  const canonical = await realpath(matches[0]);
  if (!canonical.startsWith(canonicalRoot + path.sep))
    throw new Error('Transcript is outside configured root');
  return canonical;
}
export class JsonlAdapter implements Adapter {
  capabilities = capabilities(['readConversation', 'streamConversation']);
  private cursors = new Map<
    string,
    { file: string; inode: number; offset: number; index: number; partial: string }
  >();
  hasMore(session: Session) {
    return this.remaining.has(session.id);
  }
  private remaining = new Set<string>();
  private revisions = new Map<string, number>();
  revision(session: Session) {
    return this.revisions.get(session.id) ?? 0;
  }
  constructor(
    private root: string,
    private harness: 'claude' | 'codex' | 'omp' | 'pi',
  ) {}
  async read(session: Session): Promise<SourceEvent[]> {
    let file = this.cursors.get(session.id)?.file;
    if (file) {
      try {
        if ((await realpath(file)) !== file)
          throw new Error('Cached transcript path became a symlink');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') file = undefined;
        else throw error;
      }
    }
    file ??= await resolveTranscript(session, this.root);
    const s = await stat(file);
    let c = this.cursors.get(session.id);
    if (!c || c.file !== file || c.inode !== s.ino || s.size < c.offset) {
      c = { file, inode: s.ino, offset: 0, index: 0, partial: '' };
      this.revisions.set(session.id, this.revision(session) + 1);
    }
    // Import arbitrarily long histories in bounded chunks, including after restart.
    const handle = await open(file, 'r');
    try {
      const size = Math.min(s.size - c.offset, 4 * 1024 * 1024);
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await handle.read(buffer, 0, size, c.offset);
      c.offset += bytesRead;
      if (c.offset < s.size) this.remaining.add(session.id);
      else this.remaining.delete(session.id);
      /* Buffer remainder avoids splitting UTF-8 across read boundaries. */ const combined =
        Buffer.concat([Buffer.from(c.partial, 'base64'), buffer.subarray(0, bytesRead)]);
      const last = combined.lastIndexOf(10);
      if (last < 0) {
        c.partial = combined.toString('base64');
        this.cursors.set(session.id, c);
        if (combined.length > 4 * 1024 * 1024) throw new Error('Transcript record exceeds limit');
        return [];
      }
      c.partial = combined.subarray(last + 1).toString('base64');
      const events: SourceEvent[] = [];
      for (const line of combined.subarray(0, last).toString('utf8').split('\n')) {
        const index = c.index++;
        if (!line.trim()) continue;
        let record: any;
        try {
          record = JSON.parse(line);
        } catch {
          // A single damaged transcript record must not discard valid events from
          // the same read batch. The cursor advances by bytesRead before parsing;
          // throwing here used to lose every event collected in this batch while
          // still moving past the malformed line.
          continue;
        }
        events.push(
          ...(this.harness === 'claude'
            ? normalizeClaude(record)
            : this.harness === 'codex'
              ? normalizeCodex(record, index)
              : normalizeOmp(record)),
        );
      }
      this.cursors.set(session.id, c);
      return events;
    } finally {
      await handle.close();
    }
  }
}
/** Independent bounded transcript cursor: goal reads never consume chat history. */
export class ClaudeGoals {
  private reader: JsonlAdapter;
  private goals = new Map<string, GoalSnapshot['goal']>();
  private pending = new Map<string, Promise<GoalSnapshot>>();
  constructor(root: string) {
    this.reader = new JsonlAdapter(root, 'claude');
  }
  read(session: Session): Promise<GoalSnapshot> {
    const prior = this.pending.get(session.id);
    if (prior) return prior;
    const run = this.load(session).finally(() => this.pending.delete(session.id));
    this.pending.set(session.id, run);
    return run;
  }
  private async load(session: Session): Promise<GoalSnapshot> {
    for (let batch = 0; batch < 16; batch++) {
      const revision = this.reader.revision(session);
      const events = await this.reader.read(session);
      if (revision !== this.reader.revision(session)) this.goals.delete(session.id);
      for (const event of events) {
        const raw = event.raw as { sessionId?: string; isSidechain?: boolean } | undefined;
        if (raw?.sessionId !== session.nativeSessionId || raw?.isSidechain) continue;
        const goal = event.data.goal as GoalSnapshot['goal'];
        if (event.kind === 'agent.status' && goal) this.goals.set(session.id, goal);
      }
      if (!this.reader.hasMore(session))
        return {
          supported: true,
          controls: ['clear'],
          goal: this.goals.get(session.id) ?? null,
          ...(!this.goals.has(session.id)
            ? {
                reason:
                  'Claude has not recorded a native goal status in this session yet. Use /goal <condition> to set one.',
              }
            : {}),
        };
    }
    throw new Error('Still reading native Claude goal history. Retry shortly.');
  }
}
export class HermesAdapter implements Adapter {
  capabilities = capabilities(['readConversation', 'streamConversation']);
  constructor(private file: string) {}
  async read(session: Session): Promise<SourceEvent[]> {
    const db = new DatabaseSync(this.file, { readOnly: true });
    try {
      const columns = db
        .prepare('PRAGMA table_info(messages)')
        .all()
        .map((r) => r.name);
      for (const required of ['id', 'session_id', 'role', 'content', 'timestamp'])
        if (!columns.includes(required)) throw new Error('Unsupported Hermes schema');
      return db
        .prepare('SELECT id,role,content,timestamp FROM messages WHERE session_id=? ORDER BY id')
        .all(session.nativeSessionId)
        .flatMap((r: any) =>
          ['user', 'assistant', 'tool'].includes(r.role)
            ? [
                {
                  sourceId: `hermes:${r.id}`,
                  kind:
                    r.role === 'tool'
                      ? 'tool.output'
                      : r.role === 'user'
                        ? 'user.message'
                        : 'assistant.message',
                  timestamp: new Date(Number(r.timestamp) * 1000).toISOString(),
                  data: { text: r.content ?? '' },
                } as SourceEvent,
              ]
            : [],
        );
    } finally {
      db.close();
    }
  }
}
export class OpenCodeAdapter implements Adapter {
  capabilities = capabilities(['readConversation', 'streamConversation']);
  constructor(
    private endpoint: string,
    private auth?: string,
  ) {}
  async read(session: Session): Promise<SourceEvent[]> {
    const url = new URL(
      `/session/${encodeURIComponent(session.nativeSessionId)}/message`,
      this.endpoint,
    );
    const response = await fetch(url, {
      headers: this.auth ? { Authorization: this.auth } : {},
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`OpenCode returned ${response.status}`);
    const messages = (await response.json()) as any[];
    return messages.flatMap((m) =>
      (m.parts ?? []).flatMap((p: any) =>
        p.type === 'text'
          ? [
              {
                sourceId: `opencode:${m.info.id}:${p.id}`,
                kind: m.info.role === 'user' ? 'user.message' : 'assistant.message',
                timestamp: new Date(m.info.time.created).toISOString(),
                data: { text: p.text },
              } as SourceEvent,
            ]
          : p.type === 'tool'
            ? [
                {
                  sourceId: `opencode:${m.info.id}:${p.id}:${p.state.status}`,
                  kind: p.state.status === 'completed' ? 'tool.completion' : 'tool.invocation',
                  timestamp: new Date(m.info.time.created).toISOString(),
                  data: { tool: p.tool, input: p.state.input, output: p.state.output },
                } as SourceEvent,
              ]
            : [],
      ),
    );
  }
}
