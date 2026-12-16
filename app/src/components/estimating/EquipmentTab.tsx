// Equipment tab (spec §3.1): a location-by-location equipment list. Lines come
// from the catalog (inline search on each location) or are custom products,
// which need every pricing field plus a PDF quote or portal screenshot; with
// the file they pass auto-review but need manager approval before going to
// the client. OFE lines are $0 (labor still applies); Exclude from calcs keeps
// a line out of the Misc / S&H / Premier Protect bases; Optional lines are held
// out of the subtotals.
import { useMemo, useState } from 'react';
import {
  AlertTriangle, ExternalLink, FileUp, Loader2, PenLine, Plus, Search, Trash2,
} from 'lucide-react';
import {
  catalogDefaultLabor, estDelete, estInsert, estUpdate, quoteFileUrl, QUOTE_ACCEPT, removeQuoteFile, uploadQuoteFile,
  type EstItem, type EstItemLabor, type EstLocation, type PricedCatalogHit,
} from '../../lib/estimating/data';
import { lineIssues, LINE_ISSUE_LABEL, marginPct, priceFromMargin, roomMultiplier, round4, type LineIssue } from '../../lib/estimating/calc';
import { money, pct } from '../../lib/estimating/format';
import { buildTree, flattenTree, locationPath } from '../../lib/estimating/tree';
import { EstCatalogSearch } from './EstCatalogSearch';
import { useEstimate } from './useEstimate';

const isProduct = (i: EstItem) => i.role === 'equipment' || i.role === 'custom';

// ── Inline cells: local while typing, saved on blur / Enter ──────────────────
function TextCell({ value, onCommit, disabled, placeholder, invalid, className = '' }: {
  value: string; onCommit: (v: string) => void; disabled: boolean; placeholder?: string; invalid?: boolean; className?: string;
}) {
  const [v, setV] = useState(value);
  const [focused, setFocused] = useState(false);
  const shown = focused ? v : value;
  return (
    <input className={`input-sm w-full ${invalid ? 'ring-1 ring-status-danger-fg/60' : ''} ${className}`} value={shown} disabled={disabled} placeholder={placeholder}
      onFocus={() => { setV(value); setFocused(true); }}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => { setFocused(false); if (v !== value) onCommit(v); }}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setV(value); (e.target as HTMLInputElement).blur(); } }} />
  );
}

function NumCell({ value, onCommit, disabled, decimals = 2, invalid, suffix, min = 0 }: {
  value: number | null; onCommit: (v: number | null) => void; disabled: boolean; decimals?: number; invalid?: boolean; suffix?: string; min?: number;
}) {
  const fmt = (n: number | null) => (n === null ? '' : String(Number(n.toFixed(decimals))));
  const [v, setV] = useState(fmt(value));
  const [focused, setFocused] = useState(false);
  return (
    <div className="relative">
      <input className={`input-sm w-full text-right tabular-nums ${suffix ? 'pr-5' : ''} ${invalid ? 'ring-1 ring-status-danger-fg/60' : ''}`}
        inputMode="decimal" value={focused ? v : fmt(value)} disabled={disabled}
        onFocus={() => { setV(fmt(value)); setFocused(true); }}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => {
          setFocused(false);
          const t = v.replace(/[$,%\s]/g, '');
          const n = t === '' ? null : Number(t);
          if (n !== null && (!Number.isFinite(n) || n < min)) return;
          if (n !== value) onCommit(n);
        }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      {suffix && <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] text-fg-3 pointer-events-none">{suffix}</span>}
    </div>
  );
}

function Flag({ checked, onChange, disabled, title }: { checked: boolean; onChange: (v: boolean) => void; disabled: boolean; title: string }) {
  return <input type="checkbox" className="accent-orange" checked={checked} disabled={disabled} title={title} onChange={(e) => onChange(e.target.checked)} />;
}

