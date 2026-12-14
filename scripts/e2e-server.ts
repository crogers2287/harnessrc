import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MockHarness } from '@harnessrc/testing';
import { createGateway } from '../apps/gateway/src/server.ts';
import { configSchema } from '../apps/gateway/src/config.ts';
const port = Number(process.env.RC_E2E_PORT || 4080);
const dir = await mkdtemp(path.join(tmpdir(), 'relay-e2e-'));
await mkdir('.data', { recursive: true, mode: 0o700 });
await writeFile('.data/e2e-directory', dir, { mode: 0o600 });
const mock = new MockHarness();
await mock.listen(path.join(dir, 'herdr.sock'), path.join(dir, 'native.sock'));
// A Claude Code pane blocked on a question that only the terminal shows (asked while Relay was
// down): Herdr reports it blocked, Relay has no interaction, and `pane.read` returns the screen.
const terminalOnly = new MockHarness();
terminalOnly.harness = 'claude';
terminalOnly.sessionId = 'demo-claude-terminal-prompt';
terminalOnly.terminalId = 'terminal-demo-claude';
terminalOnly.paneId = 'w2:p1';
terminalOnly.workspaceLabel = 'Release notes';
terminalOnly.cwd = '/projects/release-notes';
terminalOnly.status = 'blocked';
terminalOnly.screen = [
  '● I drafted the 0.4.2 release notes and the changelog entry.',
  '',
  '────────────────────────────────────────────────────────────',
  ' ☐ Publish',
  '',
  'Publish the release notes to the docs site now?',
  '',
  '❯ 1. Yes, publish now',
  '     Push docs/releases/0.4.2.md and open the PR',
  '  2. Not yet',
  '     Keep the draft local',
  '  3. Type something.',
  '',
  'Enter to select · ↑/↓ to navigate · Esc to cancel',
].join('\n');
const transcripts = path.join(dir, 'transcripts');
await mkdir(transcripts, { recursive: true });
await writeFile(
  path.join(transcripts, `${terminalOnly.sessionId}.jsonl`),
  JSON.stringify({
    uuid: 'demo-terminal-prompt-1',
    type: 'user',
    timestamp: new Date().toISOString(),
    message: { role: 'user', content: 'Draft the 0.4.2 release notes and ask before publishing.' },
  }) + '\n',
);
const config = configSchema.parse({
  dataDir: dir,
  port,
  origin: `http://localhost:${port}`,
  hosts: [
    { id: 'demo', name: 'Demo host', localFiles: true, socket: path.join(dir, 'herdr.sock') },
    { id: 'cli', name: 'CLI host', socket: path.join(dir, 'herdr-cli.sock') },
  ],
  transcripts: {
    claude: transcripts,
    codex: transcripts,
    omp: transcripts,
    hermes: path.join(dir, 'hermes.db'),
  },
  launchProfiles: [
    {
      id: 'test-claude',
      hostId: 'demo',
      label: 'Claude',
      harness: 'claude',
      workspaceId: 'w1',
      roots: [dir],
      permissionPresets: [
        {
          id: 'plan',
          name: 'Plan',
          description: 'Plan before making changes.',
          args: ['--permission-mode', 'plan'],
        },
      ],
    },
  ],
  bridges: [
    {
      hostId: 'demo',
      nativeSessionId: 'demo-codex',
      socket: path.join(dir, 'native.sock'),
      harness: 'mock',
    },
  ],
});
const { app, store } = await createGateway(config);
// Existing specs open the first stored session (Atlas API); register the CLI pane after it.
for (let i = 0; i < 200 && !store.sessions().some((s) => s.hostId === 'demo'); i++)
  await new Promise((resolve) => setTimeout(resolve, 25));
await terminalOnly.listen(path.join(dir, 'herdr-cli.sock'), path.join(dir, 'native-cli.sock'));
await app.listen({ host: '127.0.0.1', port });
for (const signal of ['SIGTERM', 'SIGINT'])
  process.on(
    signal,
    () =>
      void app
        .close()
        .then(() => mock.close())
        .then(() => terminalOnly.close())
        .then(() => process.exit(0)),
  );
