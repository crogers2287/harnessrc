import { createDecipheriv } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Account usage for the main model providers, fetched on the gateway only.
 * Tokens and keys are read at call time, sent only to the provider, and never returned or logged.
 * The Claude, Codex and Command Code routes are undocumented: every field is read defensively.
 */
export type UsageWindow = {
  label: string;
  usedPercent: number;
  resetsAt?: string;
  detail?: string;
};
export type UsageCard = {
  id: string;
  name: string;
  ok: boolean;
  plan?: string;
  windows: UsageWindow[];
  balances: { label: string; value: string }[];
  error?: string;
  fetchedAt: string;
};
export type ProviderUsageOptions = {
  home?: string;
  cfrproxyDb?: string;
  cfrproxyKey?: string;
  fetch?: typeof fetch;
  now?: () => number;
};

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined;
const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const pct = (v: number) => Math.max(0, Math.min(100, Math.round(v * 10) / 10));
/** Seconds, milliseconds or ISO text to ISO text. */
const when = (v: unknown): string | undefined => {
  const n = num(v);
  if (n !== undefined && n > 0) return new Date(n < 1e12 ? n * 1000 : n).toISOString();
  const s = str(v);
  if (!s) return undefined;
  const t = Date.parse(s);
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
};
const money = (v: number, currency = 'USD') =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(v);
const count = (v: number) => new Intl.NumberFormat('en-US', { notation: 'compact' }).format(v);
const windowName = (seconds?: number) =>
  seconds === 18000
    ? '5-hour'
    : seconds === 604800
      ? 'Weekly'
      : seconds
        ? `${Math.round(seconds / 3600)}-hour`
        : 'Window';

class UsageError extends Error {}

async function getJson(
  f: typeof fetch,
  url: string,
  headers: Record<string, string>,
): Promise<unknown> {
  let res: Response;
  try {
    res = await f(url, {
      headers: { ...headers, 'User-Agent': 'relay-usage/1', Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    throw new UsageError((error as Error).name === 'TimeoutError' ? 'Timed out' : 'Network error');
  }
  if (res.status === 401 || res.status === 403)
    throw new UsageError(`Not authorized (HTTP ${res.status}); the token may have expired`);
  if (!res.ok) throw new UsageError(`HTTP ${res.status}`);
  try {
    return await res.json();
  } catch {
    throw new UsageError('Response was not JSON');
  }
}

function oauthFile(home: string, prefix: string): Json {
  const dir = path.join(home, '.cli-proxy-api');
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.startsWith(prefix) && n.endsWith('.json'));
  } catch {
    throw new UsageError('No CLIProxyAPI token folder');
  }
  if (!names.length) throw new UsageError('No signed-in account found');
  try {
    return JSON.parse(readFileSync(path.join(dir, names.sort()[0]), 'utf8')) as Json;
  } catch {
    throw new UsageError('Token file is unreadable');
  }
}

function cfrproxyKeys(dbPath: string, keyPath: string, ids: number[]): Map<number, string> {
  let raw: Buffer;
  try {
    raw = readFileSync(keyPath);
  } catch {
    throw new UsageError('cfrproxy secret key is unreadable');
  }
  const text = raw.toString('utf8').trim();
  const key =
    raw.length === 32 ? raw : /^[0-9a-f]{64}$/i.test(text) ? Buffer.from(text, 'hex') : raw;
  if (key.length !== 32) throw new UsageError('cfrproxy secret key has an unexpected size');
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    throw new UsageError('cfrproxy database is unreadable');
  }
  try {
    const out = new Map<number, string>();
    for (const id of ids) {
      const row = db.prepare('SELECT api_key_enc FROM providers WHERE id=?').get(id) as
        { api_key_enc?: Uint8Array } | undefined;
      const enc = row?.api_key_enc ? Buffer.from(row.api_key_enc) : undefined;
      if (!enc || enc.length < 29) continue;
      try {
        const d = createDecipheriv('aes-256-gcm', key, enc.subarray(0, 12));
        d.setAuthTag(enc.subarray(enc.length - 16));
        out.set(
          id,
          Buffer.concat([d.update(enc.subarray(12, enc.length - 16)), d.final()]).toString('utf8'),
        );
      } catch {
        /* A key that does not decrypt is reported as missing for its card. */
      }
    }
    return out;
  } finally {
    db.close();
  }
}

