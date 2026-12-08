import { test, expect, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';

// Reviewer-owned acceptance tests for W2 (Workbench panels). Do not edit; see
// docs/specs/gallery-android/W2-workbench-panels.md.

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
    await page.getByLabel('Device name').fill('Panels');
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

/** Adds a second session ("Beta API", a clone of the first) so tabs can be reordered. */
async function routeSecondSession(page: Page) {
  const extend = (body: unknown): unknown => {
    const add = (list: Record<string, unknown>[]) => {
      const atlas = list.find((s) => JSON.stringify(s).includes('Atlas API')) ?? list[0];
      if (!atlas || list.some((s) => s.id === 'panels-beta')) return list;
      return [
        ...list,
        { ...atlas, id: 'panels-beta', relayName: 'Beta API', sessionName: 'Beta API' },
      ];
    };
    if (Array.isArray(body)) return add(body as Record<string, unknown>[]);
    if (
      body &&
      typeof body === 'object' &&
      Array.isArray((body as { sessions?: unknown }).sessions)
    )
      return { ...body, sessions: add((body as { sessions: Record<string, unknown>[] }).sessions) };
    return body;
  };
  await page.route(/\/api\/sessions(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    return route.fulfill({ response, json: extend(await response.json()) });
  });
}

async function openAtlas(page: Page) {
  // Phones may reopen straight into the last conversation with the explorer drawer closed.
  const row = page.locator('button.session-row').filter({ hasText: 'Atlas API' }).first();
  const composer = page.locator('.wb-composerbar');
  await expect.poll(async () => (await row.isVisible()) || (await composer.isVisible())).toBe(true);
  if (await row.isVisible()) await row.click();
  await expect(composer).toBeVisible();
  await expect(page.locator('.wb-chathead')).toContainText('Atlas API');
}

async function openTerminal(page: Page) {
  await page.keyboard.press('Control+Backquote');
  await expect(page.locator('section.wb-terminal')).toBeVisible();
}

const box = async (page: Page, selector: string) =>
  (await page.locator(selector).first().boundingBox())!;

async function composerClearOfTerminal(page: Page) {
  const composer = await box(page, '.wb-composerbar');
  const terminal = await box(page, 'section.wb-terminal');
  const placement = await page.locator('section.wb-terminal').getAttribute('data-placement');
  if (placement === 'right')
    expect(composer.x + composer.width).toBeLessThanOrEqual(terminal.x + 1);
  else expect(composer.y + composer.height).toBeLessThanOrEqual(terminal.y + 1);
}

const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('panels-test-started')) {
      localStorage.removeItem('relay.workbench.layout');
      sessionStorage.setItem('panels-test-started', '1');
    }
  });
});

test('desktop terminal minimizes, maximizes, resizes and moves right without covering the chat', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await pair(page);
  await openAtlas(page);
  await openTerminal(page);
  const terminal = page.locator('section.wb-terminal');
  await expect(terminal).toHaveAttribute('data-placement', 'bottom');
  await expect(terminal).toHaveAttribute('data-state', 'normal');
  await composerClearOfTerminal(page);
  const transcriptBefore = (await box(page, '.wb-transcript')).height;

  // Minimize: only the header remains and the chat gets the space back.
  await terminal.getByRole('button', { name: 'Minimize terminal', exact: true }).click();
  await expect(terminal).toHaveAttribute('data-state', 'minimized');
  expect((await box(page, 'section.wb-terminal')).height).toBeLessThanOrEqual(44);
  await composerClearOfTerminal(page);
  expect((await box(page, '.wb-transcript')).height).toBeGreaterThan(transcriptBefore + 150);
  await terminal.getByRole('button', { name: 'Restore terminal', exact: true }).click();
  await expect(terminal).toHaveAttribute('data-state', 'normal');

  // Maximize keeps the header and the chat stays mounted underneath.
  await terminal.getByRole('button', { name: 'Maximize terminal', exact: true }).click();
  await expect(terminal).toHaveAttribute('data-state', 'maximized');
  const workspace = await box(page, '.wb-workspace');
  expect((await box(page, 'section.wb-terminal')).height).toBeGreaterThan(workspace.height * 0.85);
  await expect(page.locator('.wb-termhead')).toBeVisible();
  await expect(page.locator('.wb-composerbar')).toBeAttached();
  await terminal.getByRole('button', { name: 'Restore terminal size', exact: true }).click();
  await expect(terminal).toHaveAttribute('data-state', 'normal');

  // Keyboard and pointer resize.
  const separator = page.getByRole('separator', { name: 'Resize terminal' });
  await expect(separator).toHaveAttribute('aria-orientation', 'horizontal');
  const h0 = Number(await separator.getAttribute('aria-valuenow'));
  await separator.focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp');
  await expect(separator).toHaveAttribute('aria-valuenow', String(h0 + 60));
  const s = (await separator.boundingBox())!;
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2 - 100, { steps: 8 });
  await page.mouse.up();
  const h1 = Number(await separator.getAttribute('aria-valuenow'));
  expect(Math.abs(h1 - (h0 + 160))).toBeLessThanOrEqual(6);
  await composerClearOfTerminal(page);

  // Move right: a real column, nothing covered, vertical separator.
  await terminal.getByRole('button', { name: 'Move terminal to the right', exact: true }).click();
  await expect(terminal).toHaveAttribute('data-placement', 'right');
  await expect(separator).toHaveAttribute('aria-orientation', 'vertical');
  const main = await box(page, '.wb-main');
  const right = await box(page, 'section.wb-terminal');
  expect(main.x + main.width).toBeLessThanOrEqual(right.x + 1);
  expect(right.height).toBeGreaterThan(workspace.height * 0.85);
  await composerClearOfTerminal(page);
  const w0 = Number(await separator.getAttribute('aria-valuenow'));
  await separator.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(separator).toHaveAttribute('aria-valuenow', String(w0 + 20));
  expect(await noOverflow(page)).toBe(true);
  await page.screenshot({ path: 'test-results/panels-right-1440.png' });

  // Layout persists across reload (open state does not).
  await page.reload();
  await page.locator('.wb').waitFor();
  await openAtlas(page);
  await openTerminal(page);
  await expect(terminal).toHaveAttribute('data-placement', 'right');
  await expect(page.getByRole('separator', { name: 'Resize terminal' })).toHaveAttribute(
    'aria-valuenow',
    String(w0 + 20),
  );
  await terminal.getByRole('button', { name: 'Move terminal to the bottom', exact: true }).click();
  await expect(terminal).toHaveAttribute('data-placement', 'bottom');
  await composerClearOfTerminal(page);
});

