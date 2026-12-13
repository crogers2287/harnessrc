import { test, expect } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';

async function pair(page: any) {
  const directory = (await readFile('.data/e2e-directory', 'utf8')).trim();
  try {
    await page.context().addCookies(JSON.parse(await readFile(directory + '/browser-cookies', 'utf8')));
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

test('project pane collapses from the pane, the rail and Ctrl+B, and stays collapsed after reload', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await pair(page);
  const pane = page.getByRole('heading', { name: 'Projects', exact: true });
  await expect(pane).toBeVisible();
  const mainWidth = async () => (await page.locator('.wb-main').boundingBox())!.width;
  const open = await mainWidth();
  await page.getByRole('button', { name: 'Hide project pane', exact: true }).click();
  await expect(pane).toBeHidden();
  expect(await mainWidth()).toBeGreaterThan(open + 200);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Toggle project tree' })).toBeVisible();
  await expect(pane).toBeHidden();
  // The Projects rail icon shows and hides the pane, like VS Code.
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await expect(pane).toBeVisible();
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await expect(pane).toBeHidden();
  await page.keyboard.press('Control+b');
  await expect(pane).toBeVisible();
  await page.keyboard.press('Control+b');
  await expect(pane).toBeHidden();
  await page.getByRole('button', { name: 'Toggle project tree' }).click();
  await expect(pane).toBeVisible();
});
