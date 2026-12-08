import { test } from 'node:test';
import assert from 'node:assert/strict';
// Reviewer-owned acceptance test for P1. Do not edit; see docs/specs/gallery-android/P1-web-gallery.md.
import { conversationImages } from '../../../apps/web/src/gallery.ts';

const base = { sessionId: 's1', timestamp: '2026-12-08T00:00:00Z' };
const event = (id: string, sequence: number, kind: string, data: Record<string, unknown>) => ({
  ...base,
  id,
  sequence,
  kind,
  data,
});

test('conversation images are ordered by sequence with stable keys and native indices', () => {
  const images = conversationImages([
    event('e3', 30, 'assistant.message', {
      text: '[Report](/work/report.pdf) ![Gamma](/work/gamma.png) ![Delta](/work/delta.webp)',
    }),
    event('e1', 10, 'user.message', {
      text: 'look',
      attachments: [
        { id: 'a1', name: 'shot.png', mime: 'image/png' },
        { id: 'a2', name: 'notes.txt', mime: 'text/plain' },
      ],
    }),
    event('e2', 20, 'tool.invocation', { tool: 'Read', input: { file_path: '/work/seen.jpg' } }),
    event('e4', 40, 'tool.invocation', { tool: 'Bash', input: { command: 'ls /work/x.png' } }),
    event('e5', 50, 'assistant.message', { text: '```\n![Hidden](/work/hidden.png)\n```' }),
  ]);
  assert.deepEqual(
    images.map((i) => i.key),
    ['attachment:a1', 'native:e2:0', 'native:e3:0', 'native:e3:1'],
  );
  assert.deepEqual(
    images.map((i) => i.title),
    ['shot.png', 'seen.jpg', 'Gamma', 'Delta'],
  );
  assert.deepEqual(
    images.map((i) => i.name),
    ['shot.png', 'seen.jpg', 'gamma.png', 'delta.webp'],
  );
  const native = images[2];
  assert.equal(native.kind, 'native');
  if (native.kind === 'native') {
    assert.equal(native.eventId, 'e3');
    assert.equal(native.sessionId, 's1');
    // nativeFiles lists image references before other links, so gamma is native index 0.
    assert.equal(native.index, 0);
  }
  const attachment = images[0];
  assert.equal(attachment.kind, 'attachment');
  if (attachment.kind === 'attachment') assert.equal(attachment.attachmentId, 'a1');
});

test('duplicate events and repeated references produce one gallery entry each', () => {
  const e = event('e1', 1, 'assistant.message', { text: '![A](/work/a.png) ![A again](/work/a.png)' });
  const images = conversationImages([e, e]);
  assert.deepEqual(
    images.map((i) => i.key),
    ['native:e1:0'],
  );
  assert.deepEqual(conversationImages([]), []);
});
