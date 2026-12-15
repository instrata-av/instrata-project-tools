// The drawing log grid (spec §7.1, Seth's round-2 notes #2 and #7). Grouped by
// reference (TV1, IS1…); columns come from logColumns.ts (D-9).
//
// Rows: each product shows one line per placement ("FP-MMR · Medium Meeting Room
// ×5 · 1 each"), plus an "Unplaced N" line while a reference generated from the
// BoM still has instances to place. The first line of a product carries its
// editable fields; the others repeat the frozen columns for reading.
//
// Frozen columns (Ref, Description, Manufacturer, Model) stay in view while
// scrolling sideways. Keyboard: Tab moves between cells; Enter saves the cell and
// adds a product under the same reference; Escape undoes the cell. Pasting
// several cells from Excel anywhere in the grid adds rows. Picking a discontinued
// product opens a replacement row (both rows coded REP) or keep-with-a-note.
import { Fragment, useMemo, useState, type ClipboardEvent, type CSSProperties, type KeyboardEvent } from 'react';
import { Plus, Trash2, Search, MapPin, Replace, AlertTriangle, X, Coins } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import {
  REF_KINDS, REPLACE_REASONS, itemKey, matchCatalog, parseTsv, placementInstances, placementLabel, refProgress, typicalCounter,
  type CatalogHit, type CatalogStatus, type Placement, type Ref, type RefItem, type RefKind, type ReplaceReason, type ScrubCode,
} from '../../lib/drawings';
import { useDrawings } from './useDrawingSet';
import { visibleColumns, type LogColumn } from './logColumns';
import { ENGINEER_CODES, SCRUB_CODES } from './scrubCodes';
import { ScrubChip } from './ScrubChip';
import { NumberCell, SelectCell, TextCell } from './cells';
import { CatalogProductSearch } from './CatalogProductSearch';
import { PlacementEditor } from './PlacementEditor';

const EDITABLE: LogColumn['key'][] = ['itemDescription', 'role', 'manufacturer', 'model', 'qty', 'length', 'notes'];
const ACTIONS_W = 48;
const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, ''));

/** One line of a product: a placement, the unplaced remainder, or "not placed". */
type Line = { kind: 'placement'; pl: Placement } | { kind: 'unplaced'; n: number } | { kind: 'none' };

