import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFile, writeFile } from 'node:fs/promises';

async function pair(page: Page) {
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
    // The cookies saved below exist only once pairing has finished.
    await expect(page.getByRole('heading', { name: 'Connect to Relay' })).toHaveCount(0);
  }
  await writeFile(directory + '/browser-cookies', JSON.stringify(await page.context().cookies()), {
    mode: 0o600,
  });
}
const openSession = (page: Page) =>
  page.locator('button.session-row').filter({ hasText: 'Release notes' }).first().click();

test('a cut-off prompt opens in the agent terminal, where Ctrl+A shows every line', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/terminal-prompt', async (route) =>
    route.fulfill({
      json: {
        text: 'Run this command?\n\n[- 21 lines] ^a view all\n\n> 1. Yes, proceed',
        truncated: true,
        readAt: new Date().toISOString(),
      },
    }),
  );
  await pair(page);
  await openSession(page);
  const card = page.getByRole('region', { name: 'Waiting on a prompt in the terminal' });
  await expect(card.getByRole('note')).toContainText('Part of this request is hidden');
  const screen = card.getByLabel('Terminal screen (read-only)');
  await card.getByRole('button', { name: 'Expand' }).click();
  await expect(screen).toHaveClass(/expanded/);
  await card.getByRole('button', { name: 'Open full terminal' }).click();

  const terminal = page.locator('section.wb-terminal');
  await expect(terminal).toHaveAttribute('data-view', 'agent');
  await expect(terminal).toHaveAttribute('data-state', 'maximized');
  await expect(terminal.getByText('Agent terminal · ')).toBeVisible();
  await expect(terminal.getByRole('status')).toHaveText('Live · your keys go to claude');
  const rows = terminal.locator('.xterm-rows');
  await expect(rows).toContainText('21 lines');
  // The terminal already has the keyboard: a real Ctrl+A reaches the agent.
  await page.keyboard.press('Control+a');
  await expect(rows).toContainText('hidden line 1');
  await expect(rows).toContainText('hidden line 21');
  await page.keyboard.press('q');
  await expect(rows).toContainText('Yes, proceed');

  // App shortcuts and the stop-turn Esc must not fire while the agent has the keyboard.
  const commands: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/commands')) commands.push(r.url());
  });
  await page.keyboard.press('Control+k');
  await page.keyboard.press('Control+b');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await expect(rows).toContainText('"\\u000b""\\u0002""\\u001b[B""\\u001b"');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(commands).toEqual([]);

  // A letter could answer the open prompt, so it is held back until the user insists.
  await page.keyboard.press('y');
  await expect(terminal.getByRole('alert')).toContainText('Not typed');
  await expect(rows).not.toContainText('"y"');
  await terminal.getByRole('button', { name: 'Type anyway' }).click();
  await page.keyboard.press('y');
  await expect(rows).toContainText('"y"');

  // On-screen keys, including a held Ctrl.
  await terminal.getByRole('button', { name: /View all/ }).click();
  await expect(rows).toContainText('hidden line 21');
  await terminal.getByRole('button', { name: /^Control, applies/ }).click();
  await page.keyboard.press('t');
  await expect(rows).toContainText('"\\u0014"');
  expect(
    (
      await new AxeBuilder({ page }).include('.wb-terminal').exclude('.xterm').analyze()
    ).violations.map((v) => v.id),
  ).toEqual([]);
  await page.screenshot({ path: 'test-results/agent-pane-1440.png' });

  // The keyboard way out, and the Terminal button still opens the shell first.
  await page.keyboard.press('Control+Backquote');
  await expect(terminal).toHaveCount(0);
});

test('a second viewer watches, then takes control', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await pair(page);
  await openSession(page);
  const open = async (p: Page) => {
    await p.getByRole('button', { name: 'Open terminal', exact: true }).click();
    return p.locator('section.wb-terminal');
  };
  const first = await open(page);
  await expect(first.getByRole('status')).toHaveText(/your keys go to/);
  const other = await context.newPage();
  await other.setViewportSize({ width: 390, height: 844 });
  await other.goto(page.url());
  const second = await open(other);
  await expect(second.getByRole('status')).toHaveText(/another device has the keyboard/);
  await expect(second.getByRole('button', { name: 'Enter', exact: true })).toBeDisabled();
  await second.getByRole('button', { name: 'Take control' }).click();
  await expect(second.getByRole('status')).toHaveText(/your keys go to/);
  await expect(first.getByRole('status')).toHaveText(/another device has the keyboard/);
  await expect
    .poll(() => other.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true);
  await expect(second.getByRole('button', { name: 'Hide terminal' })).toBeInViewport({ ratio: 1 });
  await other.screenshot({ path: 'test-results/agent-pane-390.png' });
});