test('dragging the terminal header onto a drop zone rearranges it; Escape cancels', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await pair(page);
  await openAtlas(page);
  await openTerminal(page);
  const terminal = page.locator('section.wb-terminal');
  const drag = async (to: { x: number; y: number }, finish: 'up' | 'escape') => {
    const title = (await page.locator('.wb-termhead strong').boundingBox())!;
    await page.mouse.move(title.x + 10, title.y + title.height / 2);
    await page.mouse.down();
    await page.mouse.move(title.x + 40, title.y + title.height / 2 - 20, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 10 });
    if (finish === 'escape') {
      await page.keyboard.press('Escape');
      await page.mouse.up();
    } else {
      await page.mouse.up();
    }
  };
  const ws = await box(page, '.wb-workspace');
  const rightZone = { x: ws.x + ws.width - 60, y: ws.y + ws.height / 2 };

  // Cancel with Escape: nothing changes and the zones disappear.
  const title = (await page.locator('.wb-termhead strong').boundingBox())!;
  await page.mouse.move(title.x + 10, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(title.x + 40, title.y - 20, { steps: 4 });
  await page.mouse.move(rightZone.x, rightZone.y, { steps: 10 });
  await expect(page.locator('.wb-dropzone[data-zone="right"]')).toBeVisible();
  await expect(page.locator('.wb-dropzone[data-zone="right"]')).toHaveAttribute(
    'data-active',
    'true',
  );
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.wb-dropzone')).toHaveCount(0);
  await expect(terminal).toHaveAttribute('data-placement', 'bottom');

  await drag(rightZone, 'up');
  await expect(terminal).toHaveAttribute('data-placement', 'right');
  await expect(page.locator('.wb-dropzone')).toHaveCount(0);
  await composerClearOfTerminal(page);

  await drag({ x: ws.x + ws.width / 2 - 200, y: ws.y + ws.height - 40 }, 'up');
  await expect(terminal).toHaveAttribute('data-placement', 'bottom');
  await composerClearOfTerminal(page);
});

test('explorer resizes and the workbench dock collapses, both persisted', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await pair(page);
  await openAtlas(page);
  const separator = page.getByRole('separator', { name: 'Resize explorer' });
  await expect(separator).toHaveAttribute('aria-valuemin', '180');
  await expect(separator).toHaveAttribute('aria-valuemax', '480');
  const w0 = Number(await separator.getAttribute('aria-valuenow'));
  const side0 = (await box(page, '.wb-sidebar')).width;
  await separator.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(separator).toHaveAttribute('aria-valuenow', String(w0 + 32));
  expect(Math.abs((await box(page, '.wb-sidebar')).width - (side0 + 32))).toBeLessThanOrEqual(2);

  await page.getByRole('button', { name: 'Workbench', exact: true }).first().click();
  const dock = page.locator('aside.wb-dock');
  await expect(dock).toBeVisible();
  const mainBefore = (await box(page, '.wb-main')).width;
  await dock.getByRole('button', { name: 'Collapse workbench', exact: true }).click();
  await expect(dock).toHaveAttribute('data-collapsed', 'true');
  expect((await box(page, 'aside.wb-dock')).width).toBeLessThanOrEqual(48);
  expect((await box(page, '.wb-main')).width).toBeGreaterThan(mainBefore + 200);

  await page.reload();
  await page.locator('.wb').waitFor();
  await openAtlas(page);
  await expect(page.getByRole('separator', { name: 'Resize explorer' })).toHaveAttribute(
    'aria-valuenow',
    String(w0 + 32),
  );
  const dockAfter = page.locator('aside.wb-dock');
  if (!(await dockAfter.isVisible()))
    await page.getByRole('button', { name: 'Workbench', exact: true }).first().click();
  await expect(dockAfter).toHaveAttribute('data-collapsed', 'true');
  await dockAfter.getByRole('button', { name: 'Expand workbench', exact: true }).click();
  await expect(dockAfter).not.toHaveAttribute('data-collapsed', 'true');
  expect(await noOverflow(page)).toBe(true);
});

