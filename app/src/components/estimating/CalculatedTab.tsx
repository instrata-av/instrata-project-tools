// Calculated Items tab (spec §3.4): Misc and S&H on every location, seeded
// from the defaults (Misc 5% of equipment cost at 30% margin; S&H 5% / 6.5% of
// equipment price). Defaults pass auto-review; a changed calculation needs
// manager approval. Bases are equipment and custom lines only, leaving out
// OFE, Optional and Exclude-from-calcs (D-6).
import { useMemo } from 'react';
import { RotateCcw } from 'lucide-react';
import { estUpdate, type EstItem } from '../../lib/estimating/data';
import { isCalcModified, marginPct, type CalcRule } from '../../lib/estimating/calc';
import { money, pct } from '../../lib/estimating/format';
import { buildTree, flattenTree, locationPath } from '../../lib/estimating/tree';
import { NumCell } from './shared';
import { useEstimate } from './useEstimate';

export function CalculatedTab() {
  const { estimate, data, setData, result, canEdit, setError } = useEstimate();
  const ro = !canEdit;
  const defaults = estimate.rates?.calc;
  const byId = useMemo(() => new Map(data.locations.map((l) => [l.id, l])), [data.locations]);
  const rooms = useMemo(() => flattenTree(buildTree(data.locations)), [data.locations]);

  const saveRule = async (item: EstItem, calc: CalcRule) => {
    setData((d) => ({ ...d, items: d.items.map((x) => (x.id === item.id ? { ...x, calc } : x)) }));
    try {
      const saved = await estUpdate<EstItem>('est_items', item.id, { calc });
      setData((d) => ({ ...d, items: d.items.map((x) => (x.id === saved.id ? saved : x)) }));
    } catch (e) {
      setData((d) => ({ ...d, items: d.items.map((x) => (x.id === item.id ? item : x)) }));
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  if (!defaults) return null;
  const rows = rooms.flatMap(({ loc }) => data.items.filter((i) => i.locationId === loc.id && (i.role === 'calc_misc' || i.role === 'calc_sh'))
    .sort((a, b) => (a.role === 'calc_misc' ? -1 : 1) - (b.role === 'calc_misc' ? -1 : 1)));
  const modified = rows.filter((i) => isCalcModified(i.role, i.calc, defaults)).length;

  return (
    <div className="space-y-3">
      <div className="text-xs text-fg-2 flex flex-wrap gap-x-4 gap-y-1">
        <span><b>Misc</b> (hardware, cables, connectors): cost {defaults.misc.costPct}% of the location's equipment cost, {defaults.misc.marginPct}% margin.</span>
        <span><b>S&amp;H</b>: cost {defaults.sh.costPct}%, price {defaults.sh.pricePct}% of the location's equipment price.</span>
        {modified > 0 && <span className="text-amber-700 font-medium">{modified} changed calculation{modified === 1 ? '' : 's'}: needs manager approval.</span>}
      </div>
      <div className="bg-surface-2 border border-border rounded-xl overflow-x-auto">
        <table className="w-full text-xs min-w-[980px]">
          <thead className="text-[10px] uppercase tracking-wide text-fg-3 bg-surface">
            <tr className="border-b border-border">
              <th className="text-left px-4 py-2">Location</th>
              <th className="text-left px-2 py-2">Item</th>
              <th className="text-right px-2 py-2">Base</th>
              <th className="text-right px-2 py-2 w-24">Cost %</th>
              <th className="text-right px-2 py-2 w-24">Margin / price %</th>
              <th className="text-right px-2 py-2">Cost</th>
              <th className="text-right px-2 py-2">Price</th>
              <th className="text-right px-2 py-2">Margin</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {rows.map((item) => {
              const loc = byId.get(item.locationId)!;
              const lr = result.locations.get(item.locationId);
              const isMisc = item.role === 'calc_misc';
              const rule: CalcRule = item.calc ?? (isMisc ? defaults.misc : defaults.sh);
              const m = result.calcValues.get(item.id) ?? { cost: 0, price: 0 };
              const changed = isCalcModified(item.role, item.calc, defaults);
              return (
                <tr key={item.id} className={`border-b border-border/60 ${changed ? 'bg-amber-50/50' : ''}`}>
                  <td className="px-4 py-1.5 text-fg">{isMisc ? locationPath(loc, byId) : ''}</td>
                  <td className="px-2 py-1.5 font-medium text-fg">{isMisc ? 'Misc' : 'S&H'}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums text-fg-2" title={isMisc ? 'Equipment cost' : 'Equipment price'}>
                    {money(isMisc ? lr?.equipBase.cost : lr?.equipBase.price)} <span className="text-fg-3">{isMisc ? 'cost' : 'price'}</span>
                  </td>
                  <td className="px-2 py-1"><NumCell value={rule.costPct} suffix="%" disabled={ro} onCommit={(v) => v !== null && void saveRule(item, { ...rule, costPct: v })} /></td>
                  <td className="px-2 py-1">
                    {isMisc
                      ? <NumCell value={rule.marginPct ?? 0} suffix="%" disabled={ro} min={0} onCommit={(v) => v !== null && v < 100 && void saveRule(item, { costPct: rule.costPct, marginPct: v })} />
                      : <NumCell value={rule.pricePct ?? 0} suffix="%" disabled={ro} onCommit={(v) => v !== null && void saveRule(item, { costPct: rule.costPct, pricePct: v })} />}
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{money(m.cost)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums font-medium text-fg">{money(m.price)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums text-fg-2">{pct(marginPct(m))}</td>
                  <td className="px-3 py-1.5 text-right whitespace-nowrap">
                    {changed && <span className="text-[10px] font-semibold text-amber-700 mr-2">Needs approval</span>}
                    {changed && !ro && (
                      <button className="text-fg-3 hover:text-accent" title="Back to the default" onClick={() => void saveRule(item, isMisc ? defaults.misc : defaults.sh)}>
                        <RotateCcw size={12} />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && <tr><td colSpan={9} className="px-4 py-3 text-fg-3">No locations with calculated items yet.</td></tr>}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              <tr className="bg-surface font-semibold">
                <td className="px-4 py-2" colSpan={5}>Total calculated items</td>
                <td className="px-2 py-2 text-right tabular-nums">{money(result.totals.calculated.cost)}</td>
                <td className="px-2 py-2 text-right tabular-nums">{money(result.totals.calculated.price)}</td>
                <td className="px-2 py-2 text-right tabular-nums">{pct(marginPct(result.totals.calculated))}</td>
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
