// Labor tab (spec §3.2).
//   A. Item labor: every equipment line gets one or more labor entries (type,
//      summary, time per unit in hours or minutes), or an explicit "No labor".
//   B. Location labor: Bench, Cabling, Commissioning and Programming per
//      location, with a show/hide equipment summary to decide from.
// The ⓘ tips show the bid pipeline's labor guidelines. Rates come from the
// estimate (seeded from the region; editable in the Labor rates panel, where
// any change needs manager approval, D-9).
import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Plus, RotateCcw, SlidersHorizontal, Trash2 } from 'lucide-react';
import { estDelete, estInsert, estUpdate, LOCATION_LABOR_TYPES, type EstItem, type EstItemLabor } from '../../lib/estimating/data';
import { money } from '../../lib/estimating/format';
import { INSTALL_GUIDE, LOCATION_LABOR_GUIDES, PROGRAMMING_GUIDE, BENCH_GUIDE, CABLING_GUIDE, COMMISSIONING_GUIDE } from '../../lib/estimating/laborGuides';
import { buildTree, flattenTree, locationPath } from '../../lib/estimating/tree';
import { roomMultiplier, type LaborRate } from '../../lib/estimating/calc';
import { DurationInput, Flag, GuideTip, NumCell, TextCell } from './shared';
import { useEstimate } from './useEstimate';

const isProduct = (i: EstItem) => i.role === 'equipment' || i.role === 'custom';
/** Labor types offered on an item (travel hours is quoted on the Travel tab). */
const itemLaborTypes = (labor: Record<string, LaborRate>) => Object.keys(labor).filter((t) => t !== 'Travel Hours');

