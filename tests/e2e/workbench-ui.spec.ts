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
    await expect(page.getByRole('heading', { name: 'Connect to Relay' })).toHaveCount(0);
  }
  await writeFile(directory + '/browser-cookies', JSON.stringify(await page.context().cookies()), {
    mode: 0o600,
  });
}
/** Keeps live session lists from replacing the mocked one. */
const muteSessionPushes = (page: Page) =>
  page.routeWebSocket('**/ws', (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => {
      if (JSON.parse(String(message)).type !== 'invalidate') ws.send(message);
    });
  });
const atlas = (page: Page) =>
  page.locator('button.session-row').filter({ hasText: 'Atlas API' }).first();
const shot = (page: Page, name: string) =>
  page.screenshot({ path: `test-results/workbench-ui/${name}.png` });
const wide = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };
async function reopenDock(page: Page) {
  const tabs = page.locator('.wb-docktabs');
  // On a phone the closed panel is slid off screen, which still counts as "visible".
  const open = await tabs.evaluate((el) => {
    const { left, right } = el.getBoundingClientRect();
    return right > 0 && left < window.innerWidth;
  });
  if (!open) await page.getByRole('button', { name: 'Workbench', exact: true }).click();
  await expect(tabs).toBeInViewport();
  await page.waitForTimeout(400);
}
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
}
async function accessible(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes[0].html}`)).toEqual([]);
}

test('Files: breadcrumbs, sorting, direction and filter', async ({ page }) => {
  await page.setViewportSize(wide);
  await page.route(/\/api\/sessions\/[^/]+\/workbench-files\?/, (r) => {
    const relative = new URL(r.request().url()).searchParams.get('relative') ?? '';
    return r.fulfill({
      json: {
        cwd: '/projects/atlas-api',
        relative,
        entries: relative
          ? []
          : [
              { name: 'zeta.md', kind: 'file', size: 10, mtime: '2026-01-03T00:00:00Z' },
              { name: 'alpha.txt', kind: 'file', size: 5000, mtime: '2026-01-01T00:00:00Z' },
              { name: 'src', kind: 'directory', mtime: '2026-01-02T00:00:00Z' },
            ],
      },
    });
  });
  await pair(page);
  await atlas(page).click();
  await page.getByRole('button', { name: 'Workbench', exact: true }).click();
  await page.locator('.wb-docktabs').getByRole('button', { name: 'Files', exact: true }).click();
  const names = page.locator('.workbench-file-name');
  await expect(names).toHaveText(['src', 'alpha.txt', 'zeta.md']);
  await page.getByLabel('Sort files by').selectOption('modified');
  await page.getByRole('button', { name: 'Ascending' }).click();
  await expect(names).toHaveText(['src', 'zeta.md', 'alpha.txt']);
  await shot(page, 'files-wide');
  // One line per file, not an icon row above a name row.
  expect((await page.locator('.workbench-file-row').nth(1).boundingBox())!.height).toBeLessThan(50);
  await page.getByLabel('Filter files').fill('alp');
  await expect(names).toHaveText(['alpha.txt']);
  await page.getByLabel('Filter files').fill('');
  await names.first().click();
  await expect(page.getByText('This folder is empty.')).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Folder path' })
    .getByRole('button', { name: 'atlas-api' })
    .click();
  await expect(names).toHaveCount(3);
  await accessible(page);
  await page.setViewportSize(phone);
  await reopenDock(page);
  await fits(page);
  await shot(page, 'files-phone');
});

test('New session says what is missing, shows the default policy and pages folders', async ({
  page,
}) => {
  await page.setViewportSize(wide);
  await page.route('**/api/launch/default-permission?*', (r) =>
    r.fulfill({
      json: {
        permission: {
          name: 'Bypass permissions',
          description: 'Runs without asking.',
          source: 'host',
        },
      },
    }),
  );
  await page.route('**/api/launch/folders?*', (r) => {
    const q = new URL(r.request().url()).searchParams;
    const offset = Number(q.get('offset') ?? 0);
    const all = Array.from({ length: 620 }, (_, i) => `folder-${String(i).padStart(3, '0')}`);
    const found = all.filter((n) => n.includes(q.get('search') ?? ''));
    return r.fulfill({
      json: {
        path: '/projects',
        directories: found
          .slice(offset, offset + 500)
          .map((name) => ({ name, path: `/projects/${name}` })),
        truncated: found.length > offset + 500,
        total: found.length,
        offset,
      },
    });
  });
  await pair(page);
  await page.getByRole('button', { name: 'New session' }).first().click();
  const start = page.locator('.launch-action button[type=submit]');
  await expect(start).toBeDisabled();
  await expect(page.locator('#launch-missing')).toContainText('To start this session:');
  await expect(start).toHaveAttribute('aria-describedby', 'launch-missing');
  await shot(page, 'new-session-wide');
  if (!(await page.getByLabel('Search this folder').isVisible()))
    await page
      .getByRole('button', { name: /folder/i })
      .first()
      .click();
  await expect(page.getByText('1–500 of 620')).toBeVisible();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText('501–620 of 620')).toBeVisible();
  await page.getByLabel('Search this folder').fill('folder-61');
  await expect(page.locator('.folder-entries button')).toHaveCount(10);
  await page.getByRole('button', { name: 'Use this folder' }).click();
  await expect(page.getByLabel('Session permissions')).toContainText(
    'Use host default (Bypass permissions)',
  );
  await expect(page.getByText(/Set in the agent’s settings on demo/)).toBeVisible();
  await accessible(page);
  await page.setViewportSize(phone);
  await fits(page);
  await shot(page, 'new-session-phone');
});

test('Settings has section navigation, a marked colour and an aligned haptics label', async ({
  page,
}) => {
  await page.setViewportSize(wide);
  await pair(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await expect(page.locator('.accent-option[aria-pressed=true] svg')).toHaveCount(1);
  const box = (await page.getByRole('checkbox', { name: /Haptic feedback/ }).boundingBox())!;
  const label = (await page.getByText('Haptic feedback', { exact: true }).boundingBox())!;
  expect(Math.abs(box.y + box.height / 2 - (label.y + label.height / 2))).toBeLessThan(12);
  await shot(page, 'settings-wide');
  await page
    .getByRole('navigation', { name: 'Settings sections' })
    .getByRole('button', { name: 'Devices' })
    .click();
  await expect(page.locator('#settings-devices')).toBeFocused();
  await expect(page.getByText(/This device/).first()).toBeVisible();
  await shot(page, 'settings-devices-wide');
  await accessible(page);
  await page.setViewportSize(phone);
  await fits(page);
  await shot(page, 'settings-phone');
});

test('cleanup sorts and links to Archived sessions, where duplicates are told apart', async ({
  page,
}) => {
  await page.setViewportSize(wide);
  const old = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  await muteSessionPushes(page);
  await page.route('**/api/sessions', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const base = {
      ...body.sessions[0],
      name: undefined,
      pinned: false,
      connected: false,
      status: 'ended',
      pendingCount: 0,
      pendingKinds: [],
    };
    const make = (id: string, project: string, days: number, more = {}) => ({
      ...base,
      id,
      nativeSessionId: id,
      paneId: undefined,
      project,
      cwd: `/projects/${id}`,
      lastActivity: old(days),
      ...more,
    });
    body.sessions.push(
      make('clean-b', 'Beta', 90),
      make('clean-a', 'Alpha', 40),
      make('arch-1', 'Twin', 50, { archived: true }),
      make('arch-2', 'Twin', 60, { archived: true }),
      make('arch-3', 'Helper', 60, { archived: true, parentSessionId: 'arch-2' }),
    );
    await route.fulfill({ response, json: body });
  });
  await pair(page);
  await page
    .getByRole('button', { name: /cleanup|clean up/i })
    .first()
    .click();
  const dialog = page.getByRole('dialog', { name: 'Workspace cleanup' });
  const rows = dialog.locator('.wb-cleanuprow .wb-name');
  await expect(rows).toHaveText(['Beta', 'Alpha']);
  await dialog.getByLabel('Sort').selectOption('name');
  await expect(rows).toHaveText(['Alpha', 'Beta']);
  await dialog.getByLabel('Search sessions to clean up').fill('bet');
  await expect(rows).toHaveText(['Beta']);
  await shot(page, 'cleanup-wide');
  await dialog.getByRole('button', { name: 'Archived sessions' }).click();
  await expect(dialog).toHaveCount(0);
  // Ended sessions are listed here too; same-named ones carry a date, folder and ID.
  await expect(page.locator('button.session-row')).toHaveCount(4);
  const twins = page.locator('button.session-row').filter({ hasText: 'Twin' });
  await expect(twins.first()).toContainText(/Last active .*arch-1 · ID arch-1/);
  await expect(twins.nth(1)).toContainText(/Last active .*arch-2 · ID arch-2/);
  await shot(page, 'archived-wide');
  await accessible(page);
});

test('Needs attention names the session, and a long request can be read in full first', async ({
  page,
}) => {
  await page.setViewportSize(wide);
  const command = Array.from({ length: 60 }, (_, i) => `echo step-${i + 1}`).join('\n');
  let answered = 0;
  await page.route('**/api/interactions/*/respond', (r) => {
    answered++;
    return r.fulfill({ json: {} });
  });
  await muteSessionPushes(page);
  await page.route('**/api/sessions', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    Object.assign(body.sessions[0], {
      sessionName: 'Disk investigation',
      pendingCount: 1,
      pendingKinds: ['command-approval'],
    });
    await route.fulfill({ response, json: body });
  });
  await page.route(/\/api\/sessions\/[^/?]+$/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.interactions = [
      {
        id: 'long-approval',
        sessionId: body.session.id,
        type: 'command-approval',
        prompt: command,
        choices: [
          { id: 'accept', label: 'Allow once' },
          { id: 'decline', label: 'Decline' },
        ],
        status: 'pending',
        route: 'codex-native',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        metadata: { command, cwd: '/projects/atlas-api' },
      },
    ];
    await route.fulfill({ response, json: body });
  });
  await pair(page);
  await page
    .getByRole('button', { name: /^Needs attention/ })
    .first()
    .click();
  const card = page.locator('.attention-session');
  await expect(card).toContainText('Disk investigation');
  await expect(card).toContainText('Command approval');
  await shot(page, 'attention-wide');
  await card.click();
  const expand = page.getByRole('button', { name: 'Show the full request (60 lines)' }).first();
  await expect(expand).toBeVisible();
  await expect(page.locator('.approval-cwd').first()).toBeVisible();
  await shot(page, 'approval-wide');
  const preview = page.locator('.approval-preview').first();
  const before = (await preview.boundingBox())!.height;
  await expand.click();
  await expect(page.getByRole('button', { name: 'Show less' }).first()).toBeVisible();
  expect((await preview.boundingBox())!.height).toBeGreaterThan(before);
  expect(answered).toBe(0);
  await shot(page, 'approval-expanded-wide');
  await accessible(page);
  await page.setViewportSize(phone);
  await fits(page);
  await shot(page, 'approval-phone');
});

test('Queue separates waiting work from history and confirms an uncertain resend', async ({
  page,
}) => {
  await page.setViewportSize(wide);
  const retried: string[] = [];
  await page.route('**/tasks/*/retry', (r) => {
    retried.push(r.request().url());
    return r.fulfill({ json: {} });
  });
  await page.route(/\/api\/sessions\/[^/?]+$/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const task = (id: string, status: string, prompt: string, position = 0) => ({
      id,
      sessionId: body.session.id,
      nativeSessionId: 'native',
      generation: status === 'uncertain' ? 'earlier-process' : body.session.generation,
      delivery: 'queued',
      prompt,
      attachments: [],
      createdAt: new Date().toISOString(),
      position,
      status,
      attempts: 1,
      idempotencyKey: id,
    });
    body.tasks = [
      task('t2', 'pending', 'Second in line', 2),
      task('t1', 'pending', 'First in line', 1),
      task('done', 'completed', `Finished report\n${'detail '.repeat(80)}`),
      task('lost', 'uncertain', 'Never confirmed'),
    ];
    await route.fulfill({ response, json: body });
  });
  await pair(page);
  await atlas(page).click();
  await page.getByRole('button', { name: 'Workbench', exact: true }).click();
  await page
    .locator('.wb-docktabs')
    .getByRole('button', { name: /^Queue/ })
    .click();
  const waiting = page.locator('.page-content > .task-card');
  await expect(waiting).toHaveCount(2);
  await expect(waiting.first()).toContainText('First in line');
  await expect(page.getByText('Never confirmed')).toBeHidden();
  await page.getByText('History (2)').click();
  await shot(page, 'queue-wide');
  await page.getByLabel('Filter task history').selectOption('uncertain');
  await expect(page.locator('.task-history .task-card')).toHaveCount(1);
  await page.locator('.task-history').getByRole('button', { name: 'Queue again' }).click();
  await expect(page.getByRole('dialog')).toContainText('the work may run twice');
  expect(retried).toHaveLength(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Queue again' }).click();
  await expect.poll(() => retried.length).toBe(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await accessible(page);
  await page.setViewportSize(phone);
  await reopenDock(page);
  await fits(page);
  await shot(page, 'queue-phone');
});

test('the Workbench panel fills a phone and can overlay a wide screen', async ({ page }) => {
  await page.setViewportSize(phone);
  await pair(page);
  await page.getByRole('button', { name: 'Open sessions', exact: true }).click();
  await atlas(page).click();
  await page.getByRole('button', { name: 'Workbench', exact: true }).click();
  const dock = page.locator('.wb-dock');
  await expect.poll(async () => (await dock.boundingBox())?.width).toBe(390);
  await expect(page.locator('.wb-docktabs')).toBeInViewport({ ratio: 1 });
  await fits(page);
  await page.setViewportSize(wide);
  await page.getByLabel('Workbench mode').selectOption('overlay');
  await expect(page.locator('.wb.overlay')).toHaveCount(1);
  await expect.poll(async () => (await dock.boundingBox())?.width).toBeGreaterThan(300);
});
