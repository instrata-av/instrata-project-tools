// Sticky totals for the estimate (spec §3): each category's price, then the
// total cost / price / margin / hours. Optional lines are shown apart.
import { marginPct, type EstimateResult, type Money } from '../../lib/estimating/calc';
import { money, pct } from '../../lib/estimating/format';

function Tile({ label, m, muted }: { label: string; m: Money; muted?: boolean }) {
  return (
    <div className={`px-3 py-1.5 ${muted ? 'opacity-60' : ''}`}>
      <div className="text-[10px] uppercase tracking-wide text-fg-3">{label}</div>
      <div className="text-sm font-semibold text-fg tabular-nums">{money(m.price)}</div>
    </div>
  );
}

export function TotalsStrip({ result }: { result: EstimateResult }) {
  const t = result.totals;
  return (
    <div className="sticky top-0 z-20 flex flex-wrap items-center gap-x-1 bg-surface-2/95 backdrop-blur border border-border rounded-xl mb-4 divide-x divide-border">
      <Tile label="Equipment" m={t.equipment} />
      <Tile label="Labor" m={t.labor} />
      <Tile label="Calculated" m={t.calculated} />
      <Tile label="Travel" m={t.travel} />
      <Tile label="Project labor" m={t.projectLabor} />
      <Tile label="Warranty" m={t.warranty} />
      {t.optional.price > 0 && <Tile label="Optional (not in total)" m={t.optional} muted />}
      <div className="ml-auto flex items-center gap-4 px-4 py-1.5">
        <div className="text-right">
          <div className="text-[10px] uppercase tracking-wide text-fg-3">Cost</div>
          <div className="text-sm tabular-nums text-fg-2">{money(t.total.cost)}</div>
        </div>
        <div className="text-right">
          <div className="text-[10px] uppercase tracking-wide text-fg-3">Margin</div>
          <div className="text-sm tabular-nums text-fg-2">{pct(marginPct(t.total))}</div>
        </div>
        <div className="text-right">
          <div className="text-[10px] uppercase tracking-wide text-fg-3">Hours</div>
          <div className="text-sm tabular-nums text-fg-2">{t.hours.toFixed(2)}</div>
        </div>
        <div className="text-right">
          <div className="text-[10px] uppercase tracking-wide text-orange font-semibold">Total</div>
          <div className="text-base font-bold tabular-nums text-accent">{money(t.total.price)}</div>
        </div>
      </div>
    </div>
  );
}
