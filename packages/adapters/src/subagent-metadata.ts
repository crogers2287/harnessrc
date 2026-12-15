import { open, realpath } from 'node:fs/promises';
import { nativeModel } from './transcripts.ts';

type Lifecycle = { status: string; at: number };
export type TeamMessage = { from: string; summary: string; at: string };
type Summary = {
  inode: number;
  offset: number;
  modified: number;
  partial: Buffer;
  skipping: boolean;
  model?: string;
  /** A response named its model; a request's model is then only the alias a router may remap. */
  served?: boolean;
  status: string;
  at: number;
  ended: Map<string, Lifecycle>;
  /** Short description of the newest tool call (tool name + its target), never its output. */
  lastAction?: string;
  /** Agent-team messages this transcript received: sender and the sender's own short summary. */
  messages: TeamMessage[];
  /** Agent-team messages this transcript sent with SendMessage: recipient and summary. */
  sent: { to: string; summary: string; at: string }[];
  /** When this agent approved its lead's shutdown request; its process exits right after. */
  shutdownAt?: number;
};
const entity = (text: string) =>
  text.replace(
    /&(apos|quot|lt|gt|amp);/g,
    (_, e) => ({ apos: "'", quot: '"', lt: '<', gt: '>', amp: '&' })[e as 'apos'],
  );
const clip = (text: string, size: number) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > size ? flat.slice(0, size - 1) + '…' : flat;
};
const ACTION_KEYS = [
  'command',
  'file_path',
  'path',
  'pattern',
  'url',
  'query',
  'description',
  'prompt',
];
/** Readable summary of a SendMessage input; protocol messages are objects with a `type`. */
export function messageSummary(input: Record<string, any>) {
  if (typeof input.summary === 'string' && input.summary.trim()) return input.summary;
  const message = input.message ?? input.content;
  if (typeof message === 'string' && message.trim()) return message.split('\n')[0];
  const kind = message && typeof message === 'object' ? message.type : input.type;
  return typeof kind === 'string' ? kind.replace(/_/g, ' ') : 'message';
}
export function describeToolCall(name: unknown, input: unknown) {
  if (typeof name !== 'string' || !/^[\w:.-]{1,80}$/.test(name)) return undefined;
  const fields = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  if (name === 'SendMessage' && typeof (fields.to ?? fields.recipient) === 'string')
    return clip(`Message → ${fields.to ?? fields.recipient}: ${messageSummary(fields)}`, 160);
  const target = ACTION_KEYS.map((k) => fields[k]).find((v) => typeof v === 'string' && v.trim());
  return clip(target ? `${name}: ${target}` : name, 160);
}
/** Parse `<teammate-message teammate_id="…" summary="…">body</teammate-message>` blocks. */
export function teammateMessages(text: string, at: string): TeamMessage[] {
  const out: TeamMessage[] = [];
  for (const m of text.matchAll(
    /<teammate-message\b([^>]{0,2000})>([\s\S]{0,20000}?)<\/teammate-message>/g,
  )) {
    const attr = (k: string) => new RegExp(`\\b${k}="([^"]{0,600})"`).exec(m[1])?.[1];
    const from = attr('teammate_id');
    if (!from || !/^[\w.@-]{1,80}$/.test(from)) continue;
    const body = m[2].trim();
    let kind: string | undefined;
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed === 'object' && typeof parsed.type === 'string')
        kind = parsed.type;
    } catch {
      /* Plain text message. */
    }
    if (kind === 'idle_notification') continue;
    const summary =
      attr('summary') !== undefined
        ? entity(attr('summary')!)
        : kind
          ? kind.replace(/_/g, ' ')
          : body.split('\n')[0];
    out.push({ from, summary: clip(summary, 200), at });
  }
  return out;
}

