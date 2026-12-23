import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '@harnessrc/storage';
import type { SessionView, Task } from '@harnessrc/protocol';
import { Launcher, launchProfileSchema } from '../../../apps/gateway/src/launch.ts';
import { defaultPermission } from '../../../apps/gateway/src/default-permission.ts';
import { Auth } from '../../../apps/gateway/src/auth.ts';
import {
  arrangeFiles,
  fileSize,
  type FileEntry,
} from '../../../apps/web/src/workbench-file-list.ts';
import { queueParts, queueWait } from '../../../apps/web/src/task-queue-view.ts';
import { topLevelSessions } from '../../../apps/web/src/session-filters.ts';

const files: FileEntry[] = [
  { name: 'b10.txt', kind: 'file', size: 5, mtime: '2026-01-02T00:00:00Z' },
  { name: 'src', kind: 'directory', mtime: '2026-01-09T00:00:00Z' },
  { name: 'b2.txt', kind: 'file', size: 50, mtime: '2026-01-03T00:00:00Z' },
  { name: 'a.md', kind: 'file', size: 9, mtime: '2026-01-01T00:00:00Z' },
];
const names = (by: 'name' | 'type' | 'modified' | 'size', descending = false, filter = '') =>
  arrangeFiles(files, { by, descending }, filter).map((f) => f.name);

test('files sort by name, type, modified and size in both directions, folders first', () => {
  assert.deepEqual(names('name'), ['src', 'a.md', 'b2.txt', 'b10.txt']);
  assert.deepEqual(names('name', true), ['src', 'b10.txt', 'b2.txt', 'a.md']);
  assert.deepEqual(names('type'), ['src', 'a.md', 'b2.txt', 'b10.txt']);
  assert.deepEqual(names('modified', true), ['src', 'b2.txt', 'b10.txt', 'a.md']);
  assert.deepEqual(names('size'), ['src', 'b10.txt', 'a.md', 'b2.txt']);
  assert.deepEqual(names('name', false, 'B TXT'), ['b2.txt', 'b10.txt']);
  assert.equal(fileSize(43_000_000), '41 MB');
});

const task = (id: string, status: Task['status'], more: Partial<Task> = {}): Task => ({
  id,
  sessionId: 's',
  nativeSessionId: 'n',
  generation: 'now',
  prompt: id,
  attachments: [],
  createdAt: '2026-01-01T00:00:00Z',
  position: 0,
  status,
  attempts: 1,
  idempotencyKey: id.padEnd(16, '-'),
  delivery: 'queued',
  ...more,
});
test('queue view separates waiting work, what holds it, and history', () => {
  const parts = queueParts({ generation: 'now' }, [
    task('second', 'pending', { position: 2 }),
    task('first', 'pending', { position: 1 }),
    task('done', 'completed'),
    task('chat', 'completed', { delivery: 'immediate' }),
    task('direct', 'uncertain', { delivery: 'immediate' }),
    task('old', 'running', { generation: 'before' }),
  ]);
  assert.deepEqual(
    parts.pending.map((t) => t.id),
    ['first', 'second'],
  );
  assert.deepEqual(
    parts.active.map((t) => t.id),
    ['direct'],
  );
  assert.deepEqual(parts.history.map((t) => t.id).sort(), ['done', 'old']);
  const session = { connected: true, pendingCount: 0, status: 'idle' } as SessionView;
  assert.match(queueWait(session, parts.active)!, /could not confirm/);
  assert.match(queueWait({ ...session, queuePaused: true }, [])!, /paused/);
  assert.match(queueWait({ ...session, pendingCount: 1 }, [])!, /your answer/);
  assert.equal(queueWait(session, []), undefined);
});

test('subagents are left out of the list and the archived total alike', () => {
  const all = [{ id: 'a' }, { id: 'b', parentSessionId: 'a' }, { id: 'c', parentSessionId: 'x' }];
  assert.deepEqual(
    topLevelSessions(all as SessionView[]).map((s) => s.id),
    ['a', 'c'],
  );
});

