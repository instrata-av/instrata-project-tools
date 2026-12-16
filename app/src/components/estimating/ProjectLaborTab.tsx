// Project Labor tab (spec §3.6): lines in Labor and Services.
//   * Engineering, Mobilization, Training: hours × the estimate's rate, with the
//     bid pipeline's tiers as tips (Engineering/Mobilization suggested from the
//     equipment + item labor value, per the anti-circularity rule).
//   * Equipment Rental, Subcontractor and others (Permits…): fixed cost + margin,
//     with an optional quote file. Their D-Tools model names match what the
//     Gross Margin Form keys on.
import { useMemo, useState } from 'react';
import { ExternalLink, FileUp, Loader2, Plus, Trash2 } from 'lucide-react';
import {
  COMPANY, estDelete, estInsert, estUpdate, quoteFileUrl, QUOTE_ACCEPT, removeQuoteFile, uploadQuoteFile, type EstItem,
} from '../../lib/estimating/data';
import { marginPct, priceFromMargin, round4 } from '../../lib/estimating/calc';
import { money, pct } from '../../lib/estimating/format';
import { engineeringTier, ENGINEERING_GUIDE, TRAINING_GUIDE } from '../../lib/estimating/laborGuides';
import { DurationInput, GuideTip, NumCell, TextCell } from './shared';
import { useEstimate } from './useEstimate';

const FIXED_PRESETS = ['Equipment Rental', 'Subcontractor', 'Permits'];

