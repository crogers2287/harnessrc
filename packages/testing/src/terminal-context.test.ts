import { test } from 'node:test';
import assert from 'node:assert/strict';
import { terminalContext, terminalContextKey, sameTerminalContext } from '../../protocol/src/terminal-context.ts';

const pegfall = { id: 'pegfall-session', hostId: 'fred', cwd: '/srv/pegfall', generation: 'g1' };
const godex = { id: 'godex-session', hostId: 'randy', cwd: '/srv/godex', generation: 'g2' };

test('switching conversation tabs selects separate shell contexts and preserves the first key', () => {
  const a = terminalContext(pegfall)!;
  const b = terminalContext(godex)!;
  const registry = new Map([[terminalContextKey(a), 'shell-a'], [terminalContextKey(b), 'shell-b']]);
  assert.equal(registry.get(terminalContextKey(b)), 'shell-b');
  assert.equal(registry.get(terminalContextKey(terminalContext(pegfall)!)), 'shell-a');
  assert.equal(sameTerminalContext(a, b), false);
});
test('same path on two hosts or two sessions never shares a shell', () => {
  const a = terminalContext(pegfall)!;
  assert.notEqual(terminalContextKey(a), terminalContextKey(terminalContext({ ...pegfall, hostId: 'gary' })!));
  assert.notEqual(terminalContextKey(a), terminalContextKey(terminalContext({ ...pegfall, id: 'another-agent' })!));
});
test('native replacement and changed CWD invalidate previous terminal binding', () => {
  const a = terminalContext(pegfall)!;
  assert.equal(sameTerminalContext(a, terminalContext({ ...pegfall, generation: 'g9' })!), false);
  assert.equal(sameTerminalContext(a, terminalContext({ ...pegfall, cwd: '/srv/other' })!), false);
});
test('missing, relative or invalid CWD fails closed', () => {
  for (const cwd of ['', 'relative/project', '/bad\0path'])
    assert.equal(terminalContext({ ...pegfall, cwd }), undefined);
});
