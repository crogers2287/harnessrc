import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Store } from '@harnessrc/storage';
import { terminalContext, terminalContextKey } from '../../../packages/protocol/src/terminal-context.ts';
import type { Runtime } from './runtime.ts';
import type { Auth } from './auth.ts';
import type { Config } from './config.ts';
import { ApprovalGuard, keyName } from './agent-input.ts';

/** systemd user units often omit ~/.local/bin from PATH, where the Herdr installer puts the CLI. */
export function herdrBinary(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  if (env.RC_HERDR_BINARY) return env.RC_HERDR_BINARY;
  const local = join(home, '.local', 'bin', 'herdr');
  return existsSync(local) ? local : 'herdr';
}

const fail = (message: string, statusCode = 409) => Object.assign(new Error(message), { statusCode });
const paneSchema = z.object({ pane_id: z.string(), terminal_id: z.string() });
const frameSchema = z.object({ type: z.literal('terminal.frame'), encoding: z.literal('ansi'), bytes: z.string().max(4 * 1024 * 1024), full: z.boolean().optional() });
const inputSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('terminal.input'), bytes: z.string().max(32768).regex(/^[A-Za-z0-9+/]*={0,2}$/) }).strict(),
  z.object({ type: z.literal('terminal.resize'), cols: z.number().int().min(2).max(300), rows: z.number().int().min(2).max(120) }).strict(),
]);
type ShellRow = { key: string; label: string; pane: string | null; terminal: string | null; state: string };
export function registerWorkbenchTerminals(app: FastifyInstance, store: Store, runtime: Runtime, auth: Auth, config: Config) {
  // The storage migration owns durable shell metadata; no terminal content is persisted.
  const leases = new Map<string, () => void>();
  const lookup = (key: string) => store.db.prepare('SELECT * FROM workbench_shells WHERE key=?').get(key) as unknown as ShellRow | undefined;
  const allowed = new Set(config.workbenchTerminalHosts ?? []);
  const resolve = (req: FastifyRequest, id: string) => {
    if (!req.device.admin) throw fail('Administrator required for host shell access', 403);
    const session = store.session(id);
    const context = terminalContext(session);
    const client = runtime.clients.get(session.hostId);
    if (!context || !session.connected || !client?.host.connected || !allowed.has(session.hostId)
      || runtime.dshHosts.has(session.hostId) || runtime.zcodeHosts.has(session.hostId)
      || runtime.piStudioHosts.has(session.hostId))
      throw fail('Dedicated terminal unavailable for this session or host');
    return { session, context, client, key: terminalContextKey(context) };
  };
  const verify = async (req: FastifyRequest, id: string, key: string) => {
    const target = resolve(req, id);
    if (target.key !== key) throw fail('Session host, CWD or generation changed');
    await runtime.assertBinding(target.session);
    const native = await target.client.assertBinding(target.session);
    if ((native.foreground_cwd ?? native.cwd) !== target.context.cwd) throw fail('Native working directory changed; refresh the session');
    if (resolve(req, id).key !== key) throw fail('Session context changed during verification');
    return target;
  };
  const validatePane = async (target: ReturnType<typeof resolve>, row: ShellRow) => {
    if (!row.pane || !row.terminal || row.state !== 'ready') throw fail('Shell creation is unconfirmed; inspect Herdr before recovery');
    const current = await target.client.request('pane.get', { pane_id: row.pane });
    const pane = paneSchema.parse(current.pane);
    if (pane.terminal_id !== row.terminal || pane.pane_id !== row.pane ||
        row.pane === target.session.paneId || row.terminal === target.session.terminalId ||
        store.sessions().some(s => s.hostId === target.session.hostId && (s.paneId === row.pane || s.terminalId === row.terminal)))
      throw fail('Human shell identity is no longer safe');
    return pane;
  };
  app.get('/api/sessions/:id/workbench-terminal', async req => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    try {
      const target = resolve(req, id);
      const row = lookup(target.key);
      return { available: true, context: target.context, state: row?.state ?? 'new' };
    } catch (e) { return { available: false, reason: (e as Error).message }; }
  });
  app.post('/api/sessions/:id/workbench-terminal', async req => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const initial = resolve(req, id);
    const expected = z.object({ key: z.string().max(16384) }).strict().parse(req.body);
    if (expected.key !== initial.key) throw fail('Selected session changed');
    const target = await verify(req, id, initial.key);
    let row = lookup(target.key);
    if (!row) {
      const label = 'relay-shell-' + createHash('sha256').update(target.key).digest('hex').slice(0, 20);
      // Reserve synchronously before the native call. A crash/lost reply remains uncertain;
      // no blind retry or automatic second shell creation.
      store.db.prepare("INSERT INTO workbench_shells(key,label,state) VALUES(?,?,'creating')").run(target.key, label);
      try {
        const result = await target.client.request('tab.create', {
          workspace_id: target.session.workspaceId, cwd: target.context.cwd, label, focus: false,
        }, 15000);
        const pane = paneSchema.parse(result.root_pane);
        if (pane.pane_id === target.session.paneId || pane.terminal_id === target.session.terminalId)
          throw fail('Native shell response unexpectedly matches agent pane');
        store.db.prepare("UPDATE workbench_shells SET pane=?,terminal=?,state='ready' WHERE key=?").run(pane.pane_id, pane.terminal_id, target.key);
        store.audit(req.device.id, 'workbench.shell.create', id, { hostId: target.context.hostId, label });
      } catch {
        store.db.prepare("UPDATE workbench_shells SET state='uncertain' WHERE key=?").run(target.key);
        throw fail('Shell creation uncertain; inspect dedicated Herdr tab before recovery');
      }
      row = lookup(target.key)!;
    }
    await validatePane(target, row);
    await verify(req, id, target.key);
    return { context: target.context, key: target.key };
  });
  app.get('/api/sessions/:id/workbench-terminal/stream', { websocket: true }, (socket, req) => {
    let child: ChildProcessWithoutNullStreams | undefined;
    let key: string | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let startup: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    let ready = false;
    let checkInFlight = false;
    const stop = () => {
      if (closed) return;
      closed = true;
      clearInterval(timer); clearTimeout(startup);
      if (key && leases.get(key) === release) leases.delete(key);
      if (child) {
        if (!child.stdin.destroyed) child.stdin.end(JSON.stringify({ type: 'terminal.release' }) + '\n');
        // End only the CLI controller, never the Herdr-owned PTY.
        const proc = child;
        const kill = setTimeout(() => proc.kill(), 1000); kill.unref();
      }
    };
    const close = (code = 1011, reason = 'Terminal disconnected') => {
      stop();
      if (socket.readyState === 1) socket.close(code, reason);
    };
    const release = () => close(1001, 'Gateway closing');
    socket.on('close', stop);
    socket.on('error', stop);
    const refreshAuth = () => {
      req.device = req.tailnetNode ? auth.tailnetDevice(req.tailnetNode) : auth.authenticate(req.cookies.rc_access);
    };
    socket.on('message', (raw, binary) => {
      if (closed || !ready || !child || !key) return;
      try {
        refreshAuth();
        const id = (req.params as { id: string }).id;
        if (resolve(req, id).key !== key || binary) return close(1008, 'Terminal context changed');
        const parsed = inputSchema.safeParse(JSON.parse(raw.toString()));
        if (!parsed.success) return close(1008, 'Invalid terminal input');
        if (child.stdin.writableLength > 256 * 1024) return close(1013, 'Terminal input backpressure');
        child.stdin.write(JSON.stringify(parsed.data) + '\n');
      } catch { close(1008, 'Terminal authorization or context changed'); }
    });
    void (async () => {
      try {
        const id = z.object({ id: z.string() }).parse(req.params).id;
        const query = z.object({ key: z.string().max(16384), cols: z.coerce.number().int().min(2).max(300), rows: z.coerce.number().int().min(2).max(120) }).parse(req.query);
        refreshAuth();
        const target = await verify(req, id, query.key);
        const row = lookup(target.key);
        if (!row) throw fail('Create the dedicated shell first');
        const pane = await validatePane(target, row);
        if (closed) return;
        key = target.key;
        if (leases.has(key)) throw fail('Terminal already has a controller');
        leases.set(key, release);
        child = spawn(herdrBinary(), ['terminal', 'session', 'control', pane.terminal_id, '--cols', String(query.cols), '--rows', String(query.rows)], {
          shell: false, env: { ...process.env, HERDR_SOCKET_PATH: target.client.path }, stdio: 'pipe',
        });
        child.stdin.on('error', () => close());
        child.on('error', (error) => {
          req.log.warn({ err: error }, 'Herdr terminal controller failed to start');
          close(1011, 'Herdr controller unavailable');
        });
        child.on('exit', () => close(1011, 'Herdr controller exited'));
        child.stderr.resume();
        child.stdout.setEncoding('utf8');
        let buffer = '';
        startup = setTimeout(() => close(1011, 'Herdr terminal stream did not initialize'), 10000);
        child.stdout.on('data', (chunk: string) => {
          if (closed) return;
          buffer += chunk;
          if (buffer.length > 8 * 1024 * 1024) return close(1009, 'Terminal frame too large');
          let newline: number;
          while ((newline = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
            if (!line.trim()) continue;
            try {
              const record = JSON.parse(line);
              if (record.type === 'terminal.closed') return close();
              const frame = frameSchema.parse(record);
              if (socket.bufferedAmount > 4 * 1024 * 1024) return close(1013, 'Terminal output backpressure');
              if (socket.readyState !== 1) return stop();
              if (!ready) {
                ready = true; clearTimeout(startup);
                socket.send(JSON.stringify({ type: 'ready' }));
              }
              socket.send(JSON.stringify(frame));
            } catch { return close(1011, 'Unsupported Herdr terminal frame'); }
          }
        });
        timer = setInterval(() => {
          if (closed || checkInFlight) return;
          checkInFlight = true;
          void (async () => {
            try { refreshAuth(); const current = await verify(req, id, query.key); await validatePane(current, row); }
            catch { close(1008, 'Terminal authorization or binding changed'); }
            finally { checkInFlight = false; }
          })();
        }, 5000);
        store.audit(req.device.id, 'workbench.shell.attach', id, { hostId: target.context.hostId });
      } catch { close(1008, 'Terminal unavailable or already controlled'); }
    })();
  });
  // Live view of the session's own agent pane. `mode=control` takes the keyboard and sizes the pane
  // to the viewer (Herdr restores the attached client's size on release), so long prompts are not
  // cut to a small desktop pane. One controller per session; everyone else observes.
  const observers = new Set<() => void>();
  let closing = false;
  const controllers = new Map<string, () => void>();
  const approvalOpen = (id: string) => store.interactions(id).some(i => i.type.endsWith('approval')
    && ['pending', 'responding', 'uncertain'].includes(i.status) && Date.parse(i.expiresAt) > Date.now());
  const agentPane = async (target: ReturnType<typeof resolve>) => {
    const { paneId, terminalId } = target.session;
    if (!paneId || !terminalId) throw fail('Agent pane unknown');
    const pane = paneSchema.parse((await target.client.request('pane.get', { pane_id: paneId })).pane);
    if (pane.pane_id !== paneId || pane.terminal_id !== terminalId) throw fail('Agent pane identity changed');
    return pane;
  };
  app.get('/api/sessions/:id/agent-pane/stream', { websocket: true }, (socket, req) => {
    let child: ChildProcessWithoutNullStreams | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let startup: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    let ready = false;
    let checkInFlight = false;
    let control = false;
    let typed = 0;
    let typeAnyway = false;
    const guard = new ApprovalGuard();
    const id = (req.params as { id: string }).id;
    const stop = () => {
      if (closed) return;
      closed = true;
      clearInterval(timer); clearTimeout(startup);
      observers.delete(release);
      if (controllers.get(id) === release) controllers.delete(id);
      if (child) {
        const proc = child;
        if (control) {
          // Release restores the pane's own size; kill only the CLI controller if it lingers.
          if (!proc.stdin.destroyed) proc.stdin.end(JSON.stringify({ type: 'terminal.release' }) + '\n');
          setTimeout(() => proc.kill(), 1000).unref();
        } else proc.kill();
      }
      if (typed) store.audit(req.device.id, 'workbench.agent_pane.typed', id, { bytes: typed });
    };
    const close = (code = 1011, reason = 'Agent pane view disconnected') => {
      stop();
      if (socket.readyState === 1) socket.close(code, reason);
    };
    const release = () => closing ? close(1001, 'Gateway closing') : close(4409, 'Another device took control');
    socket.on('close', stop);
    socket.on('error', stop);
    socket.on('message', (raw, binary) => {
      if (closed || !ready || !child || !control) return; // observers cannot type
      try {
        refreshAuth();
        if (binary || !auth.allowed(req.device, id, true) || resolve(req, id).key !== contextKey)
          return close(1008, 'Agent pane authorization or context changed');
        const message = JSON.parse(raw.toString());
        // An explicit choice to type into a prompt Relay cannot identify; it lasts for that prompt only.
        if (message?.type === 'agent.type-anyway') { typeAnyway = true; return; }
        const parsed = inputSchema.safeParse(message);
        if (!parsed.success) return close(1008, 'Invalid terminal input');
        if (child.stdin.writableLength > 256 * 1024) return close(1013, 'Terminal input backpressure');
        if (parsed.data.type === 'terminal.input') {
          const data = Buffer.from(parsed.data.bytes, 'base64').toString('utf8');
          const approval = approvalOpen(id);
          const blocked = store.session(id).status === 'blocked';
          if (!blocked) typeAnyway = false;
          if (!guard.allow(data, approval || (blocked && !typeAnyway))) {
            socket.send(JSON.stringify({ type: 'refused', reason: approval ? 'approval-open' : 'prompt-open' }));
            return;
          }
          // Key names are audited; typed text is only counted, because it can hold secrets.
          const name = keyName(data);
          if (name) store.audit(req.device.id, 'workbench.agent_pane.keys', id, { keys: [name], live: true });
          else typed += data.length;
        }
        child.stdin.write(JSON.stringify(parsed.data) + '\n');
      } catch { close(1008, 'Agent pane authorization or context changed'); }
    });
    let contextKey = '';
    const refreshAuth = () => {
      req.device = req.tailnetNode ? auth.tailnetDevice(req.tailnetNode) : auth.authenticate(req.cookies.rc_access);
    };
    void (async () => {
      try {
        const query = z.object({ key: z.string().max(16384), cols: z.coerce.number().int().min(2).max(300), rows: z.coerce.number().int().min(2).max(120),
          mode: z.enum(['observe', 'control']).default('observe'), takeover: z.literal('1').optional() }).parse(req.query);
        refreshAuth();
        control = query.mode === 'control';
        if (control && !auth.allowed(req.device, id, true)) throw fail('Control permission required', 403);
        const target = await verify(req, id, query.key);
        contextKey = target.key;
        const pane = await agentPane(target);
        if (closed) return;
        if (control) {
          const current = controllers.get(id);
          if (current && !query.takeover) return close(4409, 'Another device is controlling this pane');
          current?.();
          controllers.set(id, release);
        }
        observers.add(release);
        child = spawn(herdrBinary(), ['terminal', 'session', control ? 'control' : 'observe', pane.terminal_id, '--cols', String(query.cols), '--rows', String(query.rows)], {
          shell: false, env: { ...process.env, HERDR_SOCKET_PATH: target.client.path }, stdio: 'pipe',
        });
        child.stdin.on('error', () => close());
        child.on('error', (error) => {
          req.log.warn({ err: error }, 'Herdr terminal observer failed to start');
          close(1011, 'Herdr observer unavailable');
        });
        child.on('exit', () => close(1011, 'Herdr observer exited'));
        child.stderr.resume();
        child.stdout.setEncoding('utf8');
        let buffer = '';
        startup = setTimeout(() => close(1011, 'Agent pane stream did not initialize'), 10000);
        child.stdout.on('data', (chunk: string) => {
          if (closed) return;
          buffer += chunk;
          if (buffer.length > 8 * 1024 * 1024) return close(1009, 'Terminal frame too large');
          let newline: number;
          while ((newline = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
            if (!line.trim()) continue;
            try {
              const record = JSON.parse(line);
              if (record.type === 'terminal.closed') return close();
              const frame = frameSchema.parse(record);
              if (socket.bufferedAmount > 4 * 1024 * 1024) return close(1013, 'Terminal output backpressure');
              if (socket.readyState !== 1) return stop();
              if (!ready) {
                ready = true; clearTimeout(startup);
                socket.send(JSON.stringify({ type: 'ready', mode: control ? 'control' : 'observe' }));
              }
              socket.send(JSON.stringify(frame));
            } catch { return close(1011, 'Unsupported Herdr terminal frame'); }
          }
        });
        timer = setInterval(() => {
          if (closed || checkInFlight) return;
          checkInFlight = true;
          void (async () => {
            try {
              refreshAuth();
              if (control && !auth.allowed(req.device, id, true)) throw fail('Control permission required', 403);
              await agentPane(await verify(req, id, query.key));
            }
            catch { close(1008, 'Agent pane authorization or binding changed'); }
            finally { checkInFlight = false; }
          })();
        }, 5000);
        store.audit(req.device.id, control ? 'workbench.agent_pane.control' : 'workbench.agent_pane.observe', id, { hostId: target.context.hostId, paneId: pane.pane_id });
      } catch { close(1008, 'Agent pane unavailable'); }
    })();
  });
  // Key names Herdr accepts. Text is never accepted here; Ctrl chords are single letters.
  const agentKey = z.union([z.enum(['up', 'down', 'left', 'right', 'enter', 'esc', 'tab', 'shift+tab', 'backspace']), z.string().regex(/^ctrl\+[a-z]$/)]);
  const keyLocks = new Set<string>();
  app.post('/api/sessions/:id/agent-pane/keys', async req => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const body = z.object({ key: z.string().max(16384), keys: z.array(agentKey).min(1).max(4) }).strict().parse(req.body);
    if (!auth.allowed(req.device, id, true)) throw fail('Control permission required', 403);
    if (keyLocks.has(id)) throw fail('Another key is being sent');
    keyLocks.add(id);
    try {
      const target = await verify(req, id, body.key);
      const pane = await agentPane(target);
      await target.client.request('agent.send_keys', { target: pane.pane_id, keys: body.keys });
      store.audit(req.device.id, 'workbench.agent_pane.keys', id, { hostId: target.context.hostId, keys: body.keys });
      return { sent: body.keys };
    } finally { keyLocks.delete(id); }
  });
  app.addHook('preClose', async () => {
    closing = true;
    for (const release of leases.values()) release();
    for (const release of observers) release();
  });
}
