// Warranty tab (spec §3.7).
//   * Workmanship warranty: always included, built into the final price, $0.
//   * Premier Protect: on by default; cost 5.75% and price 19.17% of the total
//     equipment price (the equipment-only base, D-6). It can be switched off,
//     which needs manager approval (D-8).
import { ShieldCheck, ShieldOff } from 'lucide-react';
import { estUpdate, type EstItem } from '../../lib/estimating/data';
import { marginPct } from '../../lib/estimating/calc';
import { money, pct } from '../../lib/estimating/format';
import { useEstimate } from './useEstimate';

export function WarrantyTab() {
  const { estimate, data, setData, result, canEdit, setError } = useEstimate();
  const ro = !canEdit;
  const protect = data.items.find((i) => i.role === 'warranty_protect');
  const workmanship = data.items.find((i) => i.role === 'warranty_workmanship');
  const rule = protect?.calc ?? estimate.rates?.calc.protect;
  const value = protect ? result.calcValues.get(protect.id) ?? { cost: 0, price: 0 } : { cost: 0, price: 0 };

  const setIncluded = async (item: EstItem, included: boolean) => {
    setData((d) => ({ ...d, items: d.items.map((x) => (x.id === item.id ? { ...x, included } : x)) }));
    try {
      const saved = await estUpdate<EstItem>('est_items', item.id, { included });
      setData((d) => ({ ...d, items: d.items.map((x) => (x.id === saved.id ? saved : x)) }));
    } catch (e) {
      setData((d) => ({ ...d, items: d.items.map((x) => (x.id === item.id ? item : x)) }));
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="grid md:grid-cols-2 gap-4 max-w-5xl">
      <div className="bg-surface-2 border border-border rounded-xl p-5">
        <div className="flex items-center gap-2 mb-2">
          <ShieldCheck size={18} className="text-status-success-fg" />
          <h3 className="text-sm font-semibold text-accent m-0">{workmanship?.model ?? 'Workmanship Warranty'}</h3>
          <span className="ml-auto text-[11px] font-semibold px-2 py-0.5 rounded bg-status-success-bg text-status-success-fg">Always included</span>
        </div>
        <p className="text-xs text-fg-2 m-0">Instrata's workmanship warranty is part of every estimate. It's built into the final price and carries no separate cost.</p>
        <div className="mt-3 text-sm tabular-nums text-fg">{money(0)}</div>
      </div>

      {protect && rule && (
        <div className={`bg-surface-2 border rounded-xl p-5 ${protect.included ? 'border-border' : 'border-amber-400'}`}>
          <div className="flex items-center gap-2 mb-2">
            {protect.included ? <ShieldCheck size={18} className="text-accent" /> : <ShieldOff size={18} className="text-amber-600" />}
            <h3 className="text-sm font-semibold text-accent m-0">{protect.model}</h3>
            <label className="ml-auto flex items-center gap-2 text-xs text-fg-2">
              <input type="checkbox" className="accent-orange" checked={protect.included} disabled={ro}
                onChange={(e) => void setIncluded(protect, e.target.checked)} />
              Included
            </label>
          </div>
          <p className="text-xs text-fg-2 m-0">
            Calculated on the total equipment price ({money(result.protectBase)}): cost {rule.costPct}%, price {rule.pricePct}%.
            OFE, optional and excluded lines are left out.
          </p>
          <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
            <div><div className="text-[10px] uppercase text-fg-3">Cost</div><div className="tabular-nums text-fg">{money(value.cost)}</div></div>
            <div><div className="text-[10px] uppercase text-fg-3">Price</div><div className="tabular-nums font-semibold text-fg">{money(value.price)}</div></div>
            <div><div className="text-[10px] uppercase text-fg-3">Margin</div><div className="tabular-nums text-fg">{pct(marginPct(value))}</div></div>
          </div>
          {!protect.included && (
            <p className="mt-3 mb-0 text-xs text-amber-700 font-medium">Not included: a manager must approve leaving Premier Protect off before this goes to the client.</p>
          )}
        </div>
      )}
    </div>
  );
}