async function claude(f: typeof fetch, home: string): Promise<Partial<UsageCard>> {
  const token = str(oauthFile(home, 'claude-').access_token);
  if (!token) throw new UsageError('No access token in the Claude token file');
  const body = obj(
    await getJson(f, 'https://api.anthropic.com/api/oauth/usage', {
      Authorization: `Bearer ${token}`,
      'anthropic-beta': 'oauth-2025-04-20',
    }),
  );
  if (!body) throw new UsageError('Unexpected response shape');
  const labels: Record<string, string> = {
    five_hour: '5-hour',
    seven_day: 'Weekly',
    seven_day_opus: 'Weekly · Opus',
    seven_day_sonnet: 'Weekly · Sonnet',
  };
  const windows: UsageWindow[] = [];
  for (const [k, v] of Object.entries(body)) {
    const w = obj(v);
    const used = num(w?.utilization_precise) ?? num(w?.utilization);
    if (!w || used === undefined || k === 'extra_usage') continue;
    windows.push({
      label: labels[k] ?? k.replace(/_/g, ' '),
      usedPercent: pct(used),
      resetsAt: when(w.resets_at),
    });
  }
  const balances: UsageCard['balances'] = [];
  const extra = obj(body.extra_usage);
  if (extra?.is_enabled === true) {
    const used = num(extra.used_credits);
    const limit = num(extra.monthly_limit);
    if (used !== undefined)
      balances.push({
        label: 'Extra usage',
        value:
          limit !== undefined ? `${money(used / 100)} of ${money(limit / 100)}` : money(used / 100),
      });
  }
  if (!windows.length && !balances.length) throw new UsageError('No usage windows in the response');
  return { windows, balances };
}

async function codex(f: typeof fetch, home: string): Promise<Partial<UsageCard>> {
  const file = oauthFile(home, 'codex-');
  const token = str(file.access_token);
  const account = str(file.account_id);
  if (!token) throw new UsageError('No access token in the Codex token file');
  const body = obj(
    await getJson(f, 'https://chatgpt.com/backend-api/wham/usage', {
      Authorization: `Bearer ${token}`,
      ...(account ? { 'chatgpt-account-id': account } : {}),
    }),
  );
  if (!body) throw new UsageError('Unexpected response shape');
  const limits = obj(body.rate_limit);
  const windows: UsageWindow[] = [];
  for (const key of ['primary_window', 'secondary_window']) {
    const w = obj(limits?.[key]);
    const used = num(w?.used_percent);
    if (!w || used === undefined) continue;
    const resetAfter = num(w.reset_after_seconds);
    windows.push({
      label: windowName(num(w.limit_window_seconds)),
      usedPercent: pct(used),
      resetsAt:
        when(w.reset_at) ??
        (resetAfter !== undefined
          ? new Date(Date.now() + resetAfter * 1000).toISOString()
          : undefined),
    });
  }
  const balances: UsageCard['balances'] = [];
  const credits = obj(body.credits);
  if (credits?.unlimited === true) balances.push({ label: 'Credits', value: 'Unlimited' });
  else if (credits?.has_credits === true) {
    const b = num(credits.balance);
    if (b !== undefined) balances.push({ label: 'Credits', value: count(b) });
  }
  if (!windows.length && !balances.length) throw new UsageError('No usage windows in the response');
  return { plan: str(body.plan_type), windows, balances };
}