export function LogGrid({ refs, itemsByRef, disc, onPasteRows, onDiscovered, onOpenBom }: {
  refs: Ref[];
  itemsByRef: Map<string, RefItem[]>;
  disc: Set<string>;
  onPasteRows: (rows: string[][]) => void;
  /** A picked product's discontinued flag, so the page knows before the next lookup. */
  onDiscovered: (id: string, discontinued: boolean) => void;
  /** Open the BoM lines modal (misc allocations live there). */
  onOpenBom: () => void;
}) {
  const { data, perms, insert, update, remove } = useDrawings();
  const { user } = useAuth();
  const ro = !perms.canEdit;
  const cols = visibleColumns();
  const firstEditable = cols.find((c) => EDITABLE.includes(c.key))?.key;
  const count = useMemo(() => typicalCounter(data), [data]);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [searchFor, setSearchFor] = useState<string | null>(null);      // item id
  const [replaceFor, setReplaceFor] = useState<string | null>(null);    // item id (manual replace)
  const [placeFor, setPlaceFor] = useState<Ref | null>(null);

  // ── Frozen columns: sticky left offsets for the leading frozen columns ──
  const { offsets, frozenWidth, lastFrozen } = useMemo(() => {
    const offsets = new Map<LogColumn['key'], number>();
    let left = 0; let last: LogColumn['key'] | null = null;
    for (const c of cols) { if (!c.frozen) break; offsets.set(c.key, left); left += c.width; last = c.key; }
    return { offsets, frozenWidth: left, lastFrozen: last };
  }, [cols]);
  const sticky = (key: LogColumn['key'], header = false): CSSProperties | undefined =>
    offsets.has(key) ? { position: 'sticky', left: offsets.get(key), zIndex: header ? 4 : 2 } : undefined;
  const frozenCls = (key: LogColumn['key'], bg = 'bg-surface-2') =>
    offsets.has(key) ? `${bg} ${key === lastFrozen ? 'shadow-[inset_-1px_0_0_var(--color-border)]' : ''}` : '';

  const placementsByRef = useMemo(() => {
    const m = new Map<string, Placement[]>();
    for (const p of data.placements) m.set(p.refId, [...(m.get(p.refId) ?? []), p]);
    return m;
  }, [data.placements]);
  const sheetsOf = (placementId: string) => {
    const ids = new Set(data.placementSheets.filter((ps) => ps.placementId === placementId).map((ps) => ps.sheetId));
    return data.sheets.filter((s) => ids.has(s.id)).map((s) => s.number);
  };
  const linesFor = (ref: Ref): Line[] => {
    const pls = placementsByRef.get(ref.id) ?? [];
    const out: Line[] = pls.map((pl) => ({ kind: 'placement', pl }));
    const { unplaced } = refProgress(ref, pls, count);
    if (unplaced > 0) out.push({ kind: 'unplaced', n: unplaced });
    if (out.length === 0) out.push({ kind: 'none' });
    return out;
  };

  const replacedKeys = useMemo(() => new Set(data.items.map((i) => i.replacesItemKey).filter(Boolean) as string[]), [data.items]);
  const statusOf = (it: RefItem): CatalogStatus => !it.catalogProductId ? 'not_in_catalog' : disc.has(it.catalogProductId) ? 'discontinued' : 'current';
  const isReplaced = (it: RefItem) => !it.replacesItemKey && replacedKeys.has(itemKey(it.manufacturer, it.model));
  const validateStamp = (it: RefItem) => ({ validatedBy: user?.id ?? null, validatedAt: new Date().toISOString(), catalogStatus: statusOf(it) });

  const patch = (it: RefItem, p: Partial<RefItem>) => update<RefItem>('dw_ref_items', it.id, p as Record<string, unknown>);

  const addItem = async (refId: string) => {
    const siblings = data.items.filter((i) => i.refId === refId);
    const [saved] = (await insert<RefItem>('dw_ref_items', {
      refId, qtyPerInstance: 1, sortOrder: (siblings.at(-1)?.sortOrder ?? 0) + 10,
    })) ?? [];
    if (saved) setFocusId(saved.id);
  };

  const pickProduct = async (it: RefItem, ref: Ref, hit: CatalogHit) => {
    setSearchFor(null);
    onDiscovered(hit.id, hit.discontinued);
    await patch(it, {
      catalogProductId: hit.id, manufacturer: hit.manufacturer, model: hit.modelNumber,
      description: it.description || hit.description,
      ...(ref.kind === 'misc' && it.unitCost === null && hit.cost !== null ? { unitCost: hit.cost } : {}),
      ...(it.validatedAt ? { catalogStatus: hit.discontinued ? 'discontinued' : 'current' } : {}),
    });
  };

  /** Typed manufacturer / model: re-link to the catalog when the pair matches a product. */
  const commitMfrModel = async (it: RefItem, ref: Ref, change: { manufacturer?: string; model?: string }) => {
    const manufacturer = change.manufacturer ?? it.manufacturer;
    const model = change.model ?? it.model;
    let hit: CatalogHit | null = null;
    try { [hit] = await matchCatalog([{ manufacturer, model }]); } catch { /* no link; still save the text */ }
    if (hit) onDiscovered(hit.id, hit.discontinued);
    await patch(it, {
      ...change,
      catalogProductId: hit?.id ?? null,
      ...(hit && !manufacturer ? { manufacturer: hit.manufacturer } : {}),
      // No description fill here: a description typed just before would be overwritten.
      ...(hit && ref.kind === 'misc' && it.unitCost === null && hit.cost !== null ? { unitCost: hit.cost } : {}),
    });
  };

  const replaceWith = async (old: RefItem, hit: CatalogHit, reason: ReplaceReason) => {
    onDiscovered(hit.id, hit.discontinued);
    const [created] = (await insert<RefItem>('dw_ref_items', {
      refId: old.refId, catalogProductId: hit.id, manufacturer: hit.manufacturer, model: hit.modelNumber,
      description: old.description || hit.description, role: old.role, qtyPerInstance: old.qtyPerInstance, length: old.length,
      isOfe: old.isOfe, scrubCode: 'REP', replacesItemKey: itemKey(old.manufacturer, old.model), replacesReason: reason,
      validatedBy: user?.id ?? null, validatedAt: new Date().toISOString(), catalogStatus: hit.discontinued ? 'discontinued' : 'current',
      sortOrder: old.sortOrder + 1,
    })) ?? [];
    if (created) await patch(old, { scrubCode: 'REP' });
    setReplaceFor(null);
  };

  const onKey = (refId: string) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !ro) { e.preventDefault(); void addItem(refId); }
  };

  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (ro) return;
    const text = e.clipboardData.getData('text/plain');
    if (!/[\t\n]/.test(text.trim())) return;   // a single value: normal paste into the cell
    e.preventDefault();
    onPasteRows(parseTsv(text));
  };

  /** Where this line is placed, with the count editable on the reference's first product. */
  const placedCell = (ref: Ref, it: RefItem, line: Line, editable: boolean) => {
    if (line.kind === 'placement') {
      const pl = line.pl;
      // An uneven share (16 across a typical of 26) reads as a total, not 0.615 each.
      const uneven = !!pl.typicalId && !Number.isInteger(Math.round(pl.count * 1e6) / 1e6);
      if (uneven) {
        const rooms = count(pl.typicalId);
        return (
          <div className="flex items-center gap-1.5 px-1.5 text-xs text-fg min-w-0" title="Not every room of this typical gets one; edit in Place">
            <span className="truncate">{placementLabel(pl, data, count)}</span>
            <span className="text-fg-3 shrink-0">· {fmt(Math.round(pl.count * rooms * 1000) / 1000)} across {rooms} rooms</span>
            {editable && !ro && <button className="ml-auto shrink-0 text-fg-3 hover:text-status-danger-fg" title="Remove this placement" onClick={() => remove('dw_placements', pl.id)}><X size={12} /></button>}
          </div>
        );
      }
      return (
        <div className="flex items-center gap-1.5 px-1.5 text-xs text-fg min-w-0">
          <span className="truncate" title={placementLabel(pl, data, count)}>{placementLabel(pl, data, count)}</span>
          {editable && !ro ? (
            <>
              <span className="text-fg-3 shrink-0">·</span>
              <div className="w-12 shrink-0"><NumberCell value={pl.count} min={0.001} onCommit={(n) => n > 0 && update<Placement>('dw_placements', pl.id, { count: n })} /></div>
              <span className="text-fg-3 shrink-0">{pl.typicalId ? 'each' : ''}</span>
              <button className="ml-auto shrink-0 text-fg-3 hover:text-status-danger-fg" title="Remove this placement" onClick={() => remove('dw_placements', pl.id)}><X size={12} /></button>
            </>
          ) : <span className="text-fg-3 shrink-0">· {fmt(pl.count)}{pl.typicalId ? ' each' : ''}</span>}
        </div>
      );
    }
    const label = line.kind === 'unplaced' ? `Unplaced ${fmt(line.n)}` : 'Not placed';
    return (
      <div className="flex items-center gap-2 px-1.5 text-xs">
        <span className={line.kind === 'unplaced' ? 'font-semibold text-status-warn-fg' : 'text-fg-3'}>{label}</span>
        {editable && !ro && ref.kind !== 'misc' && <button className="text-accent hover:underline" onClick={() => setPlaceFor(ref)}>Place…</button>}
        {editable && !ro && ref.kind === 'misc' && line.kind === 'none' && <button className="text-accent hover:underline" onClick={() => setPlaceFor(ref)}>Place…</button>}
        <span className="sr-only">{it.id}</span>
      </div>
    );
  };

  const lineQty = (it: RefItem, line: Line) =>
    line.kind === 'placement' ? it.qtyPerInstance * placementInstances(line.pl, count) : line.kind === 'unplaced' ? it.qtyPerInstance * line.n : 0;

  const cell = (col: LogColumn, it: RefItem, ref: Ref, line: Line, primary: boolean, firstItem: boolean) => {
    const replaced = isReplaced(it);
    // Repeat lines show the product read-only; only the first line is edited.
    const roHere = ro || !primary;
    const k = (v: string) => `${it.id}:${v}`;
    switch (col.key) {
      case 'tag': return <span className="px-1.5 text-xs font-semibold text-fg-3">{ref.tag ?? 'Misc'}</span>;
      case 'itemDescription': return <TextCell key={k('d')} value={it.description} readOnly={roHere} placeholder="Description" className={primary ? '' : 'text-fg-2'} autoFocus={primary && focusId === it.id && firstEditable === 'itemDescription'} onKeyDown={onKey(ref.id)} onCommit={(v) => patch(it, { description: v })} />;
      case 'role': return primary ? <TextCell value={it.role} readOnly={ro} placeholder="display, mount…" autoFocus={focusId === it.id && firstEditable === 'role'} onKeyDown={onKey(ref.id)} onCommit={(v) => patch(it, { role: v || null })} /> : null;
      case 'manufacturer':
      case 'model':
        return (
          <div className="relative flex items-center group">
            <TextCell value={col.key === 'manufacturer' ? it.manufacturer : it.model} readOnly={roHere}
              placeholder={col.key === 'manufacturer' ? 'Manufacturer' : 'Model'}
              className={`${statusOf(it) === 'discontinued' && !replaced ? 'text-status-danger-fg font-semibold' : ''} ${primary ? '' : 'text-fg-2'}`}
              autoFocus={primary && focusId === it.id && firstEditable === col.key} onKeyDown={onKey(ref.id)}
              onCommit={(v) => commitMfrModel(it, ref, col.key === 'manufacturer' ? { manufacturer: v.trim() } : { model: v.trim() })} />
            {!roHere && col.key === 'model' && (
              <button className="absolute right-1 opacity-40 group-hover:opacity-100 text-fg-2 hover:text-accent" title="Search the catalog"
                onClick={() => setSearchFor(it.id)}><Search size={13} /></button>
            )}
            {primary && searchFor === it.id && col.key === 'model' && (
              <div className="absolute top-full right-0"><CatalogProductSearch initial={`${it.manufacturer} ${it.model}`.trim()} onPick={(h) => pickProduct(it, ref, h)} onClose={() => setSearchFor(null)} /></div>
            )}
          </div>
        );
      case 'placedIn': return placedCell(ref, it, line, firstItem);
      case 'qty': return primary ? <NumberCell value={it.qtyPerInstance} readOnly={ro} autoFocus={focusId === it.id && firstEditable === 'qty'} onKeyDown={onKey(ref.id)} onCommit={(n) => patch(it, { qtyPerInstance: n })} /> : null;
      case 'total': {
        const q = replaced ? null : lineQty(it, line);
        return <div className={`px-1.5 text-right text-[13px] tabular-nums ${line.kind === 'unplaced' ? 'text-status-warn-fg' : 'text-fg'}`}>{q === null ? '—' : fmt(q)}</div>;
      }
      case 'unitCost':
        return ref.kind === 'misc' && primary
          ? <TextCell value={it.unitCost === null ? '' : String(it.unitCost)} readOnly={ro} align="right" placeholder="$"
              onCommit={(v) => { const n = parseFloat(v.replace(/[$,]/g, '')); patch(it, { unitCost: Number.isFinite(n) && n >= 0 ? n : null }); }} />
          : null;
      case 'length': return primary ? <TextCell value={it.length} readOnly={ro} placeholder="12'" onKeyDown={onKey(ref.id)} onCommit={(v) => patch(it, { length: v || null })} /> : null;
      case 'sheets': return line.kind === 'placement'
        ? <button className="px-1.5 text-xs text-fg-2 truncate hover:text-accent text-left w-full" title="Sheets this placement is on" onClick={() => setPlaceFor(ref)}>{sheetsOf(line.pl.id).join(', ') || <span className="text-fg-3">—</span>}</button>
        : null;
      case 'catalog': {
        if (!primary) return null;
        const s = statusOf(it);
        return <span className={`px-1.5 text-[11px] font-medium ${s === 'current' ? 'text-status-success-fg' : s === 'discontinued' ? 'text-status-danger-fg' : 'text-fg-3'}`}>
          {s === 'current' ? 'current' : s === 'discontinued' ? 'discontinued' : 'not in catalog'}</span>;
      }
      case 'code':
        if (!primary) return null;
        return ro ? <div className="text-center"><ScrubChip code={it.scrubCode} /></div> : (
          <div className="flex items-center justify-center gap-1">
            <ScrubChip code={it.scrubCode} />
            <SelectCell<ScrubCode> value={it.scrubCode} allowEmpty emptyLabel="auto"
              options={ENGINEER_CODES.map((c) => ({ key: c, label: `${c} · ${SCRUB_CODES[c].label}` }))}
              onChange={(v) => patch(it, { scrubCode: v, ...(v && !it.validatedAt ? validateStamp(it) : {}) })} />
          </div>
        );
      case 'ofe': return primary
        ? <div className="text-center"><input type="checkbox" checked={it.isOfe} disabled={ro} title="Owner furnished: drawn and referenced, not supplied by us" onChange={(e) => patch(it, { isOfe: e.target.checked })} /></div>
        : it.isOfe ? <div className="text-center text-[10px] font-bold text-status-neutral-fg">OFE</div> : null;
      case 'byOthers': return primary ? <div className="text-center"><input type="checkbox" checked={it.byOthers} disabled={ro} onChange={(e) => patch(it, { byOthers: e.target.checked })} /></div> : null;
      case 'notes': return primary ? <TextCell value={it.notes} readOnly={ro} placeholder="" onKeyDown={onKey(ref.id)} onCommit={(v) => patch(it, { notes: v || null })} /> : null;
      case 'validated':
        return primary ? (
          <div className="text-center" title={it.validatedAt ? `Validated ${new Date(it.validatedAt).toLocaleString()}` : 'Not validated'}>
            <input type="checkbox" checked={!!it.validatedAt} disabled={ro}
              onChange={(e) => patch(it, e.target.checked ? validateStamp(it) : { validatedBy: null, validatedAt: null })} />
          </div>
        ) : null;
    }
  };

  const tableWidth = cols.reduce((n, c) => n + c.width, 0) + ACTIONS_W;

  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-x-auto" onPaste={onPaste}>
      <table className="table-fixed border-separate border-spacing-0" style={{ width: tableWidth }}>
        <colgroup>
          {cols.map((c) => <col key={c.key} style={{ width: c.width }} />)}
          <col style={{ width: ACTIONS_W }} />
        </colgroup>
        <thead>
          <tr className="text-[11px] uppercase tracking-wide text-fg-3">
            {cols.map((c) => (
              <th key={c.key} style={sticky(c.key, true)}
                className={`px-2 py-2 font-semibold border-b border-border bg-surface-2 text-${c.align ?? 'left'} ${frozenCls(c.key)}`}>{c.label}</th>
            ))}
            <th className="border-b border-border bg-surface-2" />
          </tr>
        </thead>
        <tbody>
          {refs.map((ref) => {
            const items = itemsByRef.get(ref.id) ?? [];
            const lines = linesFor(ref);
            const pls = placementsByRef.get(ref.id) ?? [];
            const progress = refProgress(ref, pls, count);
            const isAlloc = ref.kind === 'misc' && !!ref.allocLocation;
            const itemized = isAlloc ? items.reduce((s, i) => s + i.qtyPerInstance * pls.reduce((a, p) => a + placementInstances(p, count), 0) * (i.unitCost ?? 0), 0) : 0;
            const over = isAlloc && itemized > (ref.allocAmount ?? 0) + 0.005;
            return (
              <Fragment key={ref.id}>
                {/* Reference header: its content sticks to the left edge while scrolling sideways. */}
                <tr className="bg-surface">
                  <td colSpan={cols.length + 1} className="px-0 py-1 border-t-2 border-border bg-surface">
                    <div className="sticky left-0 flex items-center gap-2 px-2" style={{ width: Math.max(frozenWidth + 520, 900), maxWidth: '100%' }}>
                      {ref.kind === 'misc'
                        ? <span className="text-xs font-bold text-accent px-1.5 w-20 shrink-0">Misc</span>
                        : <div className="w-20 shrink-0"><TextCell value={ref.tag} readOnly={ro} className="font-bold text-accent" placeholder="TAG"
                            onCommit={(v) => v.trim() && update<Ref>('dw_refs', ref.id, { tag: v.trim() })} /></div>}
                      <div className="w-32 shrink-0"><SelectCell<RefKind> value={ref.kind} options={REF_KINDS} readOnly={ro} onChange={(v) => v && update<Ref>('dw_refs', ref.id, { kind: v, ...(v === 'misc' ? { tag: null } : {}) })} /></div>
                      <div className="flex-1 min-w-0"><TextCell value={ref.description} readOnly={ro} placeholder="Reference description (Flat Panel Display, 85&quot;)"
                        onCommit={(v) => update<Ref>('dw_refs', ref.id, { description: v })} /></div>
                      {isAlloc ? (
                        <span className={`text-[11px] shrink-0 px-2 py-0.5 rounded-full ${over ? 'bg-status-danger-bg text-status-danger-fg' : 'bg-status-info-bg text-status-info-fg'}`}
                          title={`D-Tools misc allocation: ${ref.allocLocation}`}>
                          <Coins size={11} className="inline -mt-0.5 mr-1" />{usd(itemized)} of {usd(ref.allocAmount ?? 0)} itemized
                        </span>
                      ) : ref.kind === 'misc' && !ro ? (
                        <button className="text-[11px] text-accent hover:underline shrink-0" onClick={onOpenBom} title="Pull a D-Tools room's misc allocation (BoM lines → Misc allocations)">
                          Pull a D-Tools allocation
                        </button>
                      ) : progress.target > 0 ? (
                        <span className={`text-[11px] shrink-0 px-2 py-0.5 rounded-full font-semibold ${progress.unplaced > 0 ? 'bg-status-warn-bg text-status-warn-fg' : 'bg-status-success-bg text-status-success-fg'}`}>
                          {fmt(progress.placed)} of {fmt(progress.target)} placed
                        </span>
                      ) : null}
                      <button className="btn-secondary text-xs py-1 px-2 shrink-0" onClick={() => setPlaceFor(ref)} title="Typicals, rooms and sheets">
                        <MapPin size={12} /> Place
                      </button>
                      {!ro && <>
                        <button className="text-accent shrink-0" title="Add a product to this reference" onClick={() => addItem(ref.id)}><Plus size={16} /></button>
                        <button className="text-fg-3 hover:text-status-danger-fg shrink-0" title="Delete reference"
                          onClick={() => window.confirm(`Delete ${ref.tag ?? 'this misc group'} and its ${items.length} product(s) and placements?`) && remove('dw_refs', ref.id)}>
                          <Trash2 size={14} /></button>
                      </>}
                    </div>
                  </td>
                </tr>
                {items.map((it, idx) => {
                  const replaced = isReplaced(it);
                  const discOpen = statusOf(it) === 'discontinued' && !replaced && !it.keepNote;
                  const showReplace = !ro && (replaceFor === it.id || discOpen);
                  const replacement = data.items.find((x) => x.replacesItemKey === itemKey(it.manufacturer, it.model));
                  const rowBg = discOpen ? 'bg-status-danger-bg' : 'bg-surface-2';
                  return (
                    <Fragment key={it.id}>
                      {lines.map((line, li) => {
                        const primary = li === 0;
                        return (
                          <tr key={`${it.id}:${li}`} className={`${replaced ? 'opacity-60' : ''} ${primary ? '' : 'text-[12px]'}`}>
                            {cols.map((c) => (
                              <td key={c.key} style={sticky(c.key)}
                                className={`px-0.5 py-0.5 align-middle border-b border-border-soft ${offsets.has(c.key) ? frozenCls(c.key, rowBg) : discOpen ? 'bg-status-danger-bg/40' : ''}`}>
                                {cell(c, it, ref, line, primary, idx === 0)}
                              </td>
                            ))}
                            <td className="pr-1 border-b border-border-soft">
                              {primary && !ro && (
                                <div className="flex items-center gap-1">
                                  {!replaced && !it.replacesItemKey && (
                                    <button className="text-fg-3 hover:text-accent" title="Replace with another product" onClick={() => setReplaceFor(replaceFor === it.id ? null : it.id)}><Replace size={13} /></button>
                                  )}
                                  <button className="text-fg-3 hover:text-status-danger-fg" title="Delete product" onClick={() => remove('dw_ref_items', it.id)}><Trash2 size={13} /></button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {(replaced || it.replacesItemKey || it.keepNote) && (
                        <tr>
                          <td colSpan={cols.length + 1} className="px-0 py-1 border-b border-border-soft">
                            <div className="sticky left-0 px-3 text-xs text-fg-2" style={{ width: 'max-content', maxWidth: '100%' }}>
                              {replaced && replacement && <>↳ Replaced by <strong>{replacement.manufacturer} {replacement.model}</strong> ({REPLACE_REASONS.find((r) => r.key === replacement.replacesReason)?.label.toLowerCase() ?? 'replaced'}); not counted.</>}
                              {it.replacesItemKey && <>↳ Replaces <strong>{it.replacesItemKey.replace('|', ' ')}</strong>{it.replacesReason ? ` (${REPLACE_REASONS.find((r) => r.key === it.replacesReason)?.label.toLowerCase()})` : ''}.</>}
                              {it.keepNote && <>↳ Kept although discontinued: {it.keepNote}{!ro && <button className="ml-2 text-accent hover:underline" onClick={() => patch(it, { keepNote: null })}>undo</button>}</>}
                            </div>
                          </td>
                        </tr>
                      )}
                      {showReplace && <ReplacementRow colSpan={cols.length + 1} item={it} discontinued={discOpen}
                        onReplace={(hit, reason) => replaceWith(it, hit, reason)}
                        onKeep={(note) => patch(it, { keepNote: note })}
                        onCancel={replaceFor === it.id ? () => setReplaceFor(null) : undefined} />}
                    </Fragment>
                  );
                })}
                {items.length === 0 && (
                  <tr><td colSpan={cols.length + 1} className="px-0 py-1.5 border-b border-border-soft">
                    <div className="sticky left-0 px-3 text-xs text-fg-3" style={{ width: 'max-content' }}>
                      No products yet. {!ro && <button className="text-accent hover:underline" onClick={() => addItem(ref.id)}>Add one</button>}
                    </div>
                  </td></tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {placeFor && <PlacementEditor refRow={placeFor} onClose={() => setPlaceFor(null)} />}
    </div>
  );
}

function ReplacementRow({ colSpan, item, discontinued, onReplace, onKeep, onCancel }: {
  colSpan: number;
  item: RefItem;
  discontinued: boolean;
  onReplace: (hit: CatalogHit, reason: ReplaceReason) => void;
  onKeep: (note: string) => void;
  onCancel?: () => void;
}) {
  const [reason, setReason] = useState<ReplaceReason>(discontinued ? 'discontinued' : 'wrong_item');
  const [searching, setSearching] = useState(false);
  const [keep, setKeep] = useState('');
  return (
    <tr>
      <td colSpan={colSpan} className="px-0 py-1.5 border-b border-border-soft bg-status-danger-bg/20">
        <div className="sticky left-0 flex items-center gap-3 text-xs px-3" style={{ width: 'max-content', maxWidth: '100%' }}>
          {discontinued
            ? <span className="flex items-center gap-1 font-semibold text-status-danger-fg"><AlertTriangle size={13} /> {item.manufacturer} {item.model} is discontinued.</span>
            : <span className="font-semibold text-accent">Replace {item.manufacturer} {item.model}</span>}
          <span className="text-fg-2">Replace with</span>
          <div className="relative">
            <button className="btn-secondary text-xs py-1 px-2" onClick={() => setSearching(true)}><Search size={12} /> Pick the substitute</button>
            {searching && <CatalogProductSearch initial={item.manufacturer} onClose={() => setSearching(false)}
              onPick={(h) => { setSearching(false); onReplace(h, reason); }} />}
          </div>
          <span className="text-fg-2">Reason</span>
          <select className="input-sm" value={reason} onChange={(e) => setReason(e.target.value as ReplaceReason)}>
            {REPLACE_REASONS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select>
          {discontinued && <>
            <span className="text-fg-3">or keep it:</span>
            <input className="input-sm w-56" placeholder="Why (e.g. stock on hand)" value={keep} onChange={(e) => setKeep(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && keep.trim() && onKeep(keep.trim())} />
            <button className="btn-secondary text-xs py-1 px-2" disabled={!keep.trim()} onClick={() => onKeep(keep.trim())}>Keep</button>
          </>}
          {onCancel && <button className="text-fg-3 hover:text-fg" onClick={onCancel}>Cancel</button>}
        </div>
      </td>
    </tr>
  );
}
