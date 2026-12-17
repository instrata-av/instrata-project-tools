// Equipment tab (spec §3.1): a location-by-location equipment list. Lines come
// from the catalog (inline search on each location) or are custom products,
// which need every pricing field plus a PDF quote or portal screenshot; with
// the file they pass auto-review but need manager approval before going to
// the client. OFE lines are $0 (labor still applies); Exclude from calcs keeps
// a line out of the Misc / S&H / Premier Protect bases; Optional lines are held
// out of the subtotals.
// Rows show manufacturer, model, qty, unit cost, margin, unit price, flags and
// delete; Edit (or a click on the row) opens EquipmentLineModal with every
// other field.
import { useMemo, useState } from 'react';
import { AlertTriangle, Loader2, PenLine, Plus, Search, SlidersHorizontal, Trash2 } from 'lucide-react';
import {
  catalogDefaultLabor, estDelete, estInsert, estUpdate, quoteFileUrl, removeQuoteFile, uploadQuoteFile,
  type EstItem, type EstItemLabor, type EstLocation, type PricedCatalogHit,
} from '../../lib/estimating/data';
import { lineIssues, LINE_ISSUE_LABEL, marginPct, priceFromMargin, roomMultiplier, round4, type LineIssue } from '../../lib/estimating/calc';
import { money, pct } from '../../lib/estimating/format';
import { buildTree, flattenTree, locationPath } from '../../lib/estimating/tree';
import { EstCatalogSearch } from './EstCatalogSearch';
import { EquipmentLineModal, type LineOps } from './EquipmentLineModal';
import { NumCell } from './shared';
import { useEstimate } from './useEstimate';

const isProduct = (i: EstItem) => i.role === 'equipment' || i.role === 'custom';

const chip = 'inline-flex items-center gap-1 text-[10.5px] font-medium px-1.5 py-px rounded whitespace-nowrap';

/** What needs attention (red / amber) and which line settings are on (quiet). */
function LineFlags({ item, issues }: { item: EstItem; issues: LineIssue[] }) {
  const pending = item.role === 'custom' && item.attachmentPath && item.approvalStatus === 'pending';
  const any = issues.length > 0 || pending || item.isOfe || item.excludeFromCalcs || item.isOptional;
  if (!any) return <span className="text-[11px] text-fg-3">—</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {issues.length === 1 && (
        <span className={`${chip} bg-status-danger-fg/10 text-status-danger-fg`}><AlertTriangle size={10} /> {LINE_ISSUE_LABEL[issues[0]]}</span>
      )}
      {issues.length > 1 && (
        <span className={`${chip} bg-status-danger-fg/10 text-status-danger-fg`} title={issues.map((x) => LINE_ISSUE_LABEL[x]).join('\n')}>
          <AlertTriangle size={10} /> {issues.length} things to fix
        </span>
      )}
      {pending && <span className={`${chip} bg-amber-100 text-amber-800`} title="Custom product: a manager approves it before the quote goes out">Needs approval</span>}
      {item.isOfe && <span className={`${chip} bg-surface text-fg-2 border border-border`} title="Owner-furnished: $0, labor still applies">OFE</span>}
      {item.excludeFromCalcs && <span className={`${chip} bg-surface text-fg-2 border border-border`} title="Kept out of Misc, S&H and Premier Protect">Excl. from calcs</span>}
      {item.isOptional && <span className={`${chip} bg-surface text-fg-2 border border-border`} title="Held out of subtotals">Optional</span>}
    </div>
  );
}

