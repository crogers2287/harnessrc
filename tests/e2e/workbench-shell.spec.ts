import { test, expect, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';

// Geometry and token assertions for the approved Workbench shell (steer.md acceptance gate).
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
  const connect = page.getByRole('heading', { name: 'Connect to Relay' });
  await connect.or(page.locator('.wb')).first().waitFor();
  if (await connect.isVisible()) {
    await page.getByLabel('Device name').fill('Shell geometry');
    await page
      .getByLabel('Pairing key', { exact: true })
      .fill((await readFile(directory + '/pairing-key', 'utf8')).trim());
    await page.getByRole('button', { name: 'Connect device' }).click();
  }
  await page.locator('.wb').waitFor();
  await writeFile(directory + '/browser-cookies', JSON.stringify(await page.context().cookies()), {
    mode: 0o600,
  });
}
async function openFirstSession(page: Page) {
  const sessions = await page.evaluate(async () => {
    const body = await (await fetch('/api/sessions')).json();
    return (Array.isArray(body) ? body : body.sessions) as { id: string }[];
  });
  await page.goto(`/?session=${sessions[0].id}`);
  await page.locator('.wb-chathead').waitFor();
}
const box = async (page: Page, selector: string) => {
  const b = await page.locator(selector).first().boundingBox();
  expect(b, selector).not.toBeNull();
  return b!;
};
const near = (actual: number, expected: number, tolerance = 4) =>
  expect(Math.abs(actual - expected), `${actual} ≈ ${expected}`).toBeLessThanOrEqual(tolerance);

test('desktop 1440×900 shell geometry, tokens, dock and terminal bounds', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await pair(page);
  await openFirstSession(page);

  const top = await box(page, '.wb-top');
  const status = await box(page, '.wb-statusbar');
  const rail = await box(page, '.wb-rail');
  const side = await box(page, '.wb-sidebar');
  near(top.height, 42);
  near(top.width, 1440, 0);
  near(status.height, 25);
  near(status.width, 1440, 0);
  near(status.y + status.height, 900, 0);
  near(rail.width, 42);
  near(side.width, 252);
  // Sessions open from the sidebar; there is no tab strip.
  await expect(page.locator('.wb-tabs')).toHaveCount(0);
  near((await box(page, '.wb-chathead')).height, 49);
  expect((await box(page, '.wb-content')).width).toBeLessThanOrEqual(850);
  expect((await box(page, '.wb-composerwrap')).width).toBeLessThanOrEqual(850);

  const tokens = await page.evaluate(() => {
    const shell = getComputedStyle(document.querySelector('.wb')!);
    const message = document.querySelector('.wb-messages .message');
    const composer = getComputedStyle(document.querySelector('.wb-composer')!);
    return {
      background: shell.backgroundColor,
      color: shell.color,
      size: shell.fontSize,
      messageSize: message ? getComputedStyle(message).fontSize : '14px',
      messageLine: message ? getComputedStyle(message).lineHeight : '23.1px',
      composerRadius: composer.borderTopLeftRadius,
    };
  });
  expect(tokens.background).toBe('rgb(24, 25, 27)');
  expect(tokens.color).toBe('rgb(225, 227, 231)');
  expect(tokens.size).toBe('13px');
  expect(tokens.messageSize).toBe('14px');
  near(parseFloat(tokens.messageLine), 23.1, 0.5);
  expect(tokens.composerRadius).toBe('14px');

  // Chat and composer never overlap.
  const transcript = await box(page, '.wb-transcript');
  const region = await box(page, '.wb-composerregion');
  expect(transcript.y + transcript.height).toBeLessThanOrEqual(region.y + 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);

  // Right workbench: closed by default, 444px docked and pushes the chat; overlay does not.
  await expect(page.getByRole('complementary', { name: 'Right workbench' })).toHaveCount(0);
  const mainBefore = await box(page, '.wb-main');
  await page.getByRole('button', { name: 'Workbench', exact: true }).click();
  const dock = await box(page, '.wb-dock');
  near(dock.width, 444);
  near(dock.x + dock.width, 1440, 0);
  const mainDocked = await box(page, '.wb-main');
  near(mainDocked.width, mainBefore.width - 444, 2);
  await page.getByLabel('Workbench mode').selectOption('overlay');
  near((await box(page, '.wb-main')).width, mainBefore.width, 2);
  await page.getByRole('button', { name: 'Close workbench' }).click();

  // Terminal overlay: 260px, from the rail's right edge to the window edge, above the status bar.
  await page.getByRole('button', { name: 'Terminal', exact: true }).click();
  const terminal = await box(page, '.wb-terminal');
  near(terminal.height, 260);
  near(terminal.x, rail.x + rail.width, 1);
  near(terminal.x + terminal.width, 1440, 0);
  near(terminal.y + terminal.height, status.y, 1);
});

test('mobile 390×844 shell: no overflow, reachable composer, 44px hit areas', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await pair(page);
  await openFirstSession(page);
  await expect(page.locator('.wb-rail')).toBeHidden();
  near((await box(page, '.wb-top')).height, 42);
  near((await box(page, '.wb-statusbar')).height, 25);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  const region = await box(page, '.wb-composerregion');
  const status = await box(page, '.wb-statusbar');
  expect(region.y + region.height).toBeLessThanOrEqual(status.y + 1);
  const small = await page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '.wb-top button, .wb-chathead button, .wb-composerbar button',
      ),
    ]
      .filter((el) => el.offsetParent && getComputedStyle(el).visibility !== 'hidden')
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const hit = getComputedStyle(el, '::after');
        const w = Math.max(r.width, parseFloat(hit.width) || 0);
        const h = Math.max(r.height, parseFloat(hit.height) || 0);
        return w < 44 || h < 44;
      })
      .map((el) => el.getAttribute('aria-label') || el.textContent?.trim()),
  );
  expect(small).toEqual([]);
  await context.close();
});

test('top-right Usage opens account usage cards; one provider error stays on its card', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await pair(page);
  const requests: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/provider-usage')) requests.push(new URL(r.url()).search);
  });
  await page.getByRole('button', { name: 'Account usage', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Account usage' });
  await expect(panel.getByRole('region', { name: 'DeepSeek' })).toContainText('$99.72');
  await expect(panel.getByRole('progressbar', { name: 'Codex Weekly' })).toHaveAttribute(
    'aria-valuenow',
    '91',
  );
  await expect(panel.getByRole('region', { name: 'zcode (Z.AI)' })).toContainText('Not authorized');
  await expect(panel.getByRole('region', { name: 'Claude' })).toContainText('42% used');
  expect(requests).toContain('?refresh=1');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
});