export function EquipmentTab({ onOpenLabor }: { onOpenLabor?: () => void }) {
  const { projectId, estimate, data, setData, result, canEdit, setError, resyncSeeds } = useEstimate();
  const [adding, setAdding] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const byId = useMemo(() => new Map(data.locations.map((l) => [l.id, l])), [data.locations]);
  const rooms = useMemo(() => flattenTree(buildTree(data.locations)), [data.locations]);
  const laborByItem = useMemo(() => {
    const m = new Map<string, EstItemLabor[]>();
    for (const l of data.labor) m.set(l.itemId, [...(m.get(l.itemId) ?? []), l]);
    return m;
  }, [data.labor]);
  const defaultMargin = estimate.rates?.calc.defaultMarginPct ?? 30;
  const ro = !canEdit;

  const replaceItem = (saved: EstItem) => setData((d) => ({ ...d, items: d.items.map((i) => (i.id === saved.id ? saved : i)) }));

  const save = async (item: EstItem, patch: Partial<EstItem>) => {
    replaceItem({ ...item, ...patch }); // optimistic
    try {
      replaceItem(await estUpdate<EstItem>('est_items', item.id, patch as Record<string, unknown>));
    } catch (e) {
      replaceItem(item);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const nextSort = (locationId: string) =>
    Math.max(0, ...data.items.filter((i) => i.locationId === locationId && isProduct(i)).map((i) => i.sortOrder)) + 1;

  const addFromCatalog = async (loc: EstLocation, hit: PricedCatalogHit) => {
    setAdding(null);
    setBusy(loc.id);
    try {
      const cost = hit.cost;
      const price = hit.unitPrice && hit.unitPrice > 0 ? hit.unitPrice : cost !== null ? priceFromMargin(cost, defaultMargin) : null;
      const [item] = await estInsert<EstItem>('est_items', {
        estimateId: estimate.id, locationId: loc.id, role: 'equipment', dtoolsTypeId: 1, catalogProductId: hit.id,
        manufacturer: hit.manufacturer, model: hit.modelNumber, partNumber: hit.partNumber, description: hit.description,
        qty: 1, unitCost: cost, unitPrice: price === null ? null : round4(price), pricedFrom: hit.pricedFrom, pricedOn: hit.priceDate,
        sortOrder: nextSort(loc.id),
      });
      const defaults = await catalogDefaultLabor(hit.id).catch(() => []);
      const labor = defaults.length
        ? await estInsert<EstItemLabor>('est_item_labor', defaults.map((d, k) => ({ itemId: item.id, laborType: d.laborType, hoursPerUnit: d.hours, summary: '', sortOrder: k })))
        : [];
      const next = { ...data, items: [...data.items, item], labor: [...data.labor, ...labor] };
      setData(next);
      await resyncSeeds(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const addCustom = async (loc: EstLocation, typed: string) => {
    setAdding(null);
    setBusy(loc.id);
    try {
      const [item] = await estInsert<EstItem>('est_items', {
        estimateId: estimate.id, locationId: loc.id, role: 'custom', dtoolsTypeId: 1,
        manufacturer: '', model: typed, qty: 1, unitCost: null, unitPrice: null, sortOrder: nextSort(loc.id),
      });
      const next = { ...data, items: [...data.items, item] };
      setData(next);
      await resyncSeeds(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (item: EstItem) => {
    if (!window.confirm(`Delete ${item.manufacturer} ${item.model}?`)) return;
    try {
      await estDelete('est_items', item.id);
      if (item.attachmentPath) await removeQuoteFile(item.attachmentPath);
      const next = { ...data, items: data.items.filter((i) => i.id !== item.id), labor: data.labor.filter((l) => l.itemId !== item.id) };
      setData(next);
      await resyncSeeds(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const move = async (item: EstItem, locationId: string) => {
    if (locationId === item.locationId) return;
    await save(item, { locationId, sortOrder: nextSort(locationId) });
    await resyncSeeds({ ...data, items: data.items.map((i) => (i.id === item.id ? { ...i, locationId } : i)) });
  };

  const setCost = (item: EstItem, cost: number | null) => {
    // Keep the line's margin when the cost changes.
    const m = marginPct({ cost: item.unitCost ?? 0, price: item.unitPrice ?? 0 });
    const keep = item.unitCost !== null && item.unitPrice !== null && m !== null ? m : defaultMargin;
    const price = cost === null ? item.unitPrice : priceFromMargin(cost, keep);
    void save(item, { unitCost: cost, unitPrice: price === null ? null : round4(price) });
  };
  const setMargin = (item: EstItem, m: number | null) => {
    if (m === null || item.unitCost === null) return;
    const price = priceFromMargin(item.unitCost, m);
    if (price === null) { setError('Margin must be below 100%.'); return; }
    void save(item, { unitPrice: round4(price) });
  };

  const onFile = async (item: EstItem, file: File | undefined) => {
    if (!file) return;
    setBusy(item.id);
    try {
      const { path, name } = await uploadQuoteFile(projectId, item.id, file);
      if (item.attachmentPath) await removeQuoteFile(item.attachmentPath);
      await save(item, { attachmentPath: path, attachmentName: name, approvalStatus: 'pending' });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const openFile = async (path: string) => {
    // Open the tab inside the click (popup blockers refuse a window.open after an await), then point it at the file.
    const w = window.open('about:blank', '_blank');
    try {
      const url = await quoteFileUrl(path);
      if (w) { w.opener = null; w.location.href = url; } else window.location.assign(url);
    } catch (e) {
      w?.close();
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const issuesOf = (i: EstItem): LineIssue[] => lineIssues({
    role: i.role, manufacturer: i.manufacturer, model: i.model, unitCost: i.unitCost, unitPrice: i.unitPrice, pricedFrom: i.pricedFrom,
    pricedOn: i.pricedOn, attachmentPath: i.attachmentPath, isOfe: i.isOfe, noLabor: i.noLabor, laborCount: laborByItem.get(i.id)?.length ?? 0,
  });

  return (
    <div className="space-y-4">
      {rooms.length === 0 && <p className="text-sm text-fg-2">No locations yet. Add one on the Locations tab.</p>}
      {rooms.map(({ loc, depth, hasChildren }) => {
        const lines = data.items.filter((i) => i.locationId === loc.id && isProduct(i)).sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
        // A building or floor with sublocations and no equipment of its own is just a heading.
        if (hasChildren && lines.length === 0 && adding !== loc.id) {
          return (
            <div key={loc.id} className="flex items-center gap-2 pt-1" style={{ marginLeft: depth * 16 }}>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-2 m-0">{locationPath(loc, byId)}</h3>
              {roomMultiplier(loc.id, byId) > 1 && <span className="text-[11px] font-semibold px-1.5 py-px rounded bg-orange/15 text-orange">Typical × {roomMultiplier(loc.id, byId)}</span>}
              {!ro && <button className="ml-auto text-[11px] text-fg-3 hover:text-accent" onClick={() => setAdding(loc.id)} title="Put equipment directly on this level">Add equipment here</button>}
            </div>
          );
        }
        const lr = result.locations.get(loc.id);
        const mult = roomMultiplier(loc.id, byId);
        const issueCount = lines.reduce((s, i) => s + (issuesOf(i).length ? 1 : 0), 0);
        return (
          <section key={loc.id} className="bg-surface-2 border border-border rounded-xl overflow-hidden" style={{ marginLeft: depth * 16 }}>
            <header className="flex flex-wrap items-center gap-3 px-4 py-2.5 border-b border-border bg-surface">
              <h3 className="text-sm font-semibold text-accent m-0">{locationPath(loc, byId)}</h3>
              {mult > 1 && <span className="text-[11px] font-semibold px-1.5 py-px rounded bg-orange/15 text-orange">Typical × {mult} · qty per room</span>}
              {issueCount > 0 && <span className="text-[11px] text-status-danger-fg flex items-center gap-1"><AlertTriangle size={11} /> {issueCount} line{issueCount === 1 ? '' : 's'} need attention</span>}
              <span className="ml-auto text-xs text-fg-2 tabular-nums">
                Equipment {money(lr?.equipment.price)} · cost {money(lr?.equipment.cost)} · margin {pct(lr ? marginPct(lr.equipment) : null)}
                {lr && lr.optional.price > 0 && <span className="ml-2 text-fg-3">+ optional {money(lr.optional.price)}</span>}
              </span>
            </header>
            {lines.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-xs min-w-[1400px]">
                  <thead className="text-[10px] uppercase tracking-wide text-fg-3">
                    <tr className="border-b border-border">
                      <th className="text-left font-semibold px-2 py-1.5 w-[11%]">Manufacturer</th>
                      <th className="text-left font-semibold px-2 py-1.5 w-[12%]">Model</th>
                      <th className="text-left font-semibold px-2 py-1.5 w-[8%]">Part #</th>
                      <th className="text-left font-semibold px-2 py-1.5">Description</th>
                      <th className="text-right font-semibold px-2 py-1.5 w-[64px]">Qty</th>
                      <th className="text-right font-semibold px-2 py-1.5 w-[96px]">Unit cost</th>
                      <th className="text-right font-semibold px-2 py-1.5 w-[76px]">Margin</th>
                      <th className="text-right font-semibold px-2 py-1.5 w-[96px]">Unit price</th>
                      <th className="text-right font-semibold px-2 py-1.5 w-[96px]">Ext. price</th>
                      <th className="text-left font-semibold px-2 py-1.5 w-[9%]">Priced from</th>
                      <th className="text-left font-semibold px-2 py-1.5 w-[118px]">Priced date</th>
                      <th className="text-center font-semibold px-1 py-1.5" title="Owner-furnished equipment ($0, labor still applies)">OFE</th>
                      <th className="text-center font-semibold px-1 py-1.5" title="Exclude from calculations (Misc, S&H, Premier Protect)">Excl.</th>
                      <th className="text-center font-semibold px-1 py-1.5" title="Optional (held out of subtotals)">Opt.</th>
                      <th className="text-left font-semibold px-2 py-1.5">Labor</th>
                      <th className="text-left font-semibold px-2 py-1.5">Quote</th>
                      <th className="px-2 py-1.5" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((i) => {
                      const r = result.items.get(i.id);
                      const issues = issuesOf(i);
                      const custom = i.role === 'custom';
                      const need = (k: LineIssue) => issues.includes(k);
                      const m = i.unitCost !== null && i.unitPrice !== null ? marginPct({ cost: i.unitCost, price: i.unitPrice }) : null;
                      const labor = laborByItem.get(i.id) ?? [];
                      const dis = ro || busy === i.id;
                      return (
                        <tr key={i.id} className={`border-b border-border/60 align-middle ${i.isOptional ? 'bg-amber-50/40' : ''}`}>
                          <td className="px-2 py-1">
                            <div className="flex items-center gap-1">
                              {custom && <span title="Custom product (not in the catalog)"><PenLine size={11} className="text-orange shrink-0" /></span>}
                              <TextCell value={i.manufacturer} disabled={dis} invalid={need('missing_manufacturer')} onCommit={(v) => void save(i, { manufacturer: v.trim() })} />
                            </div>
                          </td>
                          <td className="px-2 py-1"><TextCell value={i.model} disabled={dis} invalid={need('missing_model')} onCommit={(v) => void save(i, { model: v.trim() })} /></td>
                          <td className="px-2 py-1"><TextCell value={i.partNumber ?? ''} disabled={dis} onCommit={(v) => void save(i, { partNumber: v.trim() || null })} /></td>
                          <td className="px-2 py-1"><TextCell value={i.description} disabled={dis} onCommit={(v) => void save(i, { description: v })} /></td>
                          <td className="px-2 py-1">
                            <NumCell value={i.qty} decimals={2} disabled={dis} onCommit={(v) => v !== null && void save(i, { qty: v })} />
                            {r && r.multiplier > 1 && <div className="text-[10px] text-fg-3 text-right tabular-nums">= {r.totalQty}</div>}
                          </td>
                          <td className="px-2 py-1"><NumCell value={i.isOfe ? 0 : i.unitCost} disabled={dis || i.isOfe} invalid={need('missing_cost')} onCommit={(v) => setCost(i, v)} /></td>
                          <td className="px-2 py-1"><NumCell value={i.isOfe ? null : m} suffix="%" disabled={dis || i.isOfe || i.unitCost === null} min={-1000} onCommit={(v) => setMargin(i, v)} /></td>
                          <td className="px-2 py-1"><NumCell value={i.isOfe ? 0 : i.unitPrice} disabled={dis || i.isOfe} invalid={need('missing_price')} onCommit={(v) => void save(i, { unitPrice: v === null ? null : round4(v) })} /></td>
                          <td className="px-2 py-1 text-right tabular-nums text-fg">{money(r?.ext.price ?? 0)}</td>
                          <td className="px-2 py-1"><TextCell value={i.pricedFrom ?? ''} disabled={dis} invalid={need('missing_priced_from')} placeholder={custom ? 'Vendor' : ''} onCommit={(v) => void save(i, { pricedFrom: v.trim() || null })} /></td>
                          <td className="px-2 py-1">
                            <input type="date" className={`input-sm w-full ${need('missing_priced_on') ? 'ring-1 ring-status-danger-fg/60' : ''}`} value={i.pricedOn ?? ''} disabled={dis}
                              onChange={(e) => void save(i, { pricedOn: e.target.value || null })} />
                          </td>
                          <td className="px-1 py-1 text-center"><Flag checked={i.isOfe} disabled={dis} title="Owner-furnished: $0 cost and price; install labor still applies" onChange={(v) => void save(i, { isOfe: v })} /></td>
                          <td className="px-1 py-1 text-center"><Flag checked={i.excludeFromCalcs} disabled={dis} title="Exclude from Misc, S&H and Premier Protect" onChange={(v) => void save(i, { excludeFromCalcs: v })} /></td>
                          <td className="px-1 py-1 text-center"><Flag checked={i.isOptional} disabled={dis} title="Optional: shown on the quote if wanted, held out of subtotals" onChange={(v) => void save(i, { isOptional: v })} /></td>
                          <td className="px-2 py-1 whitespace-nowrap">
                            {labor.length > 0 ? (
                              <button className="text-[11px] text-fg-2 hover:text-accent" onClick={onOpenLabor} title="Edit on the Labor tab">
                                {labor.map((l) => `${l.laborType} ${+(l.hoursPerUnit).toFixed(2)}h`).join(' · ')}
                              </button>
                            ) : i.noLabor ? <span className="text-[11px] text-fg-3">No labor</span>
                              : <button className="text-[11px] text-status-danger-fg hover:underline" onClick={onOpenLabor}>No labor quoted</button>}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap">
                            {i.attachmentPath ? (
                              <span className="flex items-center gap-1">
                                <button className="text-[11px] text-accent hover:underline flex items-center gap-1 max-w-[140px]" onClick={() => void openFile(i.attachmentPath!)} title={i.attachmentName ?? ''}>
                                  <ExternalLink size={11} /> <span className="truncate">{i.attachmentName ?? 'Quote'}</span>
                                </button>
                                {!ro && (
                                  <label className="text-fg-3 hover:text-accent cursor-pointer" title="Replace the file">
                                    <FileUp size={11} />
                                    <input type="file" accept={QUOTE_ACCEPT} className="hidden" onChange={(e) => { void onFile(i, e.target.files?.[0]); e.target.value = ''; }} />
                                  </label>
                                )}
                              </span>
                            ) : custom ? (
                              <label className={`text-[11px] flex items-center gap-1 ${need('missing_quote') ? 'text-status-danger-fg' : 'text-accent'} ${ro || busy === i.id ? 'opacity-50 pointer-events-none' : 'cursor-pointer hover:underline'}`}>
                                {busy === i.id ? <Loader2 size={11} className="animate-spin" /> : <FileUp size={11} />} Upload quote
                                <input type="file" accept={QUOTE_ACCEPT} className="hidden" disabled={ro || busy === i.id}
                                  onChange={(e) => { void onFile(i, e.target.files?.[0]); e.target.value = ''; }} />
                              </label>
                            ) : <span className="text-[11px] text-fg-3">Catalog</span>}
                            {custom && i.attachmentPath && i.approvalStatus === 'pending' && <div className="text-[10px] text-amber-700">Needs manager approval</div>}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap text-right">
                            {issues.length > 0 && (
                              <span className="inline-block mr-1 align-middle" title={issues.map((x) => LINE_ISSUE_LABEL[x]).join('\n')}>
                                <AlertTriangle size={12} className="text-status-danger-fg" />
                              </span>
                            )}
                            {!ro && (
                              <>
                                {rooms.length > 1 && (
                                  <select className="input-sm w-[64px] text-[11px] py-0.5 align-middle" value="" title="Move to another location"
                                    onChange={(e) => e.target.value && void move(i, e.target.value)}>
                                    <option value="">Move…</option>
                                    {rooms.filter((x) => x.loc.id !== i.locationId).map((x) => <option key={x.loc.id} value={x.loc.id}>{locationPath(x.loc, byId)}</option>)}
                                  </select>
                                )}
                                <button className="ml-1.5 align-middle text-fg-3 hover:text-status-danger-fg" title="Delete line" onClick={() => void remove(i)}><Trash2 size={12} /></button>
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {!ro && (
              <div className="flex items-center gap-2 px-4 py-2">
                <button className="btn-secondary text-xs py-1 px-2.5" disabled={busy === loc.id} onClick={() => setAdding(loc.id)}>
                  {busy === loc.id ? <Loader2 size={12} className="animate-spin" /> : <Search size={12} />} Add from catalog
                </button>
                <button className="text-xs text-fg-2 hover:text-accent flex items-center gap-1" disabled={busy === loc.id} onClick={() => void addCustom(loc, '')}>
                  <Plus size={12} /> Custom product
                </button>
                {adding === loc.id && (
                  <EstCatalogSearch onClose={() => setAdding(null)} onPick={(h) => void addFromCatalog(loc, h)} onCustom={(t) => void addCustom(loc, t)} />
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