/** Incremental summaries of native records; never retain message text or infer liveness from age. */
export class SubagentMetadata {
  private summaries = new Map<string, Summary>();
  private reading = new Map<string, Promise<Summary>>();
  read(file: string, harness: string): Promise<Summary> {
    const active = this.reading.get(file);
    if (active) return active;
    const work = this.scan(file, harness).finally(() => this.reading.delete(file));
    this.reading.set(file, work);
    return work;
  }
  private async scan(file: string, harness: string): Promise<Summary> {
    if ((await realpath(file)) !== file) throw new Error('Subagent transcript became a symlink');
    const handle = await open(file, 'r');
    try {
      const info = await handle.stat();
      let summary = this.summaries.get(file);
      if (
        !summary ||
        summary.inode !== info.ino ||
        info.size < summary.offset ||
        (info.size === summary.offset && info.mtimeMs !== summary.modified)
      ) {
        summary = {
          inode: info.ino,
          offset: 0,
          modified: info.mtimeMs,
          partial: Buffer.alloc(0),
          skipping: false,
          status: 'observed',
          at: 0,
          ended: new Map(),
          messages: [],
          sent: [],
        };
        if (this.summaries.size >= 512) this.summaries.delete(this.summaries.keys().next().value!);
        this.summaries.set(file, summary);
      }
      const buffer = Buffer.alloc(Math.min(512 * 1024, info.size - summary.offset));
      while (summary.offset < info.size) {
        const { bytesRead } = await handle.read(
          buffer,
          0,
          Math.min(buffer.length, info.size - summary.offset),
          summary.offset,
        );
        if (!bytesRead) break;
        summary.offset += bytesRead;
        let chunk = buffer.subarray(0, bytesRead);
        if (summary.skipping) {
          const newline = chunk.indexOf(10);
          if (newline < 0) continue;
          summary.skipping = false;
          chunk = chunk.subarray(newline + 1);
        }
        const combined = Buffer.concat([summary.partial, chunk]);
        let start = 0,
          newline: number;
        while ((newline = combined.indexOf(10, start)) >= 0) {
          if (newline - start <= 4 * 1024 * 1024) {
            try {
              this.record(
                summary,
                JSON.parse(combined.subarray(start, newline).toString('utf8')),
                harness,
              );
            } catch {
              /* A damaged record must not hide later model/lifecycle records. */
            }
          }
          start = newline + 1;
        }
        summary.partial = Buffer.from(combined.subarray(start));
        if (summary.partial.length > 4 * 1024 * 1024) {
          summary.partial = Buffer.alloc(0);
          summary.skipping = true;
        }
      }
      summary.modified = info.mtimeMs;
      return summary;
    } finally {
      await handle.close();
    }
  }
  private record(summary: Summary, record: any, harness: string) {
    const at = Date.parse(record.timestamp);
    const status = (value: string) => {
      summary.status = value;
      summary.at = Number.isFinite(at) ? at : summary.at;
    };
    if (harness === 'claude') {
      if (record.type === 'api-request') {
        if (!summary.served) summary.model = nativeModel(record.params?.model) ?? summary.model;
        status('working');
      } else if (record.type === 'assistant' && !record.isMeta) {
        const served = nativeModel(record.message?.model);
        if (served) {
          summary.model = served;
          summary.served = true;
        }
        status(record.message?.stop_reason === 'end_turn' ? 'idle' : 'working');
        for (const block of Array.isArray(record.message?.content) ? record.message.content : []) {
          if (block?.type !== 'tool_use') continue;
          summary.lastAction = describeToolCall(block.name, block.input) ?? summary.lastAction;
          const input = block.input ?? {};
          // A lead stopping a teammate names it by its team name.
          if (
            block.name === 'TaskStop' &&
            typeof input.task_id === 'string' &&
            /^[\w.@-]{1,160}$/.test(input.task_id) &&
            Number.isFinite(at)
          ) {
            if (summary.ended.size >= 1024)
              summary.ended.delete(summary.ended.keys().next().value!);
            summary.ended.set(input.task_id, { status: 'ended', at });
          }
          const to = input.to ?? input.recipient;
          if (
            block.name === 'SendMessage' &&
            typeof to === 'string' &&
            /^[\w.@*-]{1,80}$/.test(to) &&
            Number.isFinite(at)
          ) {
            const text = messageSummary(input);
            summary.sent.push({
              to,
              summary: clip(String(text), 200),
              at: new Date(at).toISOString(),
            });
            if (summary.sent.length > 200) summary.sent.splice(0, summary.sent.length - 200);
          }
          const reply = typeof input.message === 'object' && input.message ? input.message : input;
          if (
            block.name === 'SendMessage' &&
            reply.type === 'shutdown_response' &&
            reply.approve === true &&
            Number.isFinite(at)
          )
            summary.shutdownAt = at;
        }
      } else if (record.type === 'user' && !record.isMeta) {
        status('working');
        const content = record.message?.content;
        const text =
          typeof content === 'string'
            ? content
            : Array.isArray(content)
              ? content
                  .filter((b: any) => b?.type === 'text' && typeof b.text === 'string')
                  .map((b: any) => b.text)
                  .join('\n')
              : '';
        if (text.includes('<teammate-message') && Number.isFinite(at)) {
          summary.messages.push(...teammateMessages(text, new Date(at).toISOString()));
          if (summary.messages.length > 200)
            summary.messages.splice(0, summary.messages.length - 200);
        }
      } else if (record.type === 'system' && record.subtype === 'turn_duration') status('idle');
      // Native task notifications identify completed child runtimes by their exact agent ID.
      if (
        record.type === 'queue-operation' &&
        record.operation === 'enqueue' &&
        typeof record.content === 'string' &&
        Number.isFinite(at)
      ) {
        for (const notification of record.content.matchAll(
          /<task-notification>([\s\S]*?)<\/task-notification>/g,
        )) {
          const id = /<task-id>([a-zA-Z0-9_-]{1,160})<\/task-id>/.exec(notification[1])?.[1];
          const state = /<status>(completed|failed|killed|stopped)<\/status>/.exec(
            notification[1],
          )?.[1];
          if (id && state) {
            if (summary.ended.size >= 1024)
              summary.ended.delete(summary.ended.keys().next().value!);
            summary.ended.set(id, { status: 'ended', at });
          }
        }
      }
    } else if (harness === 'codex') {
      if (record.type === 'turn_context')
        summary.model = nativeModel(record.payload?.model) ?? summary.model;
      if (record.type === 'event_msg') {
        if (record.payload?.type === 'task_started') status('working');
        else if (['task_complete', 'turn_aborted'].includes(record.payload?.type)) status('idle');
      }
    }
  }
}