export function ProjectLaborTab() {
  const { projectId, estimate, data, setData, result, canEdit, setError } = useEstimate();
  const ro = !canEdit;
  const rates = estimate.rates?.labor ?? {};
  const ls = data.locations.find((l) => l.kind === 'labor_services');
  const lines = useMemo(() => data.items.filter((i) => i.role === 'project_labor').sort((a, b) => a.sortOrder - b.sortOrder), [data.items]);
  const rated = lines.filter((i) => i.laborType && rates[i.laborType]);
  const fixed = lines.filter((i) => !(i.laborType && rates[i.laborType]));
  const [busy, setBusy] = useState<string | null>(null);
  const defaultMargin = estimate.rates?.calc.defaultMarginPct ?? 30;

  // Tier value: equipment + item labor, before project-level adders.
  const tierValue = result.totals.equipment.price + [...result.locations.values()].reduce((s, l) => s + l.itemLabor.price, 0);
  const tier = engineeringTier(tierValue);
  const leafRooms = data.locations.filter((l) => l.kind === 'room' && !data.locations.some((c) => c.parentId === l.id)).length;

  const replace = (saved: EstItem) => setData((d) => ({ ...d, items: d.items.map((x) => (x.id === saved.id ? saved : x)) }));
  const save = async (item: EstItem, patch: Partial<EstItem>) => {
    replace({ ...item, ...patch });
    try { replace(await estUpdate<EstItem>('est_items', item.id, patch as Record<string, unknown>)); } catch (e) { replace(item); setError(e instanceof Error ? e.message : String(e)); }
  };
  const add = async (model: string) => {
    if (!ls) return;
    try {
      const [row] = await estInsert<EstItem>('est_items', {
        estimateId: estimate.id, locationId: ls.id, role: 'project_labor', dtoolsTypeId: 2, manufacturer: COMPANY, model,
        qty: 1, unitCost: null, unitPrice: null, sortOrder: Math.max(10, ...lines.map((l) => l.sortOrder)) + 1,
      });
      setData((d) => ({ ...d, items: [...d.items, row] }));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const remove = async (item: EstItem) => {
    if (!window.confirm(`Delete ${item.model}?`)) return;
    try {
      await estDelete('est_items', item.id);
      if (item.attachmentPath) await removeQuoteFile(item.attachmentPath);
      setData((d) => ({ ...d, items: d.items.filter((x) => x.id !== item.id) }));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const setCost = (item: EstItem, cost: number | null) => {
    const m = item.unitCost !== null && item.unitPrice !== null ? marginPct({ cost: item.unitCost, price: item.unitPrice }) : null;
    const price = cost === null ? item.unitPrice : priceFromMargin(cost, m ?? defaultMargin);
    void save(item, { unitCost: cost, unitPrice: price === null ? null : round4(price) });
  };
  const upload = async (item: EstItem, file: File | undefined) => {
    if (!file) return;
    setBusy(item.id);
    try {
      const { path, name } = await uploadQuoteFile(projectId, item.id, file);
      if (item.attachmentPath) await removeQuoteFile(item.attachmentPath);
      await save(item, { attachmentPath: path, attachmentName: name });
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  };
  const open = async (path: string) => {
    const w = window.open('about:blank', '_blank');
    try { const url = await quoteFileUrl(path); if (w) { w.opener = null; w.location.href = url; } } catch (e) { w?.close(); setError(e instanceof Error ? e.message : String(e)); }
  };

  return (
    <div className="space-y-5">
      <section className="bg-surface-2 border border-border rounded-xl overflow-hidden">
        <div className="px-4 py-2 border-b border-border bg-surface flex items-center gap-2">
          <span className="text-sm font-semibold text-accent">Engineering, mobilization and training</span>
          <GuideTip guides={[ENGINEERING_GUIDE, TRAINING_GUIDE]} label="Project labor guidelines" />
          <span className="ml-auto text-[11px] text-fg-2">
            Tier value {money(tierValue)} (equipment + item labor){tier ? ` → ${tier.label}: ${tier.hours} h suggested` : tierValue > 5_000_000 ? ' → over $5M: escalate' : ''}
          </span>
        </div>
        <table className="w-full text-xs">
          <tbody>
            {rated.map((row) => {
              const rate = rates[row.laborType!];
              const ext = result.items.get(row.id)?.ext;
              const suggest = row.laborType === 'Engineering' || row.laborType === 'Mobilization' ? tier?.hours : undefined;
              return (
                <tr key={row.id} className="border-b border-border/60 last:border-0">
                  <td className="px-4 py-1.5 w-44 font-medium text-fg">{row.laborType}</td>
                  <td className="px-2 py-1.5 w-28"><DurationInput hours={row.qty} disabled={ro} className="w-24" onCommit={(h) => void save(row, { qty: h })} /></td>
                  <td className="px-2 py-1.5 text-fg-3 tabular-nums">× {money(rate.price)}/h</td>
                  <td className="px-2 py-1.5 text-[11px] text-fg-3">
                    {suggest !== undefined && row.qty !== suggest && !ro && (
                      <button className="text-accent hover:underline" onClick={() => void save(row, { qty: suggest })}>Use {suggest} h</button>
                    )}
                    {row.laborType === 'Training' && <span>{leafRooms} location{leafRooms === 1 ? '' : 's'}: 2, 4 or 8 h by room types</span>}
                  </td>
                  <td className="px-4 py-1.5 text-right tabular-nums text-fg w-32">{money(ext?.price ?? 0)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section className="bg-surface-2 border border-border rounded-xl overflow-hidden">
        <div className="px-4 py-2 border-b border-border bg-surface flex items-center gap-2">
          <span className="text-sm font-semibold text-accent">Equipment rental, subcontractors and other costs</span>
          <span className="ml-auto text-[11px] text-fg-2">Fixed cost and margin. Attach the rental or sub quote if you have one.</span>
        </div>
        {fixed.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs min-w-[900px]">
              <thead className="text-[10px] uppercase tracking-wide text-fg-3">
                <tr className="border-b border-border">
                  <th className="text-left px-4 py-1.5 w-44">Item</th><th className="text-left px-2 py-1.5">Description</th>
                  <th className="text-right px-2 py-1.5 w-24">Cost</th><th className="text-right px-2 py-1.5 w-20">Margin</th>
                  <th className="text-right px-2 py-1.5 w-24">Price</th><th className="text-left px-2 py-1.5">Quote</th><th />
                </tr>
              </thead>
              <tbody>
                {fixed.map((row) => {
                  const m = row.unitCost !== null && row.unitPrice !== null ? marginPct({ cost: row.unitCost, price: row.unitPrice }) : null;
                  return (
                    <tr key={row.id} className="border-b border-border/60 last:border-0">
                      <td className="px-4 py-1"><TextCell value={row.model} disabled={ro} invalid={!row.model.trim()} onCommit={(v) => void save(row, { model: v.trim() })} /></td>
                      <td className="px-2 py-1"><TextCell value={row.description} disabled={ro} placeholder="What it covers" onCommit={(v) => void save(row, { description: v })} /></td>
                      <td className="px-2 py-1"><NumCell value={row.unitCost} disabled={ro} invalid={row.unitCost === null} onCommit={(v) => setCost(row, v)} /></td>
                      <td className="px-2 py-1"><NumCell value={m} suffix="%" disabled={ro || row.unitCost === null} min={-1000}
                        onCommit={(v) => { if (v === null || row.unitCost === null) return; const p = priceFromMargin(row.unitCost, v); if (p !== null) void save(row, { unitPrice: round4(p) }); }} /></td>
                      <td className="px-2 py-1"><NumCell value={row.unitPrice} disabled={ro} onCommit={(v) => void save(row, { unitPrice: v === null ? null : round4(v) })} /></td>
                      <td className="px-2 py-1 whitespace-nowrap">
                        {row.attachmentPath ? (
                          <button className="text-[11px] text-accent hover:underline flex items-center gap-1" onClick={() => void open(row.attachmentPath!)}><ExternalLink size={11} /> {row.attachmentName ?? 'Quote'}</button>
                        ) : !ro ? (
                          <label className={`text-[11px] text-fg-2 hover:text-accent flex items-center gap-1 ${busy === row.id ? 'opacity-50 pointer-events-none' : 'cursor-pointer'}`}>
                            {busy === row.id ? <Loader2 size={11} className="animate-spin" /> : <FileUp size={11} />} Attach quote
                            <input type="file" accept={QUOTE_ACCEPT} className="hidden" onChange={(e) => { void upload(row, e.target.files?.[0]); e.target.value = ''; }} />
                          </label>
                        ) : null}
                      </td>
                      <td className="px-3 py-1 text-right">{!ro && <button className="text-fg-3 hover:text-status-danger-fg" title="Delete" onClick={() => void remove(row)}><Trash2 size={12} /></button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {!ro && (
          <div className="flex flex-wrap items-center gap-2 px-4 py-2">
            {FIXED_PRESETS.map((p) => (
              <button key={p} className="btn-secondary text-xs py-1 px-2.5" onClick={() => void add(p)}><Plus size={12} /> {p}</button>
            ))}
            <button className="text-xs text-fg-2 hover:text-accent flex items-center gap-1" onClick={() => void add('')}><Plus size={12} /> Other</button>
          </div>
        )}
      </section>

      <div className="text-right text-xs text-fg-2 tabular-nums">
        Project labor total {money(result.totals.projectLabor.price)} · cost {money(result.totals.projectLabor.cost)} · margin {pct(marginPct(result.totals.projectLabor))}
      </div>
    </div>
  );
}
