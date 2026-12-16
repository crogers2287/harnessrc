import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createProviderUsage } from '../../../apps/gateway/src/provider-usage.ts';

const SECRETS = {
  claude: 'claude-access-SECRET',
  codex: 'codex-access-SECRET',
  13: 'deepseek-key-SECRET',
  16: 'ccbudget-key-SECRET',
  18: 'ccbudget-pro-key-SECRET',
  23: 'zcode-key-SECRET',
};

async function fixtureHome() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-usage-'));
  await fs.mkdir(path.join(home, '.cli-proxy-api'));
  await fs.mkdir(path.join(home, '.cfrproxy'));
  await fs.writeFile(
    path.join(home, '.cli-proxy-api', 'claude-someone.json'),
    JSON.stringify({ access_token: SECRETS.claude }),
  );
  await fs.writeFile(
    path.join(home, '.cli-proxy-api', 'codex-someone-plus.json'),
    JSON.stringify({ access_token: SECRETS.codex, account_id: 'acct-1' }),
  );
  const key = randomBytes(32);
  await fs.writeFile(path.join(home, '.cfrproxy', 'secret.key'), key);
  const db = new DatabaseSync(path.join(home, '.cfrproxy', 'cfrproxy.db'));
  db.exec('CREATE TABLE providers (id INTEGER PRIMARY KEY, name TEXT, api_key_enc BLOB)');
  for (const id of [13, 16, 18, 23] as const) {
    const nonce = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, nonce);
    const body = Buffer.concat([c.update(SECRETS[id], 'utf8'), c.final()]);
    db.prepare('INSERT INTO providers VALUES (?, ?, ?)').run(
      id,
      `p${id}`,
      Buffer.concat([nonce, body, c.getAuthTag()]),
    );
  }
  db.close();
  return home;
}

const responses: Record<string, unknown> = {
  'https://api.anthropic.com/api/oauth/usage': {
    five_hour: null,
    seven_day: { utilization: 20, utilization_precise: 19.94, resets_at: '2026-12-19T23:59:59Z' },
    extra_usage: { is_enabled: false },
  },
  'https://chatgpt.com/backend-api/wham/usage': {
    plan_type: 'prolite',
    rate_limit: {
      primary_window: { used_percent: 34, limit_window_seconds: 604800, reset_at: 1797900000 },
    },
  },
  'https://api.commandcode.ai/alpha/billing/credits': {
    windowLimits: {
      fiveHour: { used: 7, cap: 14, resetAt: 1797402572627 },
      weekly: { used: 1.6, cap: 35, resetAt: 1797971352864 },
    },
    credits: { monthlyCredits: 66.79, purchasedCredits: 0, freeCredits: 0 },
  },
  'https://api.commandcode.ai/alpha/billing/subscriptions': {
    data: { planId: 'individual-goat', currentPeriodEnd: '2026-12-31T00:00:00Z' },
  },
  'https://api.commandcode.ai/alpha/usage/summary': { totalCost: 3.2, totalCount: 1700 },
  'https://api.deepseek.com/user/balance': {
    balance_infos: [{ currency: 'USD', total_balance: '99.72' }],
  },
  'https://api.z.ai/api/monitor/usage/quota/limit': {
    data: {
      level: 'lite',
      limits: [
        { type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 2000, remaining: 2000, percentage: 0 },
        {
          type: 'CREDIT_LIMIT',
          unit: 6,
          number: 1,
          usage: 10000,
          remaining: 9999,
          percentage: 1,
          nextResetTime: 1797634916998,
        },
      ],
    },
  },
};

function fakeFetch(overrides: Record<string, () => Response> = {}) {
  const calls: { url: string; auth: string }[] = [];
  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, auth: headers.Authorization ?? '' });
    if (overrides[url]) return overrides[url]();
    if (!(url in responses)) return new Response('nope', { status: 404 });
    return Response.json(responses[url]);
  }) as typeof fetch;
  return { f, calls };
}

