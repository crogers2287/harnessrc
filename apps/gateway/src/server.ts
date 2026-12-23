import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createRelayMcp } from '../../mcp/src/server.ts';
import { RelayClient } from '../../mcp/src/client.ts';
import { registerWorkbenchFiles } from './workbench-files.ts';
import { registerWorkbenchTerminals } from './workbench-terminal.ts';
import { dshTerminalOutput } from './dsh-terminal.ts';
import { answerTerminalPrompt, terminalActivity, terminalPrompt } from './terminal-prompt.ts';
import { taskInputSchema } from '@harnessrc/protocol';
import { SessionCommands } from './commands.ts';
import { notificationFeed } from './notifications.ts';
import { sendMedia } from './media-response.ts';
import { readNativeFile } from './native-file.ts';
import { nativeFiles, controlReason, HARNESS_CONTROLS } from '@harnessrc/protocol';
import { publishArtifact } from './artifacts.ts';
import { VoiceService, MAX_VOICE_BYTES, voiceMimeSchema } from './voice.ts';
import { sendMessage } from './messages.ts';
import { ProviderSwaps, launchSettings } from './provider-swap.ts';
import { ClaudeModels } from './claude-model.ts';
import { ClaudePermissions } from './claude-permissions.ts';
import { PiModels } from './pi-model.ts';
import { createHash, randomUUID } from 'node:crypto';
import { deliverSteer } from './steering.ts';
import { Launcher, launchRequestSchema } from './launch.ts';
import { HelperConversations } from './helper.ts';
import { compactionReport, continuationPrompt } from './handoff.ts';
import { resolveTranscript } from '../../../packages/adapters/src/transcripts.ts';
import { HelperAttention, helperNoticeSchema } from './helper-attention.ts';
import { sessionUsage } from './usage.ts';
import { createProviderUsage, type UsageCard } from './provider-usage.ts';
import Fastify, { type FastifyRequest, type FastifyReply } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import staticPlugin from '@fastify/static';
import {
  existsSync,
  mkdirSync,
  createReadStream,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { z, ZodError } from 'zod';
import { MAX_ATTACHMENT_BYTES } from '../../../packages/storage/src/attachments.ts';
import { Store } from '@harnessrc/storage';
import type { SessionView } from '@harnessrc/protocol';
import { Auth, hash, type Device } from './auth.ts';
import { Runtime } from './runtime.ts';
import { startHookServer } from './hook-server.ts';
import { TailnetAuth, type TailnetNode } from './tailnet.ts';
import type { Config } from './config.ts';
declare module 'fastify' {
  interface FastifyRequest {
    device: Device;
    tailnetNode?: TailnetNode;
  }
}
export async function createGateway(
  config: Config,
  options: {
    startRuntime?: boolean;
    hook?: boolean;
    store?: Store;
    tailnetLookup?: (ip: string) => Promise<TailnetNode>;
    providerUsage?: (refresh: boolean) => Promise<UsageCard[]>;
  } = {},
) {
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  const store = options.store ?? new Store(path.join(config.dataDir, 'gateway.db'));
  const runtime = new Runtime(store, config);
  const voice = new VoiceService(config.voice);
  const launcher = new Launcher(
    store,
    config.launchProfiles,
    runtime.clients,
    new Map(config.codexDaemons.map((d) => [d.hostId, d.socket])),
    runtime.dshHosts,
    runtime.zcodeHosts,
  );
  launcher.recover();
  runtime.claudeModels = new ClaudeModels(runtime, launcher);
  runtime.claudePermissions = new ClaudePermissions(runtime);
  runtime.piModels = new PiModels(runtime, config.transcripts.pi);
  const helper = new HelperConversations(store, config.helperConnections);
  const attention = new HelperAttention(
    store,
    config.helperAttention.enabled && config.helperConnections.length > 0,
    config.helperAttention.waitingMinutes,
  );
  const commands = new SessionCommands(runtime);
  const providerSwaps = new ProviderSwaps(runtime, launcher);
  const tailnet = new TailnetAuth(options.tailnetLookup);
  const auth = new Auth(store, config.dataDir);
  const relayOrigins = new Set([
    new URL(config.origin).origin,
    ...(config.tailnet ? [new URL(config.tailnet.endpoint).origin] : []),
  ]);
  const previewOrigins = [...new Set(config.workbenchPreviewOrigins ?? [])].filter(
    (origin) => !relayOrigins.has(origin),
  );
  const app = Fastify({ logger: false, bodyLimit: 256 * 1024, trustProxy: false });
  app.addContentTypeParser(
    'application/octet-stream',
    { parseAs: 'buffer', bodyLimit: MAX_ATTACHMENT_BYTES },
    (_req, body, done) => done(null, body),
  );
  await app.register(cookie);
  await app.register(rateLimit, {
    max: 600,
    timeWindow: '1 minute',
    // Public bundle/icon requests are not agent operations. Limiting them can
    // leave a reload blank; authenticated APIs and WebSockets retain the limit.
    allowList: (req) => !req.url.startsWith('/api/') && req.url.split('?')[0] !== '/ws',
  });
  await app.register(websocket, { options: { maxPayload: 65536 } });
  const setTokens = (reply: FastifyReply, tokens: { access: string; refresh: string }) => {
    reply.setCookie('rc_access', tokens.access, {
      httpOnly: true,
      secure: config.secureCookies,
      sameSite: 'strict',
      path: '/',
      maxAge: 900,
    });
    reply.setCookie('rc_refresh', tokens.refresh, {
      httpOnly: true,
      secure: config.secureCookies,
      sameSite: 'strict',
      path: '/api/auth',
      maxAge: 30 * 24 * 60 * 60,
    });
  };
  app.addHook('onRequest', async (req, reply) => {
    reply
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header('Access-Control-Expose-Headers', 'Content-Disposition, Content-Range, Accept-Ranges')
      .header(
        'Content-Security-Policy',
        `default-src 'self'; connect-src 'self' ws: wss: ${config.tailnet?.endpoint ?? ''}; img-src 'self' data: blob: ${config.tailnet?.endpoint ?? ''}; media-src 'self' blob: ${config.tailnet?.endpoint ?? ''}; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-src 'self' blob: ${[...relayOrigins, ...previewOrigins].join(' ')}; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`,
      );
    const url = req.url.split('?')[0];
    if (!url.startsWith('/api/') && url !== '/ws') return;
    reply.header('Cache-Control', 'no-store');
    const origins = [
      config.origin,
      ...(config.tailnet ? [new URL(config.tailnet.endpoint).origin] : []),
    ];
    if (req.headers.origin && !origins.includes(req.headers.origin))
      return reply.code(403).send({ error: 'Origin not allowed' });
    if (
      (url === '/ws' || url.endsWith('/workbench-terminal/stream')) &&
      !origins.includes(req.headers.origin ?? '')
    )
      return reply.code(403).send({ error: 'WebSocket origin required' });
    if (config.tailnet && req.headers.origin && origins.includes(req.headers.origin)) {
      reply
        .header('Access-Control-Allow-Origin', req.headers.origin)
        .header('Vary', 'Origin')
        .header('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS')
        .header('Access-Control-Allow-Headers', 'Content-Type, X-RC-Request, X-RC-Generation')
        .header('Access-Control-Allow-Private-Network', 'true');
      if (req.method === 'OPTIONS') return reply.code(204).send();
    }
    if (url === '/api/connection') return;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-rc-request'] !== '1')
      return reply.code(403).send({ error: 'CSRF request header required' });
    if (['/api/auth/pair', '/api/auth/refresh'].includes(url)) return;
    try {
      req.tailnetNode = config.tailnet ? await tailnet.identify(req.raw) : undefined;
      req.device = req.tailnetNode
        ? auth.tailnetDevice(req.tailnetNode)
        : auth.authenticate(req.cookies.rc_access);
    } catch {
      // Browser navigation from native chat does not carry the app's credentials.
      // Route only known downloads to the configured private ingress, which still
      // authenticates the Tailscale peer and checks session access. Never forward tokens.
      const download =
        url === '/api/android/apk' ||
        /^\/api\/sessions\/[A-Za-z0-9_-]+\/(?:attachments\/[A-Za-z0-9_.-]+|media\/[A-Za-z0-9_-]+\/\d+)$/.test(
          url,
        );
      if (
        config.tailnet &&
        ['GET', 'HEAD'].includes(req.method) &&
        download &&
        req.headers.host === new URL(config.origin).host &&
        req.headers.host !== new URL(config.tailnet.endpoint).host
      )
        return reply.redirect(new URL(url, config.tailnet.endpoint).href, 302);
      return reply.code(401).send({ error: 'Authentication required or expired' });
    }
    auth.seen(req.device.id);
  });
  app.setErrorHandler((error, req, reply) => {
    const status = error instanceof ZodError ? 400 : ((error as any).statusCode ?? 409);
    store.audit(req.device?.id ?? 'anonymous', 'request.failed', null, {
      route: req.routeOptions.url,
      error: (error as Error).message,
    });
    reply
      .code(status >= 400 ? status : 500)
      .send({ error: error instanceof ZodError ? 'Invalid request' : (error as Error).message });
  });
  const check = (req: FastifyRequest, id: string, control = false) => {
    const session = store.session(id);
    if (!auth.allowed(req.device, id, control))
      throw Object.assign(new Error('Session permission denied'), { statusCode: 403 });
    if (
      control &&
      !req.url.split('?')[0].endsWith('/provider-swap') &&
      store.db
        .prepare(
          "SELECT 1 FROM provider_swaps WHERE session_id=? AND json_extract(receipt,'$.status')='restarting'",
        )
        .get(id)
    )
      throw Object.assign(
        new Error(
          'Provider restart is in progress; inspect its receipt before controlling this session',
        ),
        { statusCode: 409 },
      );
    if (
      control &&
      req.headers['x-rc-generation'] !== undefined &&
      req.headers['x-rc-generation'] !== session.generation
    )
      throw Object.assign(new Error('Session owner changed; attach again before controlling it'), {
        statusCode: 409,
      });
  };
  registerWorkbenchTerminals(app, store, runtime, auth, config);
  registerWorkbenchFiles(app, store, runtime, config);
  app.get('/api/voice', async () => ({ enabled: voice.enabled, maxSeconds: 180 }));
  app.post(
    '/api/sessions/:id/dictation',
    {
      bodyLimit: MAX_VOICE_BYTES,
      config: { rateLimit: { max: 6, timeWindow: '1 minute' } },
    },
    async (req) => {
      const { id } = z.object({ id: z.string() }).parse(req.params);
      check(req, id, true);
      const { mime } = z.object({ mime: voiceMimeSchema }).parse(req.query);
      if (!Buffer.isBuffer(req.body))
        throw Object.assign(new Error('Send a binary audio recording'), { statusCode: 400 });
      const result = await voice.transcribe(req.body, mime);
      // Only operation metadata is audited; audio and transcript are never persisted here.
      store.audit(req.device.id, 'voice.transcribe', id, {
        bytes: req.body.length,
        cleaned: result.cleaned,
      });
      return result;
    },
  );
  // One query per table per call: this runs for every session on every socket push.
  const sessionViews = (device: Device, includeLegacy = false): SessionView[] => {
    const now = Date.now();
    const blocked = new Set<string>();
    const pending = new Map<string, number>();
    const kinds = new Map<string, Set<string>>();
    for (const r of store.db
      .prepare(
        "SELECT session_id,status,body FROM interactions WHERE status IN ('pending','answered','responding','uncertain')",
      )
      .all()) {
      const id = r.session_id as string;
      blocked.add(id);
      if (r.status !== 'pending') continue;
      const body = JSON.parse(r.body as string);
      if (Date.parse(body.expiresAt) <= now) continue;
      pending.set(id, (pending.get(id) ?? 0) + 1);
      kinds.set(id, (kinds.get(id) ?? new Set()).add(body.type));
    }
    const queued = new Map(
      store.db
        .prepare(
          "SELECT session_id,count(*) n FROM tasks WHERE status='pending' GROUP BY session_id",
        )
        .all()
        .map((r) => [r.session_id as string, Number(r.n)]),
    );
    const preferences = new Map(
      store.db
        .prepare('SELECT session_id,name,pinned,archived FROM session_preferences')
        .all()
        .map((r) => [r.session_id as string, r]),
    );
    const legacyHelpers = helper.legacySessionIds();
    return store
      .sessions()
      .filter((s) => auth.allowed(device, s.id) && (includeLegacy || !legacyHelpers.has(s.id)))
      .map((s) => {
        const preference = preferences.get(s.id);
        const canManage = auth.allowed(device, s.id, true);
        return {
          ...s,
          status: blocked.has(s.id) ? ('blocked' as const) : s.status,
          relayName: preference?.name as string | undefined,
          pinned: !!preference?.pinned,
          archived: !!preference?.archived,
          canManage,
          capabilities: canManage
            ? s.capabilities
            : Object.fromEntries(
                Object.entries(s.capabilities).map(([k, v]) => [
                  k,
                  k.startsWith('read') || k === 'streamConversation' ? v : false,
                ]),
              ),
          pendingCount: pending.get(s.id) ?? 0,
          pendingKinds: [...(kinds.get(s.id) ?? [])],
          queuedCount: queued.get(s.id) ?? 0,
        };
      });
  };
  app.get('/api/connection', async () => ({ tailnetEndpoint: config.tailnet?.endpoint ?? null }));
  app.get('/health', async () => ({ ok: true }));
  // APKs are operator-published artifacts, never arbitrary client-supplied paths.
  const androidDir = config.androidDir ?? path.join(config.dataDir, 'android');
  const androidApk = path.join(androidDir, 'relay.apk');
  const androidRelease = () =>
    z
      .object({
        version: z.string(),
        versionCode: z.number().int().positive().optional(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .parse(JSON.parse(readFileSync(path.join(androidDir, 'release.json'), 'utf8')));
  const androidUrl = () => `${config.tailnet?.endpoint ?? config.origin}/api/android/apk`;
  app.get('/api/android', async () => {
    if (!existsSync(androidApk)) return { available: false };
    const { version, sha256 } = androidRelease();
    return { available: true, version, sha256, size: statSync(androidApk).size, url: androidUrl() };
  });
  // In-app updater: only releases that carry a versionCode can be offered as updates.
  app.get('/api/android/latest', async (_req, reply) => {
    if (!existsSync(androidApk))
      return reply.code(404).send({ error: 'Android package not published' });
    const release = androidRelease();
    if (!release.versionCode)
      return reply.code(404).send({ error: 'Published Android package has no versionCode' });
    return {
      versionCode: release.versionCode,
      versionName: release.version,
      sha256: release.sha256,
      size: statSync(androidApk).size,
      url: androidUrl(),
    };
  });
  app.get('/api/android/apk', async (_req, reply) => {
    if (!existsSync(androidApk))
      return reply.code(404).send({ error: 'Android package not published' });
    return reply
      .type('application/vnd.android.package-archive')
      .header('Content-Disposition', 'attachment; filename="Relay.apk"')
      .header('Cache-Control', 'no-store')
      .header('Content-Length', statSync(androidApk).size)
      .send(createReadStream(androidApk));
  });
  app.post(
    '/api/auth/pair',
    { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { key, name } = z
        .object({ key: z.string().min(32).max(256), name: z.string().trim().min(1).max(80) })
        .parse(req.body);
      try {
        setTokens(reply, auth.pair(key, name));
        return { ok: true };
      } catch {
        throw Object.assign(new Error('Invalid pairing key'), { statusCode: 401 });
      }
    },
  );
  app.post('/api/auth/refresh', async (req, reply) => {
    try {
      setTokens(reply, auth.refresh(req.cookies.rc_refresh));
      return { ok: true };
    } catch {
      throw Object.assign(new Error('Device authentication expired'), { statusCode: 401 });
    }
  });
  app.get('/api/auth/me', async (req) => ({ device: req.device }));
  app.post('/api/auth/logout', async (req, reply) => {
    const { hash } = await import('./auth.ts');
    for (const token of [req.cookies.rc_access, req.cookies.rc_refresh])
      if (token) store.db.prepare('DELETE FROM tokens WHERE hash=?').run(hash(token));
    reply.clearCookie('rc_access', { path: '/' }).clearCookie('rc_refresh', { path: '/api/auth' });
    return { ok: true };
  });
  const launchAdmin = (req: FastifyRequest) => {
    if (!req.device.admin)
      throw Object.assign(new Error('Administrator required to create sessions'), {
        statusCode: 403,
      });
  };
  app.get('/api/launch/profiles', async (req) => {
    launchAdmin(req);
    return { profiles: await launcher.catalog() };
  });
  const helperTools = (req: FastifyRequest) => async () => {
    // Private, short-lived access token retains the initiating device's exact
    // authorization. Never give credentials to the model or persist plaintext.
    const tokens = auth.issue(req.device.id);
    const client = new RelayClient(config.origin, {
      fetch: async (url, init) => {
        const result = await app.inject({
          url: new URL(url).pathname + new URL(url).search,
          method: (init.method ?? 'GET') as 'GET' | 'POST' | 'PATCH' | 'DELETE',
          headers: {
            ...(init.headers as Record<string, string>),
            cookie: `rc_access=${tokens.access}`,
          },
          payload: init.body as string | undefined,
        });
        return new Response(result.body, { status: result.statusCode });
      },
    });
    const server = createRelayMcp(client);
    const mcp = new McpClient({ name: 'relay-app-helper', version: '1.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const cleanup = () => {
      store.db
        .prepare('DELETE FROM tokens WHERE hash=? OR hash=?')
        .run(hash(tokens.access), hash(tokens.refresh));
    };
    try {
      await server.connect(a);
      await mcp.connect(b);
    } catch (e) {
      cleanup();
      throw e;
    }
    const list = (await mcp.listTools()).tools.filter((t) => t.name !== 'relay_upload');
    return {
      list,
      call: (name: string, args: Record<string, unknown>) =>
        mcp.callTool({ name, arguments: args }),
      close: async () => {
        cleanup();
        await mcp.close();
        await server.close();
      },
    };
  };
  app.get('/api/helper', async (req) => {
    launchAdmin(req);
    return { ...(await helper.view(req.device.id)), attention: attention.view() };
  });
  app.get('/api/helper/attention', async (req) => {
    launchAdmin(req);
    return attention.view();
  });
  app.post(
    '/api/sessions/:id/helper-notices',
    { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } },
    async (req) => {
      launchAdmin(req);
      const { id } = z.object({ id: z.string() }).parse(req.params);
      check(req, id, true);
      if (req.headers['x-rc-generation'] !== store.session(id).generation)
        throw Object.assign(new Error('Attach to the current session before notifying'), {
          statusCode: 409,
        });
      return attention.notify(id, helperNoticeSchema.parse(req.body), req.device.id);
    },
  );
  app.post(
    '/api/helper',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req) => {
      launchAdmin(req);
      const receipt = await helper.start(req.body, req.device.id, helperTools(req));
      return receipt;
    },
  );
  app.post('/api/helper/messages', async (req) => {
    launchAdmin(req);
    return helper.message(req.body, req.device.id, helperTools(req));
  });
  app.post('/api/helper/stop', async (req) => {
    launchAdmin(req);
    return helper.stop(req.device.id);
  });
  app.get('/api/launch/folders', async (req) => {
    launchAdmin(req);
    const {
      profileId,
      path: folder,
      search,
      offset,
    } = z
      .object({
        profileId: z.string(),
        path: z.string().optional(),
        search: z.string().max(200).optional(),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .parse(req.query);
    return launcher.folders(profileId, folder, search, offset);
  });
  app.get('/api/launch/default-permission', async (req) => {
    launchAdmin(req);
    const { profileId, cwd } = z
      .object({ profileId: z.string(), cwd: z.string().max(4096).optional() })
      .parse(req.query);
    return { permission: await launcher.defaultPermission(profileId, cwd) };
  });
  app.post(
    '/api/launch/folders',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req) => {
      launchAdmin(req);
      const input = z
        .object({ profileId: z.string(), name: z.string().min(1).max(80) })
        .strict()
        .parse(req.body);
      return launcher.createFolder(input.profileId, input.name, req.device.id);
    },
  );
  app.get('/api/launch/:id', async (req) => {
    launchAdmin(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const receipt = launcher.receipt(id);
    if (!receipt) throw Object.assign(new Error('Launch not found'), { statusCode: 404 });
    return receipt;
  });
  app.post(
    '/api/launch',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req) => {
      launchAdmin(req);
      const receipt = await launcher.launch(launchRequestSchema.parse(req.body), req.device.id);
      if (runtime.dshHosts.has(receipt.hostId))
        void runtime.dshHosts.get(receipt.hostId)!.refresh();
      else if (runtime.zcodeHosts.has(receipt.hostId))
        void runtime.zcodeHosts.get(receipt.hostId)!.refresh();
      else void runtime.refresh(receipt.hostId);
      return receipt;
    },
  );
  app.get('/api/sessions', async (req) => ({ sessions: sessionViews(req.device) }));
  app.get('/api/sessions/:id/provider-swap', async (req) => {
    const { id } = req.params as { id: string };
    check(req, id);
    return providerSwaps.catalog(id);
  });
  app.post('/api/sessions/:id/provider-swap', async (req) => {
    const { id } = req.params as { id: string };
    check(req, id, true);
    launchAdmin(req);
    return providerSwaps.restart(id, req.body, req.device.id);
  });
  // Quick restart of a saved or closed session with the settings it was launched with:
  // resume the exact native conversation when Claude Code / Codex can, else start fresh in its folder.
  app.post(
    '/api/sessions/:id/relaunch',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req) => {
      const { id } = req.params as { id: string };
      const { requestId } = z.object({ requestId: z.uuid() }).strict().parse(req.body);
      check(req, id, true);
      launchAdmin(req);
      const s = store.session(id);
      if (!s.cwd)
        throw Object.assign(new Error('This session has no known folder to restart in'), {
          statusCode: 409,
        });
      // Agampo (pi) sessions are bound by transcript path; resume takes the id from its name.
      const nativeId =
        s.harness === 'pi' && s.nativeSessionKind === 'path'
          ? /_([0-9a-f-]{36})\.jsonl$/i.exec(s.nativeSessionId)?.[1]
          : s.nativeSessionKind === 'id'
            ? s.nativeSessionId
            : undefined;
      const resume =
        ['claude', 'codex', 'pi'].includes(s.harness) && z.uuid().safeParse(nativeId).success
          ? nativeId
          : undefined;
      const saved = launchSettings(store, s);
      let profileId = saved.profileId;
      try {
        if (profileId) launcher.profile(profileId);
      } catch {
        profileId = undefined;
      }
      // A Codex conversation can only resume on its own model provider, whoever started it.
      if (s.harness === 'codex' && resume) {
        const owner = await launcher.codexThreadProvider(s.hostId, resume);
        const match = owner ? launcher.codexProfile(s.hostId, owner) : undefined;
        const current = profileId ? launcher.profile(profileId).codexProvider : undefined;
        if (match && (!profileId || (current ?? 'openai') !== owner)) {
          profileId = match.id;
          saved.model = s.model;
          saved.permission = undefined;
        }
      }
      // Sessions Relay did not start: use the first profile for the same harness on the same host.
      profileId ??= (await launcher.catalog({ hostId: s.hostId, harness: s.harness })).find(
        (p) => p.hostId === s.hostId && p.harness === s.harness,
      )?.id;
      if (!profileId)
        throw Object.assign(
          new Error('No launch profile matches this session. Use "Relaunch with new settings".'),
          { statusCode: 409 },
        );
      const name = (s.sessionName || s.project || 'Restarted session').slice(0, 80);
      const receipt = await launcher.launch(
        {
          requestId,
          profileId,
          cwd: s.cwd,
          name,
          model: saved.model ?? '',
          ...(saved.permission ? { permission: saved.permission, permissionConfirmed: true } : {}),
          ...(resume ? { resume } : {}),
          restart: true,
          prompt: ['dsh', 'zcode'].includes(s.harness)
            ? `Continue the work from the previous session "${name}" in this folder.`
            : '',
        },
        req.device.id,
      );
      if (resume && receipt.status === 'started')
        store.db.prepare('UPDATE session_preferences SET archived=0 WHERE session_id=?').run(id);
      store.audit(req.device.id, 'session.relaunch', id, { requestId, resumed: !!resume });
      if (runtime.dshHosts.has(receipt.hostId))
        void runtime.dshHosts.get(receipt.hostId)!.refresh();
      else if (runtime.zcodeHosts.has(receipt.hostId))
        void runtime.zcodeHosts.get(receipt.hostId)!.refresh();
      else void runtime.refresh(receipt.hostId);
      return { ...receipt, mode: resume ? 'resume' : 'fresh' };
    },
  );
  // Draft a continuation for any harness. Nothing launches here; the client
  // edits the prompt and starts the new session through /api/launch.
  app.post(
    '/api/sessions/:id/handoff',
    { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } },
    async (req) => {
      const { id } = req.params as { id: string };
      check(req, id);
      launchAdmin(req);
      const s = store.session(id);
      const events = store.events(id, 0, 5000);
      const summary = helper.summaryConnection();
      const result = await compactionReport(
        events,
        summary?.connection,
        summary?.headers ?? (() => ({})),
      );
      let transcriptPath: string | undefined;
      const root = (config.transcripts as Record<string, string | undefined>)[s.harness];
      if (root && ['claude', 'codex', 'omp', 'pi'].includes(s.harness))
        transcriptPath = await resolveTranscript(s, root).catch(() => undefined);
      let reportPath: string | undefined;
      try {
        const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
        const dir = path.join(config.dataDir, 'handoffs', `${id}-${stamp}`);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        reportPath = path.join(dir, 'handoff.md');
        writeFileSync(reportPath, result.report.trim() + '\n', { mode: 0o600 });
      } catch {
        reportPath = undefined;
      }
      store.audit(req.device.id, 'session.handoff.drafted', id, { source: result.source });
      return {
        sessionId: id,
        cwd: s.cwd,
        name: `${s.sessionName || s.project}`.slice(0, 70),
        harness: s.harness,
        source: result.source,
        model: result.model,
        diagnostic: result.diagnostic,
        reportPath,
        prompt: continuationPrompt(s, result.report, transcriptPath, reportPath),
      };
    },
  );
  app.get('/api/sessions/:id/provider-swap/:requestId', async (req, reply) => {
    const { id, requestId } = z.object({ id: z.string(), requestId: z.uuid() }).parse(req.params);
    check(req, id);
    const saved = providerSwaps.receipt(requestId);
    if (!saved || saved.sessionId !== id)
      return reply.code(404).send({ error: 'Restart receipt not found' });
    const receipt = await providerSwaps.inspect(requestId);
    if (!receipt || receipt.sessionId !== id)
      return reply.code(404).send({ error: 'Restart receipt not found' });
    return receipt;
  });
  app.get('/api/hosts', async (req) => ({
    hosts: [
      ...runtime.clients.values(),
      ...[...runtime.dshHosts.values()].map((h) => ({
        host: {
          id: h.config.id,
          name: h.config.name,
          connected: h.connected,
          diagnostic: h.diagnostic,
        },
      })),
      ...[...runtime.zcodeHosts.values(), ...runtime.piStudioHosts.values()].map((h) => ({
        host: {
          id: h.config.id,
          name: h.config.name,
          connected: h.connected,
          diagnostic: h.diagnostic,
        },
      })),
    ].map((c) =>
      req.device.admin ? c.host : { id: c.host.id, name: c.host.name, connected: c.host.connected },
    ),
  }));
  // Cleanup is an explicit, reversible review operation. Only ended or saved
  // native sessions are eligible; offline/unknown or live idle sessions stay visible.
  app.get('/api/workbench/preview-origins', async (req) => ({
    origins: req.device.admin ? previewOrigins : [],
  }));
  // Generated single-file HTML receives an opaque sandbox origin. The route
  // only serves already-published artifacts, never arbitrary filesystem paths.
  app.get('/api/sessions/:id/workbench-html/:file', async (req, reply) => {
    const { id, file } = z.object({ id: z.string(), file: z.uuid() }).parse(req.params);
    check(req, id);
    if (
      !store.db
        .prepare('SELECT 1 FROM artifacts WHERE session_id=? AND attachment_id=?')
        .get(id, file)
    )
      return reply.code(404).send({ error: 'Published artifact not found' });
    const { row, bytes } = runtime.attachments.read(store.session(id), file, true);
    if (!/\.html?$/i.test(String(row.name)) || bytes.length > 5 * 1024 * 1024)
      return reply.code(415).send({ error: 'Preview supports published HTML under 5 MiB' });
    const policy =
      "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors " +
      [...relayOrigins].join(' ');
    return reply
      .header('Content-Security-Policy', policy)
      .header('Cache-Control', 'private, no-store')
      .header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()')
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Content-Type-Options', 'nosniff')
      .type('text/html; charset=utf-8')
      .send(bytes);
  });
  app.get('/api/sessions/:id/workbench-artifacts', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    check(req, id);
    const { before } = z
      .object({ before: z.coerce.number().int().positive().default(Number.MAX_SAFE_INTEGER) })
      .parse(req.query);
    const rows = store.db
      .prepare(
        `SELECT sequence,body FROM events WHERE session_id=? AND sequence<?
      AND (json_extract(body,'$.kind')='artifact.created' OR json_type(body,'$.data.nativeFiles')='array')
      ORDER BY sequence DESC LIMIT 50`,
      )
      .all(id, before);
    return {
      events: rows.map((row) => ({
        ...JSON.parse(String(row.body)),
        sequence: Number(row.sequence),
      })),
      hasMore: rows.length === 50,
    };
  });
  app.post('/api/workbench/archive', async (req) => {
    const { ids, protectedIds } = z
      .object({
        ids: z.array(z.string().min(1).max(128)).min(1).max(100),
        protectedIds: z.array(z.string().min(1).max(128)).max(1000).default([]),
      })
      .strict()
      .parse(req.body);
    const protectedSet = new Set(protectedIds);
    const cutoff = Date.now() - 30 * 86400000;
    const results = store.transaction(() =>
      [...new Set(ids)].map((id) => {
        const view = sessionViews(req.device, true).find((s) => s.id === id);
        const reject = (reason: string) => ({ id, archived: false, reason });
        if (!view || !view.canManage) return reject('Session unavailable or not controllable');
        if (protectedSet.has(id) || view.pinned || view.archived)
          return reject('Protected or already archived');
        if (
          view.status === 'working' ||
          view.status === 'blocked' ||
          view.status === 'unknown' ||
          (view.status !== 'ended' && view.presence !== 'saved') ||
          (view.connected && view.status !== 'ended')
        )
          return reject('Native session not safely inactive');
        const activity = Date.parse(view.lastActivity);
        if (!Number.isFinite(activity) || activity > cutoff)
          return reject('Recent or unknown activity');
        if (
          store.tasks(id).some((t) => !['completed', 'failed', 'cancelled'].includes(t.status)) ||
          store
            .interactions(id)
            .some((i) => ['pending', 'answered', 'responding', 'uncertain'].includes(i.status)) ||
          store.db
            .prepare(
              "SELECT 1 FROM message_receipts WHERE session_id=? AND status IN ('sending','uncertain')",
            )
            .get(id) ||
          store.db
            .prepare("SELECT 1 FROM workbench_shells WHERE json_extract(key,'$[0]')=?")
            .get(id)
        )
          return reject('Outstanding work, interaction, delivery or terminal');
        store.db.prepare('INSERT OR IGNORE INTO session_preferences(session_id) VALUES(?)').run(id);
        store.db.prepare('UPDATE session_preferences SET archived=1 WHERE session_id=?').run(id);
        store.audit(req.device.id, 'workbench.archive', id, {});
        return { id, archived: true, reason: 'Archived without terminating native session' };
      }),
    );
    for (const result of results) if (result.archived) store.emit('change', result.id);
    return { results };
  });
  app.patch('/api/sessions/:id/preferences', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    check(req, id, true);
    const patch = z
      .object({
        name: z.string().trim().min(1).max(120).nullable().optional(),
        pinned: z.boolean().optional(),
        archived: z.boolean().optional(),
      })
      .strict()
      .parse(req.body);
    store.transaction(() => {
      store.db.prepare('INSERT OR IGNORE INTO session_preferences(session_id) VALUES(?)').run(id);
      if (patch.name !== undefined)
        store.db
          .prepare('UPDATE session_preferences SET name=? WHERE session_id=?')
          .run(patch.name, id);
      if (patch.pinned !== undefined)
        store.db
          .prepare('UPDATE session_preferences SET pinned=? WHERE session_id=?')
          .run(Number(patch.pinned), id);
      if (patch.archived !== undefined)
        store.db
          .prepare('UPDATE session_preferences SET archived=? WHERE session_id=?')
          .run(Number(patch.archived), id);
      store.audit(req.device.id, 'session.preferences', id, patch);
    });
    store.emit('change', id);
    return { session: sessionViews(req.device, true).find((s) => s.id === id) };
  });
  app.get('/api/sessions/:id', async (req) => {
    const { id } = req.params as { id: string };
    check(req, id);
    return {
      session: sessionViews(req.device, true).find((s) => s.id === id),
      terminalOutput: await (async () => {
        const session = store.session(id);
        const socket = runtime.dshHosts.get(session.hostId)?.config.terminalSocket;
        return socket && session.status === 'working'
          ? dshTerminalOutput(socket, session.nativeSessionId)
          : '';
      })(),
      interactions: store.interactions(id),
      tasks: store.tasks(id),
      plan: store.latestPlan(id),
      commands: commands.catalog(id),
    };
  });
  app.get('/api/sessions/:id/terminal-prompt', async (req, reply) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    check(req, id);
    const prompt = await terminalPrompt(runtime, id);
    if (!prompt) return reply.code(404).send({ error: 'No terminal prompt to show' });
    return prompt;
  });
  app.get('/api/sessions/:id/terminal-activity', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    check(req, id);
    return { activity: (await terminalActivity(runtime, id)) ?? null };
  });
  app.post('/api/sessions/:id/terminal-prompt/answer', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    check(req, id, true);
    const body = z
      .union([
        z.object({
          choice: z.number().int().min(0).max(11),
          seen: z.object({
            options: z.array(z.string().max(200)).min(2).max(12),
            selected: z.number().int().min(0).max(11),
          }),
        }),
        z.object({ key: z.enum(['up', 'down', 'enter', 'esc', 'ctrl+a', 'q']) }),
      ])
      .parse(req.body);
    return answerTerminalPrompt(runtime, id, req.device.id, body);
  });
  app.get('/api/sessions/:id/goal', async (req) => {
    const { id } = req.params as { id: string };
    check(req, id);
    const adapter = runtime.adapters.get(id);
    if (!adapter?.goal)
      return {
        supported: false,
        reason: 'This harness connection does not expose native goals to Relay.',
      };
    return adapter.goal(store.session(id));
  });
  app.get('/api/sessions/:id/subagents', async (req) => {
    const { id } = req.params as { id: string };
    check(req, id);
    const session = store.session(id);
    if (session.harness === 'dsh') {
      await runtime.dshHosts.get(session.hostId)?.refresh();
      return {
        supported: true,
        subagents: store
          .sessions()
          .filter((child) => child.parentSessionId === id && child.hostId === session.hostId)
          .filter((child) => auth.allowed(req.device, child.id))
          .map((child) => ({
            id: createHash('sha256').update(`${id}:${child.id}`).digest('hex'),
            nativeSessionId: child.nativeSessionId,
            name: child.sessionName || child.project || 'Sub-agent',
            model: child.model,
            status: child.status,
            updatedAt: child.lastActivity,
          })),
      };
    }
    if (!runtime.subagents.supported(session))
      return { supported: false, subagents: [], messages: [] };
    const result = await runtime.subagents.catalog(session);
    // Pane teammates are also Relay sessions of their own: link the ones this device may open so
    // a teammate can be messaged directly, and trust Herdr when it says the process is gone.
    const panes = store
      .sessions()
      .filter((x) => x.parentSessionId === id && x.hostId === session.hostId);
    return {
      supported: true,
      ...result,
      subagents: result.subagents.map((agent) => {
        const own = agent.pane
          ? panes.find((x) => x.nativeSessionId === agent.nativeSessionId)
          : undefined;
        if (!own) return agent;
        return {
          ...agent,
          status: own.status === 'ended' && agent.status === 'working' ? 'ended' : agent.status,
          ...(auth.allowed(req.device, own.id) ? { sessionId: own.id } : {}),
        };
      }),
    };
  });
  app.get('/api/sessions/:id/subagents/:child/events', async (req) => {
    const { id, child } = z
      .object({ id: z.string(), child: z.string().regex(/^[a-f0-9]{64}$/) })
      .parse(req.params);
    check(req, id);
    const query = z
      .object({
        before: z.coerce.number().int().min(1).default(Number.MAX_SAFE_INTEGER),
        limit: z.coerce.number().int().min(1).max(200).default(100),
      })
      .parse(req.query);
    const parent = store.session(id);
    if (parent.harness === 'dsh') {
      await runtime.dshHosts.get(parent.hostId)?.refresh();
      const linked = store
        .sessions()
        .find(
          (candidate) =>
            candidate.parentSessionId === id &&
            candidate.hostId === parent.hostId &&
            createHash('sha256').update(`${id}:${candidate.id}`).digest('hex') === child,
        );
      if (!linked) throw new Error('Subagent does not belong to this session');
      check(req, linked.id);
      await runtime.prepareConversation(linked.id);
      return { events: store.conversationEvents(linked.id, query.before, query.limit) };
    }
    return runtime.subagents.conversation(store.session(id), child, query.before, query.limit);
  });
  app.get('/api/sessions/:id/events', async (req) => {
    const { id } = req.params as { id: string };
    check(req, id);
    await runtime.prepareConversation(id);
    const query = z
      .object({
        after: z.coerce.number().int().min(0).default(0),
        before: z.coerce.number().int().min(1).optional(),
        conversation: z.enum(['1']).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(100),
      })
      .parse(req.query);
    return {
      events: query.conversation
        ? store.conversationEvents(id, query.before ?? Number.MAX_SAFE_INTEGER, query.limit)
        : store.events(id, query.after, query.limit, query.before),
    };
  });
  app.post(
    '/api/sessions/:id/artifacts',
    {
      bodyLimit: MAX_ATTACHMENT_BYTES,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (req) => {
      const { id } = req.params as { id: string };
      check(req, id, true);
      if (!Buffer.isBuffer(req.body)) throw new Error('Expected binary artifact content');
      return publishArtifact(
        store,
        runtime.attachments,
        store.session(id),
        req.device.id,
        req.query,
        req.body,
      );
    },
  );
  app.get('/api/sessions/:id/attachments', async (req) => {
    const { id } = req.params as { id: string };
    check(req, id);
    return { attachments: runtime.attachments.list(store.session(id)) };
  });
  app.post(
    '/api/sessions/:id/attachments',
    { bodyLimit: MAX_ATTACHMENT_BYTES, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req) => {
      const { id } = req.params as { id: string };
      check(req, id, true);
      const session = store.session(id);
      if (!session.capabilities.attachFiles)
        throw new Error('File delivery is not connected for this session');
      const { name, mime } = z
        .object({
          name: z.string().min(1).max(200),
          mime: z
            .string()
            .max(100)
            .regex(/^[\w.+-]+\/[\w.+-]+$/)
            .default('application/octet-stream'),
        })
        .parse(req.query);
      if (!Buffer.isBuffer(req.body)) throw new Error('Expected binary file content');
      const attachment = runtime.attachments.add(session, name, mime, req.body);
      store.audit(req.device.id, 'attachment.upload', id, {
        attachmentId: attachment.id,
        size: attachment.size,
      });
      return { attachment };
    },
  );
  app.get('/api/sessions/:id/attachments/:file', async (req, reply) => {
    const { id, file } = req.params as { id: string; file: string };
    check(req, id);
    const { row, bytes } = runtime.attachments.read(store.session(id), file, true);
    return sendMedia(req, reply, String(row.name), String(row.mime), bytes);
  });
  app.delete('/api/sessions/:id/attachments/:file', async (req) => {
    const { id, file } = req.params as { id: string; file: string };
    check(req, id, true);
    runtime.attachments.remove(store.session(id), file);
    store.audit(req.device.id, 'attachment.remove', id, { attachmentId: file });
    return { ok: true };
  });
  const permissionChanges = new Set<string>();
  const runCommand = async (id: string, deviceId: string, input: unknown) => {
    if (permissionChanges.has(id))
      throw new Error('Session controls are changing. Refresh before another command.');
    permissionChanges.add(id);
    try {
      return await commands.run(id, deviceId, input);
    } finally {
      permissionChanges.delete(id);
    }
  };

  for (const kind of ['permissions', 'mode'] as const) {
    const setter = kind === 'permissions' ? 'setPermissions' : 'setMode';
    app.get(`/api/sessions/:id/${kind}`, async (req) => {
      const { id } = req.params as { id: string };
      check(req, id);
      const adapter = runtime.adapters.get(id);
      if (!adapter?.[kind])
        return {
          supported: false,
          options: [],
          reason:
            controlReason(store.session(id).harness, kind) ??
            (kind === 'mode'
              ? 'This session’s native connection does not expose agent mode changes yet.'
              : 'This session’s native connection does not expose permission changes yet. Existing harness permissions remain in effect.'),
        };
      await runtime.assertBinding(store.session(id));
      return adapter[kind]!(store.session(id));
    });
    app.post(`/api/sessions/:id/${kind}`, async (req) => {
      const { id } = req.params as { id: string };
      check(req, id, true);
      const body = z
        .object({
          value: z.string().min(1).max(100),
          expected: z.string(),
          confirm: z.literal(true),
        })
        .strict()
        .parse(req.body);
      const adapter = runtime.adapters.get(id);
      if (!adapter?.[setter])
        throw Object.assign(new Error(`Native ${kind} changes unavailable`), {
          statusCode: 409,
        });
      if (permissionChanges.has(id))
        throw Object.assign(new Error('A permission change is already in progress'), {
          statusCode: 409,
        });
      permissionChanges.add(id);
      try {
        await runtime.assertBinding(store.session(id));
        store.audit(req.device.id, `${kind}.requested`, id, { value: body.value });
        const result = await adapter[setter]!(store.session(id), body.value, body.expected);
        store.audit(req.device.id, `${kind}.applied`, id, { value: result.current });
        return result;
      } finally {
        permissionChanges.delete(id);
      }
    });
  }
  app.get('/api/harness-controls', async () => ({ harnesses: HARNESS_CONTROLS }));
  app.get('/api/sessions/:id/models', async (req) => {
    const { id } = req.params as { id: string };
    check(req, id);
    const adapter = runtime.adapters.get(id);
    if (!adapter?.models)
      throw new Error(
        controlReason(store.session(id).harness, 'model') ?? 'Native model selection unavailable',
      );
    await runtime.assertBinding(store.session(id));
    return adapter.models(store.session(id));
  });
  const providerUsage = options.providerUsage ?? createProviderUsage();
  app.get('/api/provider-usage', async (req) => {
    const { refresh } = z.object({ refresh: z.literal('1').optional() }).parse(req.query);
    return { providers: await providerUsage(refresh === '1') };
  });
  app.get('/api/sessions/:id/usage', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    check(req, id);
    return sessionUsage(store, id);
  });
  app.post('/api/sessions/:id/model', async (req) => {
    const { id } = req.params as { id: string };
    check(req, id, true);
    const value = z
      .object({
        provider: z.string().min(1).max(160),
        model: z.string().min(1).max(160),
        reasoningEffort: z.string().max(80).optional(),
      })
      .strict()
      .parse(req.body);
    const adapter = runtime.adapters.get(id);
    if (!adapter?.setModel) throw new Error('Native model selection unavailable');
    if (permissionChanges.has(id))
      throw Object.assign(new Error('A session setting change is already in progress'), {
        statusCode: 409,
      });
    permissionChanges.add(id);
    try {
      await runtime.assertBinding(store.session(id));
      const result = await adapter.setModel(store.session(id), value);
      if (result.current) {
        const session = store.session(id);
        session.model = result.current.model;
        session.modelUpdatedAt = new Date().toISOString();
        store.saveSession(session);
      }
      store.audit(req.device.id, 'session.model', id, value);
      return result;
    } finally {
      permissionChanges.delete(id);
    }
  });
  app.get('/api/sessions/:id/message-receipts/:requestId', async (req) => {
    const { id, requestId } = req.params as { id: string; requestId: string };
    check(req, id);
    z.uuid().parse(requestId);
    const receipt = store.db
      .prepare('SELECT result,status FROM message_receipts WHERE request_id=? AND session_id=?')
      .get(requestId, id);
    if (!receipt) return { nativeSeen: false };
    const result = JSON.parse(String(receipt.result ?? '{}'));
    const nativeId = result.task?.id ?? requestId;
    const echo = store.db
      .prepare(
        `SELECT 1 FROM events WHERE session_id=?
      AND json_extract(body,'$.kind')='user.message'
      AND (json_extract(body,'$.data.taskId')=? OR json_extract(body,'$.data.requestId')=?) LIMIT 1`,
      )
      .get(id, nativeId, nativeId);
    // A Claude steer claimed by a hook that never acknowledged it (hook killed, turn
    // interrupted) or invalidated by a restart will never echo: say so instead of
    // leaving the bubble waiting forever. Claimed rows are never re-delivered.
    const hook = echo
      ? undefined
      : (store.db
          .prepare('SELECT status,created_at FROM claude_hook_messages WHERE id=? AND session_id=?')
          .get(requestId, id) as { status: string; created_at: string } | undefined);
    const lost =
      !!hook &&
      (hook.status === 'stale' ||
        (hook.status === 'claimed' && Date.now() - Date.parse(hook.created_at) > 120_000));
    return {
      nativeSeen: !!echo,
      confirmed: receipt.status === 'confirmed',
      ...(lost ? { lost: true } : {}),
    };
  });
  app.post('/api/sessions/:id/commands', async (req) => {
    const { id } = req.params as { id: string };
    check(req, id, true);
    return runCommand(id, req.device.id, req.body);
  });
  app.post('/api/sessions/:id/compact-now', async (req) => {
    const { id } = req.params as { id: string };
    check(req, id, true);
    if (permissionChanges.has(id))
      throw new Error('Session controls are changing. Refresh before another command.');
    permissionChanges.add(id);
    try {
      return await commands.compactNow(id, req.device.id, req.body);
    } finally {
      permissionChanges.delete(id);
    }
  });
  app.post('/api/sessions/:id/messages', async (req) => {
    const { id } = req.params as { id: string };
    check(req, id, true);
    const body = taskInputSchema.parse(req.body);
    if (/^\/[a-zA-Z][\w:-]*(?: |$)/.test(body.prompt.trim())) {
      if (body.attachments.length) throw new Error('Send slash commands without attachments.');
      return runCommand(id, req.device.id, {
        requestId: body.idempotencyKey,
        generation: store.session(id).generation,
        line: body.prompt,
      });
    }
    return sendMessage(runtime, id, req.device.id, req.body);
  });
  app.post('/api/sessions/:id/tasks', async (req) => {
    const { id } = req.params as { id: string };
    check(req, id, true);
    if (/^\/[a-zA-Z][\w:-]*(?: |$)/.test(taskInputSchema.parse(req.body).prompt.trim()))
      throw new Error('Slash commands cannot be queued. Use Send to execute a native command.');
    const task = runtime.queue.add(id, req.body);
    store.audit(req.device.id, 'task.queue', id, { taskId: task.id });
    return { task };
  });
  app.patch('/api/sessions/:id/tasks/:task', async (req) => {
    const { id, task } = req.params as { id: string; task: string };
    check(req, id, true);
    const { prompt } = z.object({ prompt: z.string() }).parse(req.body);
    const updated = runtime.queue.edit(id, task, prompt);
    store.audit(req.device.id, 'task.edit', id, { taskId: task });
    return { task: updated };
  });
  app.delete('/api/sessions/:id/tasks/:task', async (req) => {
    const { id, task } = req.params as { id: string; task: string };
    check(req, id, true);
    const updated = runtime.queue.cancel(id, task);
    store.audit(req.device.id, 'task.cancel', id, { taskId: task });
    return { task: updated };
  });
  app.post('/api/sessions/:id/tasks/:task/dismiss', async (req) => {
    const { id, task } = req.params as { id: string; task: string };
    check(req, id, true);
    const updated = runtime.queue.dismiss(id, task);
    store.audit(req.device.id, 'task.dismiss', id, { taskId: task });
    return { task: updated };
  });
  app.post('/api/sessions/:id/tasks/:task/retry', async (req) => {
    const { id, task } = req.params as { id: string; task: string };
    check(req, id, true);
    const { idempotencyKey } = z
      .object({ idempotencyKey: z.string().min(16).max(128) })
      .strict()
      .parse(req.body);
    const created = runtime.queue.retry(id, task, idempotencyKey);
    store.audit(req.device.id, 'task.retry', id, { taskId: task, newTaskId: created.id });
    return { task: created };
  });
  app.post('/api/sessions/:id/queue', async (req) => {
    const { id } = req.params as { id: string };
    check(req, id, true);
    const body = z
      .object({ paused: z.boolean().optional(), order: z.array(z.string()).optional() })
      .parse(req.body);
    if (body.paused !== undefined) runtime.queue.pause(id, body.paused);
    if (body.order) runtime.queue.reorder(id, body.order);
    store.audit(req.device.id, 'queue.update', id, body);
    return { ok: true };
  });
  app.get('/api/sessions/:id/media/:eventId/:index', async (req, reply) => {
    const { id, eventId, index } = z
      .object({ id: z.string(), eventId: z.uuid(), index: z.coerce.number().int().min(0).max(31) })
      .parse(req.params);
    check(req, id, false);
    const session = store.session(id);
    const row = store.db
      .prepare('SELECT body FROM events WHERE id=? AND session_id=?')
      .get(eventId, id);
    const event = row ? JSON.parse(String(row.body)) : undefined;
    const file = event && nativeFiles(event)[index];
    const host = runtime.dshHosts.get(session.hostId);
    const local = config.hosts.some((h) => h.id === session.hostId && h.localFiles);
    if (!file || (!host && !local) || event.nativeSessionId !== session.nativeSessionId)
      return reply.code(404).send({ error: 'Conversation file not found' });
    let result;
    try {
      result = host ? await host.native.file(file.path) : await readNativeFile(file.path);
    } catch (error) {
      if (
        ['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES'].includes(
          (error as NodeJS.ErrnoException).code || '',
        )
      )
        return reply.code(404).send({ error: 'Conversation file unavailable' });
      throw error;
    }
    return sendMedia(req, reply, file.path.split('/').pop() || 'file', result.mime, result.bytes);
  });
  app.post('/api/interactions/:id/respond', async (req) => {
    const { id } = req.params as { id: string };
    const i = store.interaction(id);
    check(req, i.sessionId, true);
    const { response } = z.object({ response: z.unknown() }).parse(req.body);
    return { interaction: await runtime.broker.respond(id, response, req.device.id) };
  });
  app.post('/api/sessions/:id/steer', async (req) => {
    const { id } = req.params as { id: string };
    check(req, id, true);
    const s = store.session(id);
    const { prompt, idempotencyKey } = z
      .object({ prompt: z.string().trim().min(1).max(32000), idempotencyKey: z.uuid().optional() })
      .parse(req.body);
    if (!s.capabilities.steerActiveTurn || !runtime.adapters.get(id)?.steer)
      throw new Error('Native steering unavailable');
    return deliverSteer(
      store,
      idempotencyKey ?? randomUUID(),
      req.device.id,
      id,
      prompt,
      async () => {
        await runtime.assertBinding(s);
        await runtime.adapters.get(id)!.steer!(s, prompt);
        store.audit(req.device.id, 'turn.steer', id, {});
      },
    );
  });
  app.post('/api/sessions/:id/interrupt', async (req) => {
    const { id } = req.params as { id: string };
    check(req, id, true);
    const s = store.session(id);
    z.object({ confirm: z.literal(true) }).parse(req.body);
    if (!s.capabilities.interruptTurn || !runtime.adapters.get(id)?.interrupt)
      throw new Error('Native interruption unavailable');
    await runtime.assertBinding(s);
    await runtime.adapters.get(id)!.interrupt!(s);
    store.audit(req.device.id, 'turn.interrupt', id, {});
    return { ok: true };
  });
  app.get('/api/devices', async (req) => {
    const devices = store.db
      .prepare(
        'SELECT d.id,d.name,d.admin,d.revoked,d.created_at,a.last_seen FROM devices d LEFT JOIN device_activity a ON a.device_id=d.id WHERE ? OR d.id=?',
      )
      .all(req.device.admin ? 1 : 0, req.device.id)
      .map((d) => ({ ...d, current: d.id === req.device.id }));
    if (!req.device.admin) return { devices };
    return {
      devices,
      grants: store.db.prepare('SELECT * FROM grants').all(),
    };
  });
  app.post('/api/devices/pairing', async (req) => ({
    key: auth.pairCode(req.device),
    expiresIn: 300,
  }));
  app.delete('/api/devices/:id', async (req) => {
    auth.revoke(req.device, (req.params as { id: string }).id);
    return { ok: true };
  });
  app.put('/api/devices/:id/grants/:session', async (req) => {
    const { id, session } = req.params as { id: string; session: string };
    const { control } = z.object({ control: z.boolean() }).parse(req.body);
    auth.grant(req.device, id, session, control);
    return { ok: true };
  });
  app.get('/api/audit', async (req) => {
    if (!req.device.admin)
      throw Object.assign(new Error('Administrator required'), { statusCode: 403 });
    return {
      entries: store.db.prepare('SELECT * FROM audit ORDER BY sequence DESC LIMIT 100').all(),
    };
  });
  app.get('/api/notifications', async (req) => {
    const query = z
      .object({
        after: z.coerce.number().int().nonnegative().optional(),
        since: z.coerce.number().nonnegative().default(0),
      })
      .parse(req.query);
    return notificationFeed(store, auth, req.device, query.after, query.since);
  });
  app.get('/ws', { websocket: true }, (socket, req) => {
    const notificationsOnly = (req.query as { notifications?: string }).notifications === '1';
    const token = req.cookies.rc_access;
    let timer: NodeJS.Timeout | undefined;
    let lastSent = '';
    const push = (heartbeat = false) => {
      try {
        const device = req.tailnetNode
          ? auth.tailnetDevice(req.tailnetNode)
          : auth.authenticate(token);
        if (socket.readyState !== 1) return;
        if (notificationsOnly) {
          socket.send(JSON.stringify({ type: 'notifications' }));
          return;
        }
        // Most store changes leave every view identical; resending ~300 KB of
        // session rows several times a second drowns phones on cellular links.
        const message = JSON.stringify({ type: 'invalidate', sessions: sessionViews(device) });
        if (message === lastSent) {
          // Clients treat ~25s of silence as a dead socket.
          if (heartbeat) socket.send(JSON.stringify({ type: 'heartbeat' }));
          return;
        }
        lastSent = message;
        socket.send(message);
      } catch {
        socket.close(4001, 'Authentication expired');
      }
    };
    const changed = () => {
      if (timer) return;
      timer = setTimeout(
        () => {
          timer = undefined;
          push();
        },
        notificationsOnly ? 1000 : 500,
      );
    };
    const authCheck = setInterval(() => push(true), notificationsOnly ? 30000 : 10000);
    const event = (value: { sessionId: string }) => {
      try {
        const device = req.tailnetNode
          ? auth.tailnetDevice(req.tailnetNode)
          : auth.authenticate(token);
        if (!auth.allowed(device, value.sessionId)) return;
        if (notificationsOnly) {
          changed();
          return;
        }
        if (socket.bufferedAmount > 4 * 1024 * 1024) {
          socket.close(1013, 'Reconnect for durable replay');
          return;
        }
        if (socket.readyState === 1) socket.send(JSON.stringify({ type: 'event', event: value }));
      } catch {
        socket.close(4001, 'Authentication expired');
      }
    };
    store.on('event', event);
    store.on('change', changed);
    socket.on('message', () => socket.close(1008, 'Client commands use authenticated HTTP'));
    socket.on('close', () => {
      clearInterval(authCheck);
      clearTimeout(timer);
      store.off('change', changed);
      store.off('event', event);
    });
    push();
  });
  const dist = path.resolve('apps/web/dist');
  if (existsSync(dist)) {
    await app.register(staticPlugin, { root: dist });
    app.setNotFoundHandler((req, reply) =>
      req.url.startsWith('/api/')
        ? reply.code(404).send({ error: 'Not found' })
        : reply.sendFile('index.html'),
    );
  }
  const hookServer =
    options.hook === false
      ? undefined
      : await startHookServer(runtime, path.join(config.dataDir, 'hooks.sock'));
  app.addHook('onClose', async () => {
    await helper.close();
    clearInterval(attentionTimer);
    await runtime.stop();
    if (hookServer) await new Promise<void>((resolve) => hookServer.close(() => resolve()));
    store.close();
  });
  if (options.startRuntime !== false) runtime.start();
  const attentionTimer =
    options.startRuntime === false ? undefined : setInterval(() => attention.tick(), 30000);
  attentionTimer?.unref();
  return { app, runtime, store, auth };
}
