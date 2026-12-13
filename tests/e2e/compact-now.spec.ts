import { test, expect } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';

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

test('Compact button stops and compacts in one request, on desktop and phone', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const bodies: any[] = [];
  await page.route('**/api/sessions/*/compact-now', async (route) => {
    bodies.push(JSON.parse(route.request().postData() || '{}'));
    await new Promise((r) => setTimeout(r, 300));
    await route.fulfill({
      json: { mode: 'command', message: 'Turn stopped. Compacting the context now.' },
    });
  });
  // The fixture session is Codex without a daemon socket; offer /compact as a CLI session would.
  await page.route(/\/api\/sessions\/[^/?]+(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    if (Array.isArray(json.commands)) json.commands.push({ name: 'compact' });
    await route.fulfill({ response, json });
  });
  await pair(page);
  await page.locator('button.session-row').filter({ hasText: 'Atlas API' }).first().click();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 800 });
    const compact = page.getByRole('button', { name: 'Compact', exact: true });
    await expect(compact).toBeVisible();
    await page.screenshot({ path: `test-results/compact-${width}.png` });
    await compact.click();
    await expect(page.getByRole('button', { name: 'Compacting…' })).toBeDisabled();
    await expect(page.getByText('Turn stopped. Compacting the context now.').first()).toBeVisible();
  }
  expect(bodies).toHaveLength(2);
  expect(bodies[0].requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(bodies[1].requestId).not.toBe(bodies[0].requestId);
  expect(typeof bodies[0].generation).toBe('string');
});
