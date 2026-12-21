import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { configSchema } from '../../../apps/gateway/src/config.ts';
import { Launcher } from '../../../apps/gateway/src/launch.ts';
import { createGateway } from '../../../apps/gateway/src/server.ts';
import { CodexDaemon } from '../../adapters/src/codex-daemon.ts';

test('Codex quick restart uses the conversation’s own provider and model; a wrong profile is refused before launch', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'relay-relaunch-'));
  const originalRequest = CodexDaemon.prototype.request;
  const originalLaunch = Launcher.prototype.launch;
  const native: string[] = [];
  let provider = 'local_models';
  CodexDaemon.prototype.request = async function (method, params: any) {
    native.push(method);
    if (method === 'thread/read')
      return {
        thread: { id: params.threadId, modelProvider: provider, status: { type: 'notLoaded' } },
      };
    throw new Error('Unexpected native operation: ' + method);
  };
  const profile = {
    hostId: 'test',
    harness: 'codex',
    workspaceId: 'w',
    roots: [tmpdir()],
    allowCustomModel: true,
  };
  const gateway = await createGateway(
    configSchema.parse({
      dataDir: dir,
      origin: 'http://localhost:4080',
      hosts: [{ id: 'test', name: 'Test host', socket: path.join(dir, 'herdr.sock') }],
      transcripts: { claude: dir, codex: dir, omp: dir, hermes: path.join(dir, 'hermes.db') },
      codexDaemons: [{ hostId: 'test', socket: path.join(dir, 'codex.sock') }],
      launchProfiles: [
        { ...profile, id: 'native', label: 'Codex' },
        {
          ...profile,
          id: 'proxy',
          label: 'Codex via proxy',
          codexProvider: 'local_models',
          defaultModel: 'other-model',
        },
      ],
    }),
    { startRuntime: false },
  );
  try {
    const { app, auth, store, runtime } = gateway;
    const tokens = auth.pair(auth.pairingKey, 'Test browser');
    const headers = { cookie: `rc_access=${tokens.access}`, 'x-rc-request': '1' };
    const threadId = randomUUID();
    store.saveSession({
      id: 'dk2',
      hostId: 'test',
      harness: 'codex',
      nativeSessionId: threadId,
      nativeSessionKind: 'id',
      terminalId: 'gone',
      paneId: 'gone',
      project: 'dk2',
      cwd: tmpdir(),
      status: 'ended',
      connected: false,
      ownership: 'herdr-cli',
      capabilities: {},
      generation: 'g',
      lastActivity: new Date().toISOString(),
      preview: '',
      model: 'claude/claude-opus-5-5',
    } as any);
    const launched: any[] = [];
    Launcher.prototype.launch = async function (input) {
      launched.push(input);
      return { requestId: input.requestId, hostId: 'test', status: 'started' };
    };
    const relaunch = () =>
      app.inject({
        method: 'POST',
        url: '/api/sessions/dk2/relaunch',
        headers,
        payload: { requestId: randomUUID() },
      });
    const res = await relaunch();
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(launched[0].profileId, 'proxy');
    assert.equal(launched[0].model, 'claude/claude-opus-5-5');
    assert.equal(launched[0].resume, threadId);
    provider = 'openai';
    assert.equal((await relaunch()).statusCode, 200);
    assert.equal(launched[1].profileId, 'native');

    // "Restart with new settings" on the wrong profile stops before any thread or pane changes.
    Launcher.prototype.launch = originalLaunch;
    provider = 'local_models';
    native.length = 0;
    const client = runtime.clients.get('test')!;
    client.host.connected = true;
    client.snapshot = async () => ({ agents: [] }) as any;
    const refused = await app.inject({
      method: 'POST',
      url: '/api/launch',
      headers,
      payload: {
        requestId: randomUUID(),
        profileId: 'native',
        cwd: tmpdir(),
        name: 'dk2',
        model: 'gpt-x',
        resume: threadId,
      },
    });
    assert.equal(refused.statusCode, 409, refused.body);
    assert.match(refused.json().error, /only resume this conversation with "Codex via proxy"/);
    assert.deepEqual(native, ['thread/read']);
  } finally {
    CodexDaemon.prototype.request = originalRequest;
    Launcher.prototype.launch = originalLaunch;
    await gateway.app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