test('folder search and paging reach every folder', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'relay-folders-'));
  const store = new Store(path.join(root, 'db'));
  try {
    const home = path.join(root, 'home');
    for (let i = 0; i < 510; i++)
      await mkdir(path.join(home, `p${String(i).padStart(3, '0')}`), { recursive: true });
    const profile = launchProfileSchema.parse({
      id: 'codex',
      hostId: 'fred',
      label: 'Codex',
      harness: 'codex',
      workspaceId: 'w1',
      roots: [home],
    });
    const launcher = new Launcher(store, [profile], new Map());
    const first = await launcher.folders('codex');
    assert.deepEqual([first.directories.length, first.truncated, first.total], [500, true, 510]);
    const next = await launcher.folders('codex', undefined, '', 500);
    assert.deepEqual([next.directories.length, next.truncated], [10, false]);
    assert.equal(next.directories[0].name, 'p500');
    const found = await launcher.folders('codex', undefined, 'P509');
    assert.deepEqual(
      found.directories.map((d) => d.name),
      ['p509'],
    );
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('host default permission is read from the agent settings, and unknown stays unknown', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'relay-policy-'));
  const profile = (harness: string, more = {}) =>
    launchProfileSchema.parse({
      id: 'p',
      hostId: 'fred',
      label: 'P',
      harness,
      workspaceId: 'w1',
      roots: [home],
      ...more,
    });
  try {
    const cwd = path.join(home, 'project');
    await mkdir(path.join(cwd, '.claude'), { recursive: true });
    await mkdir(path.join(home, '.claude'));
    await mkdir(path.join(home, '.codex'));
    assert.equal((await defaultPermission(profile('claude'), cwd, home))?.name, 'Manual');
    await writeFile(
      path.join(home, '.claude/settings.json'),
      '{"permissions":{"defaultMode":"bypassPermissions"}}',
    );
    const host = await defaultPermission(profile('claude'), cwd, home);
    assert.deepEqual([host?.name, host?.source], ['Bypass permissions', 'host']);
    await writeFile(
      path.join(cwd, '.claude/settings.json'),
      '{"permissions":{"defaultMode":"plan"}}',
    );
    assert.equal((await defaultPermission(profile('claude'), cwd, home))?.source, 'project');
    const flagged = profile('claude', { args: ['--permission-mode', 'acceptEdits'] });
    assert.equal((await defaultPermission(flagged, cwd, home))?.name, 'Accept edits');
    assert.equal(
      await defaultPermission(profile('claude', { args: ['--settings', 'x'] }), cwd, home),
      undefined,
    );

    assert.equal(await defaultPermission(profile('codex'), cwd, home), undefined);
    const toml = path.join(home, '.codex/config.toml');
    await writeFile(
      toml,
      'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n[profiles.safe]\napproval_policy = "on-request"\n',
    );
    assert.equal((await defaultPermission(profile('codex'), cwd, home))?.name, 'Full access');
    await writeFile(
      toml,
      '[profiles.safe]\napproval_policy = "never"\nsandbox_mode = "read-only"\n',
    );
    assert.equal(await defaultPermission(profile('codex'), cwd, home), undefined);
    assert.equal(await defaultPermission(profile('hermes'), cwd, home), undefined);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('device activity is recorded, at most once a minute', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'relay-seen-'));
  const store = new Store(path.join(root, 'db'));
  try {
    const auth = new Auth(store, root);
    auth.seen('phone');
    const read = () =>
      store.db.prepare("SELECT last_seen FROM device_activity WHERE device_id='phone'").get();
    assert.ok(Date.parse(read()!.last_seen as string) > Date.now() - 5000);
    store.db.prepare("UPDATE device_activity SET last_seen='marker'").run();
    auth.seen('phone');
    assert.equal(read()!.last_seen, 'marker');
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