export function EquipmentTab({ onOpenLabor }: { onOpenLabor?: () => void }) {
  const { projectId, estimate, data, setData, result, canEdit, setError, resyncSeeds } = useEstimate();
  const [adding, setAdding] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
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
      setEditing(item.id); // a custom product needs every field: start in the editor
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

  const linesOf = (locationId: string) => data.items
    .filter((i) => i.locationId === locationId && isProduct(i))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
  // Every line in page order, for the editor's Previous / Next.
  const ordered = rooms.flatMap(({ loc }) => linesOf(loc.id));
  const ops: LineOps = { save, setCost, setMargin, onFile, openFile, move, remove };
  const editIdx = editing ? ordered.findIndex((i) => i.id === editing) : -1;
  const editItem = editIdx >= 0 ? ordered[editIdx] : null;
  const editLoc = editItem ? byId.get(editItem.locationId) : undefined;
  const editRow = editItem ? result.items.get(editItem.id) : undefined;

  return (
    <div className="space-y-4">
      {editItem && editLoc && (
        <EquipmentLineModal
          item={editItem} locationLabel={locationPath(editLoc, byId)} issues={issuesOf(editItem)}
          labor={laborByItem.get(editItem.id) ?? []} totalQty={editRow?.totalQty ?? null} multiplier={editRow?.multiplier ?? 1}
          extPrice={editRow?.ext.price ?? 0}
          rooms={rooms.filter((x) => x.loc.id !== editItem.locationId).map((x) => ({ id: x.loc.id, label: locationPath(x.loc, byId) }))}
          ro={ro} busy={busy === editItem.id} ops={ops}
          position={`${editIdx + 1} of ${ordered.length}`}
          onPrev={editIdx > 0 ? () => setEditing(ordered[editIdx - 1].id) : undefined}
          onNext={editIdx < ordered.length - 1 ? () => setEditing(ordered[editIdx + 1].id) : undefined}
          onClose={() => setEditing(null)} onOpenLabor={onOpenLabor} />
      )}
      {rooms.length === 0 && <p className="text-sm text-fg-2">No locations yet. Add one on the Locations tab.</p>}
      {rooms.map(({ loc, depth, hasChildren }) => {
        const lines = linesOf(loc.id);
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
              {issueCount > 0 && <span className="text-[11px] text-status-danger-fg flex items-center gap-1"><AlertTriangle size={11} /> {issueCount === 1 ? '1 line needs' : `${issueCount} lines need`} attention</span>}
              <span className="ml-auto text-xs text-fg-2 tabular-nums">
                Equipment {money(lr?.equipment.price)} · cost {money(lr?.equipment.cost)} · margin {pct(lr ? marginPct(lr.equipment) : null)}
                {lr && lr.optional.price > 0 && <span className="ml-2 text-fg-3">+ optional {money(lr.optional.price)}</span>}
              </span>
            </header>
            {lines.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm min-w-[860px]">
                  <thead className="text-[10px] uppercase tracking-wide text-fg-3">
                    <tr className="border-b border-border">
                      <th className="text-left font-semibold px-4 py-1.5 w-[18%]">Manufacturer</th>
                      <th className="text-left font-semibold px-2 py-1.5">Model</th>
                      <th className="text-right font-semibold px-2 py-1.5 w-[80px]">Qty</th>
                      <th className="text-right font-semibold px-2 py-1.5 w-[110px]">Unit cost</th>
                      <th className="text-right font-semibold px-2 py-1.5 w-[86px]">Margin</th>
                      <th className="text-right font-semibold px-2 py-1.5 w-[116px]">Unit price</th>
                      <th className="text-left font-semibold px-3 py-1.5 w-[22%]">Flags</th>
                      <th className="px-2 py-1.5 w-[64px]" />
                      <th className="pr-4 pl-1 py-1.5 w-[36px]" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((i) => {
                      const r = result.items.get(i.id);
                      const issues = issuesOf(i);
                      const custom = i.role === 'custom';
                      const dis = ro || busy === i.id;
                      const open = () => setEditing(i.id);
                      const m = i.unitCost !== null && i.unitPrice !== null ? marginPct({ cost: i.unitCost, price: i.unitPrice }) : null;
                      return (
                        <tr key={i.id} onClick={(e) => { if (!(e.target as HTMLElement).closest('input,button,label,select')) open(); }}
                          className={`group border-b border-border/60 align-middle cursor-pointer hover:bg-surface ${i.isOptional ? 'bg-amber-50/40' : ''}`}>
                          <td className="px-4 py-2" title={i.description || undefined}>
                            <div className="flex items-center gap-1.5 min-w-0">
                              {custom && <span title="Custom product (not in the catalog)"><PenLine size={12} className="text-orange shrink-0" /></span>}
                              <span className={`truncate font-medium ${i.manufacturer ? 'text-fg' : 'text-fg-3 italic'}`}>{i.manufacturer || 'Manufacturer?'}</span>
                            </div>
                          </td>
                          <td className="px-2 py-2" title={i.description || undefined}>
                            <span className={`block truncate ${i.model ? 'text-fg' : 'text-fg-3 italic'}`}>{i.model || 'Model?'}</span>
                          </td>
                          <td className="px-2 py-1.5">
                            <NumCell value={i.qty} decimals={2} disabled={dis} onCommit={(v) => v !== null && void save(i, { qty: v })} />
                            {r && r.multiplier > 1 && <div className="text-[10px] text-fg-3 text-right tabular-nums" title={`${i.qty} per room × ${r.multiplier} rooms`}>= {r.totalQty}</div>}
                          </td>
                          <td className="px-2 py-1.5">
                            <NumCell value={i.isOfe ? 0 : i.unitCost} disabled={dis || i.isOfe} invalid={issues.includes('missing_cost')} onCommit={(v) => setCost(i, v)} />
                          </td>
                          <td className="px-2 py-1.5">
                            <NumCell value={i.isOfe ? null : m} suffix="%" disabled={dis || i.isOfe || i.unitCost === null} min={-1000} onCommit={(v) => setMargin(i, v)} />
                          </td>
                          <td className="px-2 py-1.5">
                            <NumCell value={i.isOfe ? 0 : i.unitPrice} disabled={dis || i.isOfe} invalid={issues.includes('missing_price')} onCommit={(v) => void save(i, { unitPrice: v === null ? null : round4(v) })} />
                            {r && r.ext.price > 0 && (r.totalQty ?? 1) !== 1 && (
                              <div className="text-[10px] text-fg-3 text-right tabular-nums" title="Extended price (qty × unit price)">ext {money(r.ext.price)}</div>
                            )}
                          </td>
                          <td className="px-3 py-1.5"><LineFlags item={i} issues={issues} /></td>
                          <td className="px-2 py-1.5 text-right">
                            <button className="text-xs text-fg-2 hover:text-accent inline-flex items-center gap-1" onClick={open} title="Edit every field on this line">
                              <SlidersHorizontal size={12} /> {ro ? 'View' : 'Edit'}
                            </button>
                          </td>
                          <td className="pr-4 pl-1 py-1.5 text-right">
                            {!ro && (
                              <button className="text-fg-3 hover:text-status-danger-fg align-middle" title="Delete line" aria-label="Delete line" onClick={() => void remove(i)}>
                                <Trash2 size={13} />
                              </button>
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
