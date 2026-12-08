import { test, expect, type Page, type CDPSession } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';

// Reviewer-owned acceptance tests for P1 (image gallery). Do not edit; see docs/specs/gallery-android.
const fixture = (name: string) => readFile(`tests/e2e/fixtures/gallery/${name}.png`);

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
    await page.getByLabel('Device name').fill('Gallery');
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

/** One user screenshot and three generated images, with 30 text replies between the first two. */
async function routeConversation(page: Page) {
  const images: Record<string, Buffer> = {
    sketch: await fixture('sketch'),
    alpha: await fixture('alpha'),
    beta: await fixture('beta'),
    gamma: await fixture('gamma'),
  };
  const byEvent: Record<string, Buffer> = {
    'gallery-alpha': images.alpha,
    'gallery-beta': images.beta,
    'gallery-gamma': images.gamma,
  };
  await page.route('**/api/sessions/*/attachments/*', (r) =>
    r.fulfill({ contentType: 'image/png', body: images.sketch }),
  );
  await page.route('**/api/sessions/*/media/*/*', (r) => {
    const eventId = decodeURIComponent(new URL(r.request().url()).pathname.split('/')[5]);
    return r.fulfill({ contentType: 'image/png', body: byEvent[eventId] ?? images.alpha });
  });
  await page.route('**/api/sessions/*/events?*', async (r) => {
    const sessionId = new URL(r.request().url()).pathname.split('/')[3];
    const base = {
      sessionId,
      nativeSessionId: 'native',
      source: 'dsh',
      timestamp: new Date().toISOString(),
    };
    const assistant = (id: string, sequence: number, text: string) => ({
      ...base,
      id,
      sourceId: id,
      sequence,
      kind: 'assistant.message',
      data: { text },
    });
    await r.fulfill({
      json: {
        events: [
          {
            ...base,
            id: 'gallery-user',
            sourceId: 'gallery-user',
            sequence: 1,
            kind: 'user.message',
            data: {
              text: 'Make three variations of this sketch',
              attachments: [{ id: 'gallery-sketch', name: 'sketch.png', mime: 'image/png' }],
            },
          },
          assistant('gallery-alpha', 2, 'First take.\n\n![Alpha render](/work/alpha.png)'),
          ...Array.from({ length: 30 }, (_, i) =>
            assistant(`gallery-filler-${i}`, 3 + i, `Progress note ${i}. Still rendering variations.`),
          ),
          assistant('gallery-beta', 40, 'Second take.\n\n![Beta render](/work/beta.png)'),
          assistant('gallery-gamma', 41, 'Third take.\n\n![Gamma render](/work/gamma.png)'),
        ],
      },
    });
  });
}

async function openConversation(page: Page) {
  const sessions = await page.evaluate(async () => {
    const body = await (await fetch('/api/sessions')).json();
    return (Array.isArray(body) ? body : body.sessions) as { id: string }[];
  });
  await page.goto(`/?session=${sessions[0].id}`);
  await page.locator('.wb-chathead').waitFor();
}

const viewer = (page: Page) => page.getByRole('dialog', { name: 'Image viewer' });
const counter = (page: Page) => viewer(page).locator('.gallery-counter');
const stage = (page: Page) => viewer(page).locator('.gallery-stage');
const zoom = async (page: Page) => Number(await stage(page).getAttribute('data-zoom'));
const panX = async (page: Page) => Number(await stage(page).getAttribute('data-x'));
const shownAlt = (page: Page) => viewer(page).locator('img.gallery-image').getAttribute('alt');
async function imageLoaded(page: Page) {
  await expect
    .poll(() =>
      viewer(page)
        .locator('img.gallery-image')
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth === 800),
    )
    .toBe(true);
}

async function stageCenter(page: Page) {
  const box = (await stage(page).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
async function touchDrag(cdp: CDPSession, from: { x: number; y: number }, dx: number, dy = 0) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
  for (let i = 1; i <= 10; i++)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: from.x + (dx * i) / 10, y: from.y + (dy * i) / 10 }],
    });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
async function pinch(cdp: CDPSession, center: { x: number; y: number }, from: number, to: number) {
  const points = (d: number) => [
    { x: center.x - d, y: center.y, id: 1 },
    { x: center.x + d, y: center.y, id: 2 },
  ];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(from) });
  for (let i = 1; i <= 12; i++)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: points(from + ((to - from) * i) / 12),
    });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
