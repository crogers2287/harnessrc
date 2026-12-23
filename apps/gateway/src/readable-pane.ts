import { spawn } from 'node:child_process';
import type { HerdrClient } from '../../../packages/herdr/src/index.ts';
import { herdrBinary } from './workbench-terminal.ts';

/** Below this, startup menus draw only some of their options. */
export const READABLE_ROWS = 24;

/**
 * A pane takes the size of the Herdr window showing it, which can be two rows high. Claude then
 * draws one option of a startup menu, so Relay cannot tell what it would be answering. This holds
 * the pane at a readable size until the returned function is called; Herdr then restores it.
 * Best effort: a person already controlling the pane, or an older Herdr, leaves it as it is.
 */
export async function holdReadablePane(
  client: HerdrClient,
  paneId: string,
  terminalId: string,
  { binary = herdrBinary(), waitMs = 3000 } = {},
): Promise<() => void> {
  try {
    const { pane } = await client.request('pane.get', { pane_id: paneId });
    const rows = pane?.scroll?.viewport_rows;
    if (pane?.terminal_id !== terminalId || typeof rows !== 'number' || rows >= READABLE_ROWS)
      return () => {};
  } catch {
    return () => {};
  }
  const child = spawn(
    binary,
    ['terminal', 'session', 'control', terminalId, '--cols', '100', '--rows', '40'],
    { shell: false, env: { ...process.env, HERDR_SOCKET_PATH: client.path }, stdio: 'pipe' },
  );
  child.stdin.on('error', () => {});
  child.stderr.resume();
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, waitMs);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    child.stdout.once('data', done);
    child.once('error', done);
    child.once('exit', done);
  });
  // Keep draining frames, or Herdr's stream would back up while the launch runs.
  child.stdout.resume();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (!child.stdin.destroyed)
      child.stdin.end(JSON.stringify({ type: 'terminal.release' }) + '\n');
    setTimeout(() => child.kill(), 1000).unref();
  };
}