export function LaborTab() {
  const { estimate, data, setData, result, canEdit, setError } = useEstimate();
  const ro = !canEdit;
  const rates = estimate.rates?.labor ?? {};
  const adj = 1 + (estimate.rates?.laborAdjustmentPct ?? 0) / 100;
  const byId = useMemo(() => new Map(data.locations.map((l) => [l.id, l])), [data.locations]);
  const rooms = useMemo(() => flattenTree(buildTree(data.locations)), [data.locations]);
  const laborByItem = useMemo(() => {
    const m = new Map<string, EstItemLabor[]>();
    for (const l of data.labor) m.set(l.itemId, [...(m.get(l.itemId) ?? []), l]);
    for (const v of m.values()) v.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
    return m;
  }, [data.labor]);
  const [openSummary, setOpenSummary] = useState<Set<string>>(new Set());
  const [showRates, setShowRates] = useState(false);

  const run = async (fn: () => Promise<void>) => { try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } };

  const addLabor = (item: EstItem) => run(async () => {
    const used = new Set((laborByItem.get(item.id) ?? []).map((l) => l.laborType));
    const type = ['Install', ...itemLaborTypes(rates)].find((t) => !used.has(t)) ?? 'Install';
    const sortOrder = (laborByItem.get(item.id)?.length ?? 0);
    const [row] = await estInsert<EstItemLabor>('est_item_labor', { itemId: item.id, laborType: type, hoursPerUnit: 0, summary: '', sortOrder });
    let items = data.items;
    if (item.noLabor) {
      const saved = await estUpdate<EstItem>('est_items', item.id, { noLabor: false });
      items = items.map((i) => (i.id === saved.id ? saved : i));
    }
    setData((d) => ({ ...d, items, labor: [...d.labor, row] }));
  });
  const patchLabor = (l: EstItemLabor, patch: Partial<EstItemLabor>) => run(async () => {
    setData((d) => ({ ...d, labor: d.labor.map((x) => (x.id === l.id ? { ...x, ...patch } : x)) }));
    const saved = await estUpdate<EstItemLabor>('est_item_labor', l.id, patch as Record<string, unknown>);
    setData((d) => ({ ...d, labor: d.labor.map((x) => (x.id === saved.id ? saved : x)) }));
  });
  const removeLabor = (l: EstItemLabor) => run(async () => {
    await estDelete('est_item_labor', l.id);
    setData((d) => ({ ...d, labor: d.labor.filter((x) => x.id !== l.id) }));
  });
  const patchItem = (item: EstItem, patch: Partial<EstItem>) => run(async () => {
    setData((d) => ({ ...d, items: d.items.map((x) => (x.id === item.id ? { ...x, ...patch } : x)) }));
    const saved = await estUpdate<EstItem>('est_items', item.id, patch as Record<string, unknown>);
    setData((d) => ({ ...d, items: d.items.map((x) => (x.id === saved.id ? saved : x)) }));
  });

  const missing = data.items.filter((i) => isProduct(i) && !i.noLabor && !(laborByItem.get(i.id)?.length)).length;
  const editedRates = Object.values(rates).filter((r) => r.seedCost !== undefined && (r.cost !== r.seedCost || r.price !== r.seedPrice)).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-secondary text-xs py-1.5 px-3" onClick={() => setShowRates((s) => !s)}>
          <SlidersHorizontal size={12} /> Labor rates · {estimate.businessUnit ?? '—'}
          {editedRates > 0 && <span className="ml-1 text-[10px] font-semibold text-amber-700">{editedRates} changed</span>}
        </button>
        <span className="text-xs text-fg-2">
          {missing > 0 ? <span className="text-status-danger-fg">{missing} equipment line{missing === 1 ? '' : 's'} with no labor quoted</span> : 'Every equipment line has labor quoted.'}
          {(estimate.rates?.laborAdjustmentPct ?? 0) > 0 && <span className="ml-2 text-fg-3">Hours include the region's {estimate.rates?.laborAdjustmentPct}% labor adjustment.</span>}
        </span>
      </div>
      {showRates && <RatesPanel />}

      {/* ── A. Item labor ─────────────────────────────────────────────── */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-accent m-0 flex items-center gap-2">
          Item labor <GuideTip guides={[INSTALL_GUIDE]} label="Install labor guidelines" />
        </h2>
        <p className="text-xs text-fg-2 m-0">Give every line a labor type, a short summary and its time per unit (hours or minutes: 1.5, 1h 30m, 90m). A line can carry several labor types. Time is per unit and multiplies by quantity (and Typical of N).</p>
        {rooms.map(({ loc, depth }) => {
          const lines = data.items.filter((i) => i.locationId === loc.id && isProduct(i)).sort((a, b) => a.sortOrder - b.sortOrder);
          if (lines.length === 0) return null;
          return (
            <div key={loc.id} className="bg-surface-2 border border-border rounded-xl overflow-hidden" style={{ marginLeft: depth * 12 }}>
              <div className="px-4 py-2 border-b border-border bg-surface text-sm font-semibold text-accent flex items-center gap-2">
                {locationPath(loc, byId)}
                {roomMultiplier(loc.id, byId) > 1 && <span className="text-[11px] font-semibold px-1.5 py-px rounded bg-orange/15 text-orange">Typical × {roomMultiplier(loc.id, byId)}</span>}
                <span className="ml-auto text-xs font-normal text-fg-2 tabular-nums">
                  {(result.locations.get(loc.id)?.itemLaborHours ?? 0).toFixed(2)} h · {money(result.locations.get(loc.id)?.itemLabor.price)}
                </span>
              </div>
              <div className="divide-y divide-border/60">
                {lines.map((item) => {
                  const entries = laborByItem.get(item.id) ?? [];
                  const r = result.items.get(item.id);
                  const none = entries.length === 0;
                  return (
                    <div key={item.id} className={`px-4 py-2 grid grid-cols-1 lg:grid-cols-[260px_1fr] gap-x-4 gap-y-2 ${none && !item.noLabor ? 'bg-status-danger-bg/40' : ''}`}>
                      <div className="text-xs">
                        <div className="font-semibold text-fg truncate" title={`${item.manufacturer} ${item.model}`}>{item.manufacturer} {item.model}</div>
                        <div className="text-fg-3 truncate">{item.description}</div>
                        <div className="text-fg-2 tabular-nums mt-0.5">
                          Qty {+item.qty.toFixed(2)}{r && r.multiplier > 1 ? ` × ${r.multiplier} = ${+r.totalQty.toFixed(2)}` : ''}
                          {r && r.laborHours > 0 && <> · {r.laborHours.toFixed(2)} h · {money(r.labor.price)}</>}
                        </div>
                      </div>
                      <div className="space-y-1">
                        {entries.map((l) => (
                          <div key={l.id} className="flex items-center gap-2">
                            <select className="input-sm w-36" value={l.laborType} disabled={ro} onChange={(e) => void patchLabor(l, { laborType: e.target.value })}>
                              {[...new Set([l.laborType, ...itemLaborTypes(rates)])].map((t) => <option key={t} value={t}>{t}</option>)}
                            </select>
                            <TextCell value={l.summary} placeholder="Labor summary (what the time covers)" disabled={ro} className="flex-1"
                              onCommit={(v) => void patchLabor(l, { summary: v })} />
                            <DurationInput hours={l.hoursPerUnit} disabled={ro} className="w-24" onCommit={(h) => void patchLabor(l, { hoursPerUnit: h })} />
                            <span className="text-[11px] text-fg-3 w-28 tabular-nums">per unit{r && r.totalQty !== 1 ? ` · ${(l.hoursPerUnit * r.totalQty * adj).toFixed(2)} h` : ''}</span>
                            {!ro && <button className="text-fg-3 hover:text-status-danger-fg" title="Remove" onClick={() => void removeLabor(l)}><Trash2 size={12} /></button>}
                          </div>
                        ))}
                        <div className="flex items-center gap-3">
                          {!ro && (
                            <button className="text-[11px] text-accent hover:underline flex items-center gap-1" onClick={() => void addLabor(item)}>
                              <Plus size={11} /> {none ? 'Quote labor' : 'Add labor type'}
                            </button>
                          )}
                          {none && (
                            <label className="flex items-center gap-1.5 text-[11px] text-fg-2">
                              <Flag checked={item.noLabor} disabled={ro} title="This line needs no labor (e.g. an accessory installed with its device)"
                                onChange={(v) => void patchItem(item, { noLabor: v })} />
                              No labor needed
                            </label>
                          )}
                          {none && !item.noLabor && <span className="text-[11px] text-status-danger-fg">No labor quoted</span>}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
        {!data.items.some(isProduct) && <p className="text-sm text-fg-3">No equipment yet. Add lines on the Equipment tab.</p>}
      </section>

      {/* ── B. Location labor ─────────────────────────────────────────── */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-accent m-0 flex items-center gap-2">
          Location labor <GuideTip guides={[BENCH_GUIDE, CABLING_GUIDE, COMMISSIONING_GUIDE, PROGRAMMING_GUIDE]} label="Location labor guidelines" />
        </h2>
        <p className="text-xs text-fg-2 m-0">Bench testing, cabling, commissioning and programming for each location. Time is per room in a Typical of N. A row left at 0 means evaluated, none needed.</p>
        {rooms.map(({ loc, depth }) => {
          const rows = data.items.filter((i) => i.locationId === loc.id && i.role === 'location_labor');
          if (rows.length === 0) return null;
          const ordered = [...rows].sort((a, b) => LOCATION_LABOR_TYPES.indexOf(a.laborType as never) - LOCATION_LABOR_TYPES.indexOf(b.laborType as never));
          const equipment = data.items.filter((i) => i.locationId === loc.id && isProduct(i));
          const open = openSummary.has(loc.id);
          const lr = result.locations.get(loc.id);
          return (
            <div key={loc.id} className="bg-surface-2 border border-border rounded-xl overflow-hidden" style={{ marginLeft: depth * 12 }}>
              <div className="px-4 py-2 border-b border-border bg-surface flex items-center gap-2">
                <span className="text-sm font-semibold text-accent">{locationPath(loc, byId)}</span>
                {roomMultiplier(loc.id, byId) > 1 && <span className="text-[11px] font-semibold px-1.5 py-px rounded bg-orange/15 text-orange">Typical × {roomMultiplier(loc.id, byId)} · time per room</span>}
                <button className="text-[11px] text-fg-2 hover:text-accent flex items-center gap-0.5 ml-2"
                  onClick={() => setOpenSummary((s) => { const n = new Set(s); if (n.has(loc.id)) n.delete(loc.id); else n.add(loc.id); return n; })}>
                  {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {open ? 'Hide' : 'Show'} equipment ({equipment.length})
                </button>
                <span className="ml-auto text-xs text-fg-2 tabular-nums">{(lr?.locationLaborHours ?? 0).toFixed(2)} h · {money(lr?.locationLabor.price)}</span>
              </div>
              {open && (
                <div className="px-4 py-2 border-b border-border bg-surface/50 text-[11px] text-fg-2 grid grid-cols-2 gap-x-6 gap-y-0.5">
                  {equipment.length === 0 && <span className="text-fg-3">No equipment in this location.</span>}
                  {equipment.map((e) => (
                    <span key={e.id} className="truncate"><b className="tabular-nums">{+e.qty.toFixed(2)}×</b> {e.manufacturer} {e.model}{e.description ? ` · ${e.description}` : ''}</span>
                  ))}
                </div>
              )}
              <table className="w-full text-xs">
                <tbody>
                  {ordered.map((row) => {
                    const rate = rates[row.laborType ?? ''];
                    const ext = result.items.get(row.id)?.ext;
                    const guide = LOCATION_LABOR_GUIDES[row.laborType ?? ''];
                    return (
                      <tr key={row.id} className="border-b border-border/60 last:border-0">
                        <td className="px-4 py-1.5 w-48 font-medium text-fg">
                          <span className="mr-1.5">{row.laborType}</span>{guide && <GuideTip guides={[guide]} label={`${row.laborType} guidelines`} />}
                        </td>
                        <td className="px-2 py-1.5 w-28"><DurationInput hours={row.qty} disabled={ro} className="w-24" onCommit={(h) => void patchItem(row, { qty: h })} /></td>
                        <td className="px-2 py-1.5 text-fg-3 tabular-nums">{rate ? `× ${money(rate.price)}/h` : 'No rate for this type'}</td>
                        <td className="px-4 py-1.5 text-right tabular-nums text-fg">{money(ext?.price ?? 0)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          );
        })}
      </section>
    </div>
  );
}

/** The estimate's labor rates, seeded from the region; any change needs manager approval (D-9). */
function RatesPanel() {
  const { estimate, canEdit, patchEstimate } = useEstimate();
  const ro = !canEdit;
  const rates = estimate.rates;
  if (!rates) return null;
  const types = Object.keys(rates.labor);
  const save = (type: string, patch: Partial<LaborRate>) =>
    void patchEstimate({ rates: { ...rates, labor: { ...rates.labor, [type]: { ...rates.labor[type], ...patch } } } });
  const reset = (type: string) => {
    const r = rates.labor[type];
    if (r.seedCost === undefined) return;
    save(type, { cost: r.seedCost, price: r.seedPrice ?? r.price });
  };
  const resetAll = () => void patchEstimate({
    rates: { ...rates, labor: Object.fromEntries(types.map((t) => {
      const r = rates.labor[t];
      return [t, r.seedCost === undefined ? r : { ...r, cost: r.seedCost, price: r.seedPrice ?? r.price }];
    })) },
  });
  const changed = (r: LaborRate) => r.seedCost !== undefined && (r.cost !== r.seedCost || r.price !== r.seedPrice);
  return (
    <div className="bg-surface-2 border border-border rounded-xl p-4 max-w-3xl">
      <div className="flex items-center gap-3 mb-2">
        <span className="text-sm font-semibold text-accent">Labor rates on this estimate</span>
        <span className="text-[11px] text-fg-3">Seeded from {estimate.businessUnit} when the estimate was generated. A changed rate needs manager approval.</span>
        {!ro && types.some((t) => changed(rates.labor[t])) && (
          <button className="ml-auto text-[11px] text-accent hover:underline flex items-center gap-1" onClick={resetAll}><RotateCcw size={11} /> Reset all</button>
        )}
      </div>
      <table className="w-full text-xs">
        <thead className="text-[10px] uppercase tracking-wide text-fg-3">
          <tr><th className="text-left py-1">Labor type</th><th className="text-right py-1 w-28">Cost / h</th><th className="text-right py-1 w-28">Price / h</th><th className="text-right py-1 w-20">Margin</th><th className="text-left py-1 pl-3">Region rate</th><th /></tr>
        </thead>
        <tbody>
          {types.map((t) => {
            const r = rates.labor[t];
            const m = r.price > 0 ? ((r.price - r.cost) / r.price) * 100 : null;
            return (
              <tr key={t} className="border-t border-border/60">
                <td className="py-1 font-medium text-fg">{changed(r) && <span className="inline-block w-1.5 h-1.5 rounded-full bg-orange mr-1.5 align-middle" title="Changed from the region rate: needs manager approval" />}{t}</td>
                <td className="py-1 px-1"><NumCell value={r.cost} disabled={ro} onCommit={(v) => v !== null && save(t, { cost: v })} /></td>
                <td className="py-1 px-1"><NumCell value={r.price} disabled={ro} onCommit={(v) => v !== null && save(t, { price: v })} /></td>
                <td className="py-1 text-right tabular-nums text-fg-2">{m === null ? '—' : `${m.toFixed(1)}%`}</td>
                <td className="py-1 pl-3 text-fg-3 tabular-nums">{r.seedCost !== undefined ? `${money(r.seedCost)} / ${money(r.seedPrice)}` : '—'}</td>
                <td className="py-1 text-right">{!ro && changed(r) && <button className="text-fg-3 hover:text-accent" title="Back to the region rate" onClick={() => reset(t)}><RotateCcw size={11} /></button>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
