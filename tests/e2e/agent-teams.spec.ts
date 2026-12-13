import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFile, writeFile } from 'node:fs/promises';

async function pair(page: any) {
  const directory = (await readFile('.data/e2e-directory', 'utf8')).trim();
  try {
    const cookies = JSON.parse(await readFile(directory + '/browser-cookies', 'utf8'));
    await page.context().addCookies(cookies);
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
  if ((await page.viewportSize())?.width < 768) {
    if (!(await page.getByRole('dialog', { name: 'Sessions', exact: true }).isVisible()))
      await page.getByRole('button', { name: 'Open sessions', exact: true }).click();
  }
  await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
  await writeFile(directory + '/browser-cookies', JSON.stringify(await page.context().cookies()), {
    mode: 0o600,
  });
}

const id = (n: number) => String(n).repeat(64).slice(0, 64);
const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
const agent = (n: number, extra: Record<string, unknown>) => ({
  id: id(n),
  nativeSessionId: `agent-${n}`,
  model: 'pool/qwen4',
  updatedAt: ago(n * 7),
  ...extra,
});
const catalog = (counterLine: string) => ({
  supported: true,
  subagents: [
    agent(1, {
      name: 'counter',
      kind: 'teammate',
      group: 'session-demo',
      groupLabel: 'session-demo',
      color: 'blue',
      status: 'working',
      description: 'Counter writes count.txt',
      lastAction: counterLine,
    }),
    agent(2, {
      name: 'poet',
      kind: 'teammate',
      group: 'session-demo',
      groupLabel: 'session-demo',
      color: 'yellow',
      status: 'working',
      description: 'Poet writes poem.txt',
      lastAction: 'Write: /work/poem.txt',
    }),
    agent(3, {
      name: 'reviewer',
      kind: 'teammate',
      group: 'session-demo',
      groupLabel: 'session-demo',
      color: 'green',
      status: 'idle',
      description: 'Reviewer checks both files',
      lastAction: 'Message → counter: Ask counter to confirm done',
    }),
    agent(4, {
      name: 'core',
      kind: 'workflow',
      group: 'wf_demo',
      groupLabel: 'game-build',
      phase: 'Build',
      status: 'ended',
      lastAction: 'Bash: node --check parts/10-core.js',
    }),
    agent(5, {
      name: 'integrate',
      kind: 'workflow',
      group: 'wf_demo',
      groupLabel: 'game-build',
      phase: 'Integrate',
      status: 'working',
      lastAction: 'Bash: cat parts/*.js > index.html',
    }),
  ],
  messages: [
    { from: 'team-lead', to: 'counter', summary: 'Counter writes count.txt', at: ago(120) },
    { from: 'team-lead', to: 'poet', summary: 'Poet writes poem.txt', at: ago(119) },
    { from: 'counter', to: 'reviewer', summary: 'DONE: count.txt has 1-20', at: ago(30) },
  ],
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
])
  test(`agent team board at ${viewport.width}px: grouped agents, live watch wall and message feed`, async ({
    page,
  }) => {
    let counterLine = 'Bash: for i in $(seq 1 20); do echo $i; done > count.txt';
    let polls = 0;
    await page.route('**/api/sessions/*/subagents', (route) => {
      polls++;
      return route.fulfill({ json: catalog(counterLine) });
    });
    await page.route('**/api/sessions/*/subagents/*/events?*', (route) => {
      const url = route.request().url();
      const who = ['counter', 'poet', 'reviewer', 'core', 'integrate'][
        [1, 2, 3, 4, 5].findIndex((n) => url.includes(id(n)))
      ];
      return route.fulfill({
        json: {
          events: [1, 2].map((sequence) => ({
            id: `${who}-${sequence}`,
            sourceId: `${who}-${sequence}`,
            sessionId: 'x',
            nativeSessionId: who,
            source: 'claude',
            sequence,
            timestamp: ago(60 - sequence),
            kind: 'assistant.message',
            data: { text: `${who} update ${sequence}` },
          })),
        },
      });
    });
    {
      await page.setViewportSize(viewport);
      await pair(page);
      await page.locator('button.session-row').filter({ hasText: 'Atlas API' }).first().click();
      // The main chat shows how many agents are working and links to the board.
    await expect(page.getByRole('button', { name: /Choose conversation/ })).toContainText(
      '5 agents · 3 working',
    );
    await page.screenshot({
      path: `docs/evidence/agent-teams/chat-${viewport.width < 768 ? 'mobile' : 'desktop'}.png`,
    });
    await page.getByRole('button', { name: 'Agents, 3 working', exact: true }).click();
    await expect(page).toHaveURL(/view=subagents/);
      const board = page.locator('.team-board');
      await expect(board.getByRole('heading', { name: 'Agents', exact: true })).toBeVisible();
      await expect(board.getByRole('status')).toHaveText(
        '5 agents · 3 working · 2 finished or idle',
      );
      await expect(board.getByRole('region', { name: 'Team session-demo' })).toContainText(
        '3 teammates',
      );
      await expect(board.getByRole('region', { name: 'Workflow game-build' })).toContainText(
        'Integrate',
      );
      await expect(board.getByText('Bash: for i in $(seq 1 20)')).toBeVisible();
      // Live: the board follows the gateway's catalog without a reload.
      counterLine = 'Bash: wc -l count.txt';
      await expect(board.getByText('Bash: wc -l count.txt')).toBeVisible({ timeout: 8000 });
      expect(polls).toBeGreaterThan(1);
      const name = viewport.width < 768 ? 'mobile' : 'desktop';
      await page.screenshot({ path: `docs/evidence/agent-teams/board-${name}.png` });
      expect(
        (await new AxeBuilder({ page }).include('.team-board').analyze()).violations.map(
          (v) => v.id,
        ),
      ).toEqual([]);

      // Watch wall: defaults to working agents; unwatching removes the pane.
      await board.getByRole('tab', { name: /Watch/ }).click();
      await expect(board.locator('.tb-tail')).toHaveCount(3);
      await expect(board.getByText('poet update 2')).toBeVisible();
      await page.screenshot({ path: `docs/evidence/agent-teams/watch-${name}.png` });
      await board.getByRole('button', { name: 'Stop watching poet' }).first().click();
      await expect(board.locator('.tb-tail')).toHaveCount(2);

      // Messages: newest first, sender opens that agent's conversation.
      await board.getByRole('tab', { name: /Messages 3/ }).click();
      await expect(board.locator('.tb-messages li').first()).toContainText(
        'DONE: count.txt has 1-20',
      );
      await page.screenshot({ path: `docs/evidence/agent-teams/messages-${name}.png` });
      await board
        .locator('.tb-messages li')
        .first()
        .getByRole('button', { name: 'counter' })
        .click();
      await expect(page).toHaveURL(new RegExp('agent=' + id(1)));
      await expect(page.getByText('counter update 2')).toBeVisible();
    }
  });