test('open-session tabs reorder by drag and by Alt+Shift+Arrow, and the order persists', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await routeSecondSession(page);
  await pair(page);
  await openAtlas(page);
  await page.locator('button.session-row').filter({ hasText: 'Beta API' }).first().click();
  const labels = () => page.locator('.wb-tabs .wb-tab .wb-tab-label').allInnerTexts();
  await expect(page.locator('.wb-tabs .wb-tab')).toHaveCount(2);
  const initial = await labels();
  expect(initial[0]).toContain('Atlas API');
  expect(initial[1]).toContain('Beta API');

  // Pointer drag: Atlas onto the far side of Beta.
  const first = (await page.locator('.wb-tabs .wb-tab').nth(0).boundingBox())!;
  const second = (await page.locator('.wb-tabs .wb-tab').nth(1).boundingBox())!;
  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
  await page.mouse.down();
  await page.mouse.move(second.x + second.width - 4, second.y + second.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect.poll(labels).toEqual([initial[1], initial[0]]);

  // A short press is still a click that selects, not a drag.
  await page.locator('.wb-tabs .wb-tab .wb-tab-label').filter({ hasText: 'Atlas API' }).click();
  await expect(page.locator('.wb-tabs .wb-tab[data-selected="true"]')).toContainText('Atlas API');
  await expect.poll(labels).toEqual([initial[1], initial[0]]);

  // Keyboard move back to the front; focus stays on the moved tab.
  const atlas = page.locator('.wb-tabs .wb-tab .wb-tab-label').filter({ hasText: 'Atlas API' });
  await atlas.focus();
  await page.keyboard.press('Alt+Shift+ArrowLeft');
  await expect.poll(labels).toEqual(initial);
  await expect(atlas).toBeFocused();
  await page.keyboard.press('Alt+Shift+ArrowRight');
  await expect.poll(labels).toEqual([initial[1], initial[0]]);

  await page.reload();
  await page.locator('.wb').waitFor();
  await expect(page.locator('.wb-tabs .wb-tab')).toHaveCount(2);
  await expect.poll(labels).toEqual([initial[1], initial[0]]);
});

test('phone terminal minimizes and maximizes, resizes by touch, never covers the composer', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await pair(page);
  await openAtlas(page);
  await page
    .getByRole('button', { name: /terminal/i })
    .first()
    .click();
  const terminal = page.locator('section.wb-terminal');
  await expect(terminal).toBeVisible();
  await expect(terminal.getByRole('button', { name: 'Move terminal to the right' })).toHaveCount(0);
  await composerClearOfTerminal(page);

  const separator = page.getByRole('separator', { name: 'Resize terminal' });
  const h0 = Number(await separator.getAttribute('aria-valuenow'));
  const s = (await separator.boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  const x = s.x + s.width / 2;
  const y = s.y + s.height / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 8; i++)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: y - i * 10 }],
    });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect
    .poll(async () => Number(await separator.getAttribute('aria-valuenow')))
    .toBeGreaterThan(h0 + 60);
  await composerClearOfTerminal(page);

  const minimize = terminal.getByRole('button', { name: 'Minimize terminal', exact: true });
  const hit = await minimize.evaluate((el) =>
    Math.max(
      el.getBoundingClientRect().height,
      parseFloat(getComputedStyle(el, '::after').height) || 0,
    ),
  );
  expect(hit).toBeGreaterThanOrEqual(44);
  await minimize.click();
  await expect(terminal).toHaveAttribute('data-state', 'minimized');
  await composerClearOfTerminal(page);
  await page.screenshot({ path: 'test-results/panels-minimized-390.png' });
  await terminal.getByRole('button', { name: 'Restore terminal', exact: true }).click();
  await terminal.getByRole('button', { name: 'Maximize terminal', exact: true }).click();
  await expect(terminal).toHaveAttribute('data-state', 'maximized');
  await expect(page.locator('.wb-termhead')).toBeInViewport();
  expect(await noOverflow(page)).toBe(true);
});
