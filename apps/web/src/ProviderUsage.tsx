import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@harnessrc/client-sdk';
import { AlertTriangle, Gauge, RefreshCw } from 'lucide-react';
import { Popover } from './Popover.tsx';

type UsageWindow = { label: string; usedPercent: number; resetsAt?: string; detail?: string };
type UsageCard = {
  id: string;
  name: string;
  ok: boolean;
  plan?: string;
  windows: UsageWindow[];
  balances: { label: string; value: string }[];
  error?: string;
  fetchedAt: string;
};

function resetsIn(iso: string, now: number) {
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms)) return '';
  if (ms <= 0) return 'resetting now';
  const m = Math.round(ms / 60000);
  if (m < 60) return `resets in ${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `resets in ${h}h ${m % 60}m`;
  return `resets ${new Date(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}`;
}
const tone = (p: number) => (p >= 90 ? 'high' : p >= 70 ? 'mid' : 'low');

function Card({ card, now }: { card: UsageCard; now: number }) {
  return (
    <section className={`wb-usagecard${card.ok ? '' : ' is-error'}`} aria-label={card.name}>
      <header>
        <h3>{card.name}</h3>
        {card.plan && <span className="wb-usageplan">{card.plan}</span>}
      </header>
      {!card.ok && (
        <p className="wb-usageerror" role="status">
          <AlertTriangle size={13} aria-hidden="true" /> {card.error || 'Could not read usage'}
        </p>
      )}
      {card.windows.map((w) => (
        <div className="wb-usagewindow" key={w.label}>
          <div className="wb-usagerow">
            <span>{w.label}</span>
            <strong>{Math.round(w.usedPercent)}% used</strong>
          </div>
          <div
            className={`wb-usagebar is-${tone(w.usedPercent)}`}
            role="progressbar"
            aria-label={`${card.name} ${w.label}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(w.usedPercent)}
          >
            <i style={{ width: `${Math.min(100, Math.max(0, w.usedPercent))}%` }} />
          </div>
          {(w.detail || w.resetsAt) && (
            <div className="wb-usagemeta">
              <span>{w.detail}</span>
              <span>{w.resetsAt ? resetsIn(w.resetsAt, now) : ''}</span>
            </div>
          )}
        </div>
      ))}
      {card.balances.length > 0 && (
        <dl className="wb-usagebalances">
          {card.balances.map((b) => (
            <div key={b.label}>
              <dt>{b.label}</dt>
              <dd>{b.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

/** Top-right Usage button: account usage for the main providers, fetched by the gateway. */
export function ProviderUsageButton() {
  const [anchor, setAnchor] = useState<DOMRect>();
  const [forced, setForced] = useState(0);
  const usage = useQuery<{ providers: UsageCard[] }>({
    queryKey: ['provider-usage', forced],
    // Opening (or Refresh) asks the gateway to refetch anything older than 15 seconds.
    queryFn: () => api('/api/provider-usage?refresh=1'),
    enabled: Boolean(anchor),
    staleTime: 0,
    refetchInterval: anchor ? 60000 : false,
    retry: false,
  });
  const now = Date.now();
  const updated = usage.data?.providers
    .map((p) => Date.parse(p.fetchedAt))
    .reduce((a, b) => Math.min(a, b), Infinity);
  return (
    <>
      <button
        type="button"
        title="Account usage"
        aria-label="Account usage"
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        onClick={(e) => setAnchor(e.currentTarget.getBoundingClientRect())}
      >
        <Gauge size={14} aria-hidden="true" />
        <span className="wb-desktoponly"> Usage</span>
      </button>
      {anchor && (
        <Popover
          anchor={anchor}
          label="Account usage"
          width={Math.min(380, innerWidth - 16)}
          close={() => setAnchor(undefined)}
        >
          <div className="wb-usage">
            <div className="wb-usagehead">
              <h2>Account usage</h2>
              <button
                type="button"
                className="wb-usagerefresh"
                aria-label="Refresh usage"
                title="Refresh usage"
                disabled={usage.isFetching}
                onClick={() => setForced((n) => n + 1)}
              >
                <RefreshCw
                  size={13}
                  aria-hidden="true"
                  className={usage.isFetching ? 'is-spinning' : undefined}
                />
              </button>
            </div>
            {usage.isError && !usage.data && (
              <p className="wb-usageerror" role="status">
                <AlertTriangle size={13} aria-hidden="true" /> Relay could not load usage.
              </p>
            )}
            {!usage.data && usage.isFetching && <p className="wb-usagewait">Loading usage…</p>}
            {usage.data?.providers.map((card) => (
              <Card key={card.id} card={card} now={now} />
            ))}
            {updated !== undefined && Number.isFinite(updated) && (
              <p className="wb-usagewait">
                Updated{' '}
                {new Date(updated).toLocaleTimeString(undefined, {
                  hour: 'numeric',
                  minute: '2-digit',
                })}
              </p>
            )}
          </div>
        </Popover>
      )}
    </>
  );
}
