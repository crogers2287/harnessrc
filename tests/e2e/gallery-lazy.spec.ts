import { test, expect, type Page, type Route } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';

// Own e2e coverage for the P1 fixes (docs/specs/gallery-android/PROGRESS.md, "P1 fixes"):
// lazy strip thumbnails, workspace Files-tab images, and the viewer error/share/focus
// behavior that must survive the toolbar rework. Not reviewer-owned; not part of the
// phase validator.

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jSTcAAAAASUVORK5CYII=',
  'base64',
);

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
    await page.getByLabel('Device name').fill('Gallery lazy');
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

const viewer = (page: Page) => page.getByRole('dialog', { name: 'Image viewer' });

const ok = (r: Route) => r.fulfill({ contentType: 'image/png', body: PNG });

/**
 * 40 conversation images: one attachment (the entry point, fetched through /attachments/)
 * plus 39 native images carried by tool.invocation events. The activity preference
 * 'responses' hides tool events from the transcript, so nothing in the conversation
 * prefetches media before the viewer opens — every /media/ request below is the
 * viewer's own.
 */
async function routeFortyImages(
  page: Page,
  onMedia: (url: URL) => void,
  attachments: (r: Route) => Promise<void> = ok,
) {
  await page.route('**/api/sessions/*/attachments/*', attachments);
  await page.route('**/api/sessions/*/media/*/*', (r) => {
    onMedia(new URL(r.request().url()));
    return r.fulfill({ contentType: 'image/png', body: PNG });
  });
  await page.route('**/api/sessions/*/events?*', async (r) => {
    const sessionId = new URL(r.request().url()).pathname.split('/')[3];
    const base = {
      sessionId,
      nativeSessionId: 'native',
      source: 'dsh',
      timestamp: new Date().toISOString(),
    };
    await r.fulfill({
      json: {
        events: [
          {
            ...base,
            id: 'lazy-user',
            sourceId: 'lazy-user',
            sequence: 1,
            kind: 'user.message',
            data: {
              text: 'Start here',
              attachments: [{ id: 'lazy-sketch', name: 'img0.png', mime: 'image/png' }],
            },
          },
          ...Array.from({ length: 39 }, (_, i) => ({
            ...base,
            id: `lazy-tool-${i}`,
            sourceId: `lazy-tool-${i}`,
            sequence: 2 + i,
            kind: 'tool.invocation',
            data: { tool: 'Read', input: { file_path: `/work/img${i + 1}.png` } },
          })),
        ],
      },
    });
  });
}

const hideToolActivity = (page: Page) =>
  page.addInitScript(() => {
    localStorage.setItem('relay-preferences', JSON.stringify({ activity: 'responses' }));
  });

test('strip thumbnails load lazily: opening at image 1 requests far fewer than 40', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await hideToolActivity(page);
  let mediaRequests = 0;
  await pair(page);
  await routeFortyImages(page, () => {
    mediaRequests += 1;
  });
  await openFirstSession(page);
  const thumb = page.locator('.sent-file > button');
  await expect(thumb.locator('img')).toBeVisible();
  // The hidden transcript must not have prefetched any conversation media.
  expect(mediaRequests).toBe(0);
  await thumb.click();
  await expect(viewer(page)).toBeVisible();
  await expect(viewer(page).locator('.gallery-counter')).toHaveText('1 / 40');
  await expect(viewer(page).locator('.gallery-strip button')).toHaveCount(40);
  // Phone layout: the header stays one line (title, counter, Download, Share, Close) and
  // the nav/zoom group moves to the toolbar row between the stage and the strip.
  const headHeight = await viewer(page)
    .locator('.gallery-head')
    .evaluate((el) => el.getBoundingClientRect().height);
  expect(headHeight, 'header must stay a single row at 390px').toBeLessThan(70);
  await expect(viewer(page).locator('.gallery-head').getByRole('button', { name: 'Previous image' })).toHaveCount(0);
  const toolbar = viewer(page).locator('.gallery-toolbar');
  await expect(toolbar).toBeVisible();
  await expect(toolbar.getByRole('button', { name: 'Previous image' })).toBeVisible();
  await expect(toolbar.getByRole('button', { name: 'Zoom in' })).toBeVisible();
  await expect
    .poll(() =>
      viewer(page)
        .locator('img.gallery-image')
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
    )
    .toBe(true);
  // Let the IntersectionObserver settle on the thumbnails near the visible strip.
  await page.waitForTimeout(800);
  expect(mediaRequests, 'the lazy strip must only request nearby images').toBeLessThan(12);
});

test('workbench Files tab opens workspace images in a one-item gallery', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await pair(page);
  await page.route(/\/api\/sessions\/[^/]+\/workbench-files\?/, (r) =>
    r.fulfill({
      json: {
        cwd: '/work',
        relative: '',
        entries: [
          { name: 'photo.png', kind: 'file' },
          { name: 'notes.txt', kind: 'file' },
        ],
      },
    }),
  );
  await page.route(/\/api\/sessions\/[^/]+\/workbench-file\?/, ok);
  await openFirstSession(page);
  await page.getByRole('button', { name: 'Workbench', exact: true }).click();
  await page.locator('.wb-docktabs').getByRole('button', { name: 'Files', exact: true }).click();
  const row = page.locator('.workbench-file-row').filter({ hasText: 'photo.png' });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'More actions for photo.png' }).click();
  await row.getByRole('button', { name: 'Preview file' }).click();
  await expect(viewer(page)).toBeVisible();
  await expect(viewer(page).locator('.gallery-counter')).toHaveText('1 / 1');
  await expect
    .poll(() =>
      viewer(page)
        .locator('img.gallery-image')
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
    )
    .toBe(true);
  await expect(viewer(page).locator('.gallery-strip')).toHaveCount(0);
});

test('viewer retry, share-error alert and focus restore survive the toolbar rework', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await hideToolActivity(page);
  await pair(page);
  await routeFortyImages(page, () => {}, (r) => r.fulfill({ status: 500, body: 'unavailable' }));
  await openFirstSession(page);
  const thumb = page.locator('.sent-file > button');
  await expect(thumb).toBeVisible();
  await thumb.click();
  await expect(viewer(page)).toBeVisible();
  const alert = viewer(page).getByRole('alert');
  await expect(alert).toContainText('could not be loaded');

  // Fix the attachment route, then Retry recovers the same image in place.
  await page.unroute('**/api/sessions/*/attachments/*');
  await page.route('**/api/sessions/*/attachments/*', ok);
  await viewer(page).getByRole('button', { name: 'Retry' }).click();
  await expect(viewer(page).locator('img.gallery-image')).toBeVisible();
  await expect(alert).toHaveCount(0);

  // A rejected share surfaces the alert instead of failing silently.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
    Object.defineProperty(navigator, 'share', {
      value: () => Promise.reject(new Error('no share target')),
      configurable: true,
    });
  });
  await viewer(page).getByRole('button', { name: 'Share image' }).click();
  await expect(viewer(page).locator('.gallery-share-error')).toContainText('Sharing failed');

  // Closing returns focus to the thumbnail that opened the viewer.
  await viewer(page).getByRole('button', { name: 'Close image viewer' }).click();
  await expect(viewer(page)).toHaveCount(0);
  await expect(thumb).toBeFocused();
});