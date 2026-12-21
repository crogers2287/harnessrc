import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { CodexDaemon, CodexTimeout } from '../../adapters/src/codex-daemon.ts';

test('codex daemon: a slow resume of a large conversation is allowed; other calls still time out', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-daemon-'));
  const socket = join(dir, 'daemon.sock');
  const http = createServer();
  const wss = new WebSocketServer({ server: http });
  wss.on('connection', (ws) =>
    ws.on('message', (raw) => {
      const { id, method } = JSON.parse(raw.toString());
      if (!id) return;
      setTimeout(
        () => ws.send(JSON.stringify({ id, result: { method } })),
        method === 'initialize' ? 0 : 5500,
      );
    }),
  );
  await new Promise<void>((resolve) => http.listen(socket, resolve));
  chmodSync(socket, 0o600);
  const native = new CodexDaemon(socket);
  try {
    const [resumed, read] = await Promise.allSettled([
      native.request('thread/resume', { threadId: 'x' }),
      native.request('thread/read', { threadId: 'x' }),
    ]);
    assert.equal(resumed.status, 'fulfilled');
    assert.ok(read.status === 'rejected' && read.reason instanceof CodexTimeout);
  } finally {
    native.close();
    for (const client of wss.clients) client.terminate();
    wss.close();
    await new Promise((resolve) => http.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