test('provider usage reads all six accounts and never returns a token or key', async () => {
  const home = await fixtureHome();
  const { f, calls } = fakeFetch();
  const cards = await createProviderUsage({ home, fetch: f })();
  assert.deepEqual(
    cards.map((c) => [c.id, c.ok]),
    [
      ['claude', true],
      ['codex', true],
      ['ccbudget-pro', true],
      ['ccbudget', true],
      ['deepseek', true],
      ['zcode', true],
    ],
  );
  const byId = Object.fromEntries(cards.map((c) => [c.id, c]));
  assert.deepEqual(
    byId.claude.windows.map((w) => [w.label, w.usedPercent]),
    [['Weekly', 19.9]],
  );
  assert.equal(byId.codex.plan, 'prolite');
  assert.equal(byId.codex.windows[0].label, 'Weekly');
  assert.equal(byId.ccbudget.windows[0].usedPercent, 50);
  assert.equal(byId.ccbudget.plan, 'individual-goat');
  assert.ok(byId.ccbudget.balances.some((b) => b.value === '$66.79'));
  assert.deepEqual(byId.deepseek.balances, [{ label: 'Balance', value: '$99.72' }]);
  assert.deepEqual(
    byId.zcode.windows.map((w) => w.label),
    ['5-hour credits', 'Weekly credits'],
  );
  // Each key went only to its own provider.
  assert.ok(calls.some((c) => c.url.includes('deepseek') && c.auth === `Bearer ${SECRETS[13]}`));
  assert.ok(calls.some((c) => c.url.includes('z.ai') && c.auth.endsWith(SECRETS[23])));
  const ccAuths = new Set(calls.filter((c) => c.url.includes('commandcode')).map((c) => c.auth));
  assert.deepEqual(ccAuths, new Set([`Bearer ${SECRETS[16]}`, `Bearer ${SECRETS[18]}`]));
  const out = JSON.stringify(cards);
  for (const secret of Object.values(SECRETS)) assert.ok(!out.includes(secret));
  assert.ok(!out.includes('SECRET'));
});

test('one failing or reshaped provider shows its own error and the rest still load', async () => {
  const home = await fixtureHome();
  const { f } = fakeFetch({
    'https://api.deepseek.com/user/balance': () =>
      new Response(`{"error":"bad key ${SECRETS[13]}"}`, { status: 401 }),
    'https://chatgpt.com/backend-api/wham/usage': () => Response.json({ surprise: [1, 2, 3] }),
    'https://api.z.ai/api/monitor/usage/quota/limit': () => new Response('<html>', { status: 200 }),
  });
  const cards = await createProviderUsage({ home, fetch: f })();
  const byId = Object.fromEntries(cards.map((c) => [c.id, c]));
  assert.equal(byId.deepseek.ok, false);
  assert.match(byId.deepseek.error!, /Not authorized \(HTTP 401\)/);
  assert.equal(byId.codex.ok, false);
  assert.match(byId.codex.error!, /No usage windows/);
  assert.equal(byId.zcode.ok, false);
  assert.match(byId.zcode.error!, /not JSON/);
  assert.equal(byId.claude.ok, true);
  assert.equal(byId.ccbudget.ok, true);
  assert.ok(!JSON.stringify(cards).includes('SECRET'));
});

test('missing token files and keys are per-card errors', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-usage-empty-'));
  const { f, calls } = fakeFetch();
  const cards = await createProviderUsage({ home, fetch: f })();
  assert.ok(cards.every((c) => !c.ok && c.error));
  assert.equal(calls.length, 0);
});

test('usage is cached for a minute; refresh refetches only after 15 seconds', async () => {
  const home = await fixtureHome();
  const { f, calls } = fakeFetch();
  let t = 1_000_000;
  const usage = createProviderUsage({ home, fetch: f, now: () => t });
  await usage();
  const first = calls.length;
  t += 10_000;
  await usage(true);
  assert.equal(calls.length, first, 'refresh within 15s is served from cache');
  t += 10_000;
  await usage();
  assert.equal(calls.length, first, 'plain read within 60s is served from cache');
  await usage(true);
  assert.equal(calls.length, first * 2, 'refresh after 15s refetches');
});
