import { setTimeout as sleep } from 'node:timers/promises';

/**
 * Answers a two-option startup menu one key at a time. Claude can drop keys while it is still
 * starting, so each key is sent only for what the screen shows now, and again if nothing changed.
 * `look` verifies the owner and returns the option under the cursor, or undefined without a menu.
 * Resolves true once Enter was sent and the menu is gone.
 */
export async function answerStartupMenu(
  look: () => Promise<'other' | 'wanted' | undefined>,
  send: (key: 'down' | 'enter') => Promise<unknown>,
  { tries = 6, polls = 10, pollMs = 100 } = {},
) {
  let entered = false;
  let cursor = await look();
  for (let n = 0; cursor && n < tries; n++) {
    await send(cursor === 'other' ? 'down' : 'enter');
    if (cursor === 'wanted') entered = true;
    const before = cursor;
    // Never act on a screen that has not redrawn: a second Down would move the cursor back.
    for (let p = 0; p < polls && cursor === before; p++) {
      await sleep(pollMs);
      cursor = await look();
    }
  }
  return entered && !cursor;
}