async function doubleTap(cdp: CDPSession, at: { x: number; y: number }) {
  for (let i = 0; i < 2; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await new Promise((r) => setTimeout(r, 90));
  }
}
async function nothingScrolls(page: Page) {
  return viewer(page).evaluate((dialog) =>
    [dialog, ...dialog.querySelectorAll<HTMLElement>('*')]
      .filter((el) => !el.closest('.gallery-strip'))
      .filter((el) => {
        const style = getComputedStyle(el);
        const scrollable = /(auto|scroll)/.test(style.overflowX + style.overflowY);
        return (
          scrollable &&
          (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
        );
      })
      .map((el) => el.className || el.tagName),
  );
}

test('phone: swipe through every conversation image, pinch to zoom, pan, double-tap reset', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await pair(page);
  await routeConversation(page);
  await openConversation(page);

  await page.getByRole('button', { name: 'View Beta render' }).click();
  await expect(viewer(page)).toBeVisible();
  await expect(counter(page)).toHaveText('3 / 4');
  expect(await shownAlt(page)).toBe('Beta render');
  await imageLoaded(page);
  await expect(viewer(page).getByRole('slider')).toHaveCount(0);
  expect(await nothingScrolls(page)).toEqual([]);

  const cdp = await context.newCDPSession(page);
  const center = await stageCenter(page);
  await touchDrag(cdp, { x: center.x + 120, y: center.y }, -240);
  await expect(counter(page)).toHaveText('4 / 4');
  expect(await shownAlt(page)).toBe('Gamma render');
  await touchDrag(cdp, { x: center.x + 120, y: center.y }, -240);
  await expect(counter(page)).toHaveText('4 / 4');

  for (const expected of ['3 / 4', '2 / 4', '1 / 4']) {
    await touchDrag(cdp, { x: center.x - 120, y: center.y }, 240);
    await expect(counter(page)).toHaveText(expected);
  }
  // The user's own screenshot lives in a history row that virtualization has unmounted.
  expect(await shownAlt(page)).toBe('sketch.png');
  await imageLoaded(page);

  expect(await zoom(page)).toBe(1);
  await pinch(cdp, center, 30, 130);
  await expect.poll(() => zoom(page)).toBeGreaterThan(1.8);
  expect(await zoom(page)).toBeLessThanOrEqual(5);

  const before = await panX(page);
  await touchDrag(cdp, center, 80);
  await expect.poll(() => panX(page)).not.toBe(before);
  await expect(counter(page)).toHaveText('1 / 4');

  // Panning is clamped: a huge drag cannot pull the image edge past the stage edge.
  await touchDrag(cdp, center, 3000);
  const box = (await stage(page).boundingBox())!;
  const img = (await viewer(page).locator('img.gallery-image').boundingBox())!;
  expect(img.x).toBeLessThanOrEqual(box.x + 1);
  expect(img.x + img.width).toBeGreaterThanOrEqual(box.x + box.width - 1);
  await expect(counter(page)).toHaveText('1 / 4');

  await doubleTap(cdp, center);
  await expect.poll(() => zoom(page)).toBe(1);
  expect(await panX(page)).toBe(0);
  await doubleTap(cdp, center);
  await expect.poll(() => zoom(page)).toBeGreaterThan(1.5);

  // Moving to another image starts at fit.
  await viewer(page).getByRole('button', { name: 'Next image' }).click();
  await expect(counter(page)).toHaveText('2 / 4');
  expect(await zoom(page)).toBe(1);
  expect(await nothingScrolls(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/gallery-phone.png' });

  await viewer(page).getByRole('button', { name: 'Close image viewer' }).click();
  await expect(viewer(page)).toHaveCount(0);
  await context.close();
});

test('desktop: arrow keys, buttons, keyboard zoom, filmstrip and download in the gallery', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await pair(page);
  await routeConversation(page);
  await openConversation(page);

  await page.getByRole('button', { name: 'View Gamma render' }).click();
  await expect(counter(page)).toHaveText('4 / 4');
  await expect(viewer(page).getByRole('button', { name: 'Next image' })).toBeDisabled();
  await page.keyboard.press('ArrowLeft');
  await expect(counter(page)).toHaveText('3 / 4');
  await page.keyboard.press('ArrowRight');
  await expect(counter(page)).toHaveText('4 / 4');
  await viewer(page).getByRole('button', { name: 'Previous image' }).click();
  await expect(counter(page)).toHaveText('3 / 4');
  await imageLoaded(page);

  await page.keyboard.press('+');
  await expect.poll(() => zoom(page)).toBeCloseTo(1.25, 2);
  await viewer(page).getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(() => zoom(page)).toBeGreaterThan(1.25);
  await page.keyboard.press('0');
  await expect.poll(() => zoom(page)).toBe(1);
  await viewer(page).getByRole('button', { name: 'Zoom in' }).click();
  await viewer(page).getByRole('button', { name: 'Reset zoom' }).click();
  await expect.poll(() => zoom(page)).toBe(1);

  // Ctrl+wheel (trackpad pinch) zooms without scrolling anything.
  const center = await stageCenter(page);
  await page.mouse.move(center.x, center.y);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -400);
  await page.keyboard.up('Control');
  await expect.poll(() => zoom(page)).toBeGreaterThan(1.1);
  await page.keyboard.press('0');

  const strip = viewer(page).locator('.gallery-strip');
  await expect(strip.getByRole('button', { name: /^Show image \d+$/ })).toHaveCount(4);
  await strip.getByRole('button', { name: 'Show image 1' }).click();
  await expect(counter(page)).toHaveText('1 / 4');
  await expect(strip.getByRole('button', { name: 'Show image 1' })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await expect(viewer(page).getByRole('button', { name: 'Previous image' })).toBeDisabled();

  await strip.getByRole('button', { name: 'Show image 3' }).click();
  const downloaded = page.waitForEvent('download');
  await viewer(page).getByRole('button', { name: 'Download image' }).click();
  expect((await downloaded).suggestedFilename()).toBe('beta.png');
  expect(await nothingScrolls(page)).toEqual([]);
  await page.screenshot({ path: 'test-results/gallery-desktop.png' });

  await page.keyboard.press('Escape');
  await expect(viewer(page)).toHaveCount(0);
});