async function commandCode(f: typeof fetch, key: string | undefined): Promise<Partial<UsageCard>> {
  if (!key) throw new UsageError('No API key in cfrproxy');
  const base = 'https://api.commandcode.ai';
  const h = { Authorization: `Bearer ${key}` };
  const [creditsRes, subsRes, summaryRes] = await Promise.allSettled([
    getJson(f, `${base}/alpha/billing/credits`, h),
    getJson(f, `${base}/alpha/billing/subscriptions`, h),
    getJson(f, `${base}/alpha/usage/summary`, h),
  ]);
  if (creditsRes.status === 'rejected') throw creditsRes.reason;
  const root = obj(creditsRes.value);
  const body = obj(root?.data) ?? root;
  const windows: UsageWindow[] = [];
  const limits = obj(body?.windowLimits);
  for (const [k, label] of [
    ['fiveHour', '5-hour'],
    ['weekly', 'Weekly'],
  ] as const) {
    const w = obj(limits?.[k]);
    const used = num(w?.used);
    const cap = num(w?.cap);
    if (!w || used === undefined || !cap) continue;
    windows.push({
      label,
      usedPercent: pct((used / cap) * 100),
      resetsAt: when(w.resetAt),
      detail: `${money(used)} of ${money(cap)}`,
    });
  }
  const balances: UsageCard['balances'] = [];
  const credits = obj(body?.credits);
  for (const [k, label] of [
    ['monthlyCredits', 'Monthly credits left'],
    ['purchasedCredits', 'Purchased credits'],
    ['freeCredits', 'Free credits'],
  ] as const) {
    const v = num(credits?.[k]);
    if (v !== undefined && (v > 0 || k === 'monthlyCredits'))
      balances.push({ label, value: money(v) });
  }
  let plan: string | undefined;
  if (subsRes.status === 'fulfilled') {
    const s = obj(subsRes.value);
    const d = Array.isArray(s?.data) ? obj(s.data[0]) : (obj(s?.data) ?? s);
    plan = str(d?.planId) ?? str(d?.plan);
    const end = when(d?.currentPeriodEnd);
    if (end)
      balances.push({
        label: 'Period ends',
        value: new Date(end).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      });
  }
  if (summaryRes.status === 'fulfilled') {
    const s = obj(summaryRes.value);
    const d = obj(s?.data) ?? s;
    const cost = num(d?.totalCost);
    const calls = num(d?.totalCount);
    if (cost !== undefined)
      balances.push({
        label: 'This period',
        value: `${money(cost)}${calls !== undefined ? ` · ${count(calls)} requests` : ''}`,
      });
  }
  if (!windows.length && !balances.length) throw new UsageError('No usage in the response');
  return { plan, windows, balances };
}

async function deepseek(f: typeof fetch, key: string | undefined): Promise<Partial<UsageCard>> {
  if (!key) throw new UsageError('No API key in cfrproxy');
  const body = obj(
    await getJson(f, 'https://api.deepseek.com/user/balance', { Authorization: `Bearer ${key}` }),
  );
  const infos = Array.isArray(body?.balance_infos) ? body.balance_infos : [];
  const balances = infos.flatMap((i) => {
    const b = obj(i);
    const v = num(b?.total_balance);
    const currency = str(b?.currency) ?? 'USD';
    if (v === undefined) return [];
    try {
      return [{ label: 'Balance', value: money(v, currency) }];
    } catch {
      return [{ label: 'Balance', value: `${v} ${currency}` }];
    }
  });
  if (!balances.length) throw new UsageError('No balance in the response');
  return { windows: [], balances };
}

