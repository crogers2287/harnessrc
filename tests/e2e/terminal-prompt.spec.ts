import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

async function pair(page: any) {
  const directory = (await readFile('.data/e2e-directory', 'utf8')).trim();
  try {
    await page
      .context()
      .addCookies(JSON.parse(await readFile(directory + '/browser-cookies', 'utf8')));
  } catch {
    /* First device in isolated fixture. */
  }
  await page.goto('/');
  await page
    .getByRole('heading', { name: 'Connect to Relay' })
    .or(page.getByRole('button', { name: 'Open sessions', exact: true }))
    .or(page.getByRole('heading', { name: 'Projects', exact: true }))
    .first()
    .waitFor();
  if (await page.getByRole('heading', { name: 'Connect to Relay' }).isVisible()) {
    await page.getByLabel('Device name').fill('Browser test');
    await page
      .getByLabel('Pairing key', { exact: true })
      .fill((await readFile(directory + '/pairing-key', 'utf8')).trim());
    await page.getByRole('button', { name: 'Connect device' }).click();
  }
  await writeFile(directory + '/browser-cookies', JSON.stringify(await page.context().cookies()), {
    mode: 0o600,
  });
}

// The fixture's "Release notes" pane is a Claude Code session blocked on a question asked only in
// the terminal: Herdr says blocked, Relay holds no interaction, and the fake pane reader returns
// the screen.
test('terminal-only prompt shows the screen and an Esc button at 1440 and 390 px', async ({
  page,
}) => {
  let reads = 0;
  const commands: any[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/terminal-prompt')) reads++;
    if (request.method() === 'POST' && request.url().endsWith('/commands'))
      commands.push(JSON.parse(request.postData() || '{}'));
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await pair(page);
  await page.locator('button.session-row').filter({ hasText: 'Release notes' }).first().click();
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    const card = page.getByRole('region', { name: 'Waiting on a prompt in the terminal' });
    await expect(card).toBeVisible();
    const screen = card.getByLabel('Terminal screen (read-only)');
    await expect(screen).toContainText('Publish the release notes to the docs site now?');
    await expect(screen).toContainText('❯ 1. Yes, publish now');
    await expect(card).toContainText('Press Esc, then send your answer as a normal message.');
    // Nothing in Relay to answer, so the question tray does not appear.
    await expect(page.locator('.answer-tray')).toHaveCount(0);
    // The card sits above the composer and the page does not scroll sideways.
    const cardBox = (await card.boundingBox())!;
    const composerBox = (await page.locator('form.wb-composer').boundingBox())!;
    expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(composerBox.y + 1);
    expect(cardBox.x).toBeGreaterThanOrEqual(0);
    expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(viewport.width);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
    // The screen refreshes while the session stays blocked.
    const before = reads;
    await expect.poll(() => reads, { timeout: 8000 }).toBeGreaterThan(before);
    await mkdir('docs/evidence/terminal-prompt', { recursive: true });
    await page.screenshot({ path: `docs/evidence/terminal-prompt/card-${viewport.width}.png` });
    expect(
      (await new AxeBuilder({ page }).include('.terminal-prompt').analyze()).violations.map(
        (v) => v.id,
      ),
    ).toEqual([]);
    // Esc goes through the existing command path and keeps the draft.
    const composer = page.getByRole('textbox', { name: 'Instruction' });
    await composer.fill(`Not yet, keep it local (${viewport.width})`);
    const sent = commands.length;
    await card.getByRole('button', { name: 'Esc (cancel prompt)' }).click();
    await expect.poll(() => commands.length).toBe(sent + 1);
    expect(commands.at(-1).line).toBe('/esc');
    await expect(card.getByRole('status')).toHaveText('Esc sent. Now send your answer below.');
    await expect(card.getByRole('button', { name: 'Esc (cancel prompt)' })).toBeEnabled();
    await expect(composer).toHaveText(`Not yet, keep it local (${viewport.width})`);
  }
});