async function zai(f: typeof fetch, key: string | undefined): Promise<Partial<UsageCard>> {
  if (!key) throw new UsageError('No API key in cfrproxy');
  const body = obj(
    await getJson(f, 'https://api.z.ai/api/monitor/usage/quota/limit', {
      Authorization: `Bearer ${key}`,
    }),
  );
  const data = obj(body?.data);
  const limits = Array.isArray(data?.limits) ? data.limits : [];
  const kinds: Record<string, string> = {
    TOKENS_LIMIT: 'tokens',
    TIME_LIMIT: 'tool calls',
    CREDIT_LIMIT: 'credits',
  };
  // Z.AI period units seen so far: 3 = hours, 6 = weeks.
  const period = (unit?: number, n?: number) =>
    unit === 3 && n ? `${n}-hour` : unit === 6 ? (n && n > 1 ? `${n}-week` : 'Weekly') : undefined;
  const windows = limits.flatMap((l): UsageWindow[] => {
    const w = obj(l);
    const used = num(w?.percentage);
    if (!w || used === undefined) return [];
    const type = str(w.type) ?? 'LIMIT';
    const kind =
      kinds[type] ??
      type
        .toLowerCase()
        .replace(/_limit$/, '')
        .replace(/_/g, ' ');
    const cap = num(w.usage);
    const remaining = num(w.remaining);
    const span = period(num(w.unit), num(w.number));
    return [
      {
        label: span ? `${span} ${kind}` : kind[0].toUpperCase() + kind.slice(1),
        usedPercent: pct(used),
        resetsAt: when(w.nextResetTime),
        detail:
          cap !== undefined && remaining !== undefined
            ? `${remaining.toLocaleString('en-US')} of ${cap.toLocaleString('en-US')} left`
            : undefined,
      },
    ];
  });
  if (!windows.length) throw new UsageError('No usage limits in the response');
  return { plan: str(data?.level), windows, balances: [] };
}

const CFR = { deepseek: 13, ccbudget: 16, ccbudgetPro: 18, zcode: 23 } as const;

export function createProviderUsage(options: ProviderUsageOptions = {}) {
  const home = options.home ?? os.homedir();
  const f = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const dbPath = options.cfrproxyDb ?? path.join(home, '.cfrproxy', 'cfrproxy.db');
  const keyPath = options.cfrproxyKey ?? path.join(home, '.cfrproxy', 'secret.key');
  const cache = new Map<string, { at: number; card: Promise<UsageCard> }>();
  let keys: { at: number; value: Map<number, string> | Error } | undefined;
  const cfrKey = (id: number) => {
    if (!keys || now() - keys.at > 60_000) {
      try {
        keys = { at: now(), value: cfrproxyKeys(dbPath, keyPath, Object.values(CFR)) };
      } catch (error) {
        keys = {
          at: now(),
          value: error instanceof UsageError ? error : new UsageError('cfrproxy keys unavailable'),
        };
      }
    }
    if (keys.value instanceof Error) throw keys.value;
    return keys.value.get(id);
  };
  const providers: { id: string; name: string; load: () => Promise<Partial<UsageCard>> }[] = [
    { id: 'claude', name: 'Claude', load: () => claude(f, home) },
    { id: 'codex', name: 'Codex', load: () => codex(f, home) },
    {
      id: 'ccbudget-pro',
      name: 'CC Budget Pro',
      load: () => commandCode(f, cfrKey(CFR.ccbudgetPro)),
    },
    { id: 'ccbudget', name: 'CC Budget', load: () => commandCode(f, cfrKey(CFR.ccbudget)) },
    { id: 'deepseek', name: 'DeepSeek', load: () => deepseek(f, cfrKey(CFR.deepseek)) },
    { id: 'zcode', name: 'zcode (Z.AI)', load: () => zai(f, cfrKey(CFR.zcode)) },
  ];
  const run = async (p: (typeof providers)[number]): Promise<UsageCard> => {
    const base = { id: p.id, name: p.name, windows: [], balances: [] };
    try {
      return { ...base, ...(await p.load()), ok: true, fetchedAt: new Date(now()).toISOString() };
    } catch (error) {
      return {
        ...base,
        ok: false,
        error: error instanceof UsageError ? error.message : 'Could not read usage',
        fetchedAt: new Date(now()).toISOString(),
      };
    }
  };
  /** Cached about a minute. `refresh` refetches anything older than 15 seconds. */
  return async (refresh = false): Promise<UsageCard[]> =>
    Promise.all(
      providers.map((p) => {
        const hit = cache.get(p.id);
        const age = hit ? now() - hit.at : Infinity;
        if (hit && age < (refresh ? 15_000 : 60_000)) return hit.card;
        const card = run(p);
        cache.set(p.id, { at: now(), card });
        return card;
      }),
    );
}
