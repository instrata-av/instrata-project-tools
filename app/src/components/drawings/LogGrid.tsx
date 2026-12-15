// The drawing log grid (spec §7.1): one row per product, grouped under its
// reference (TV1, IS1…). Columns come from logColumns.ts (D-9).
//
// Keyboard: Tab moves between cells; Enter saves the cell and adds a product
// under the same reference; Escape undoes the cell. Pasting several cells from
// Excel anywhere in the grid adds rows (columns as in logColumns' paste list).
// Picking a discontinued product opens a replacement row: pick the substitute
// and a reason, and both rows are coded REP; or keep it with a note.
import { Fragment, useMemo, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { Plus, Trash2, Search, MapPin, Replace, AlertTriangle } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import {
  REF_KINDS, REPLACE_REASONS, drawingQty, itemKey, matchCatalog, parseTsv, placementSummary, refSheets, roomsByTypical,
  type CatalogHit, type CatalogStatus, type Ref, type RefItem, type RefKind, type ReplaceReason, type ScrubCode,
} from '../../lib/drawings';
import { useDrawings } from './useDrawingSet';
import { visibleColumns, type LogColumn } from './logColumns';
import { ENGINEER_CODES, SCRUB_CODES } from './scrubCodes';
import { ScrubChip } from './ScrubChip';
import { NumberCell, SelectCell, TextCell } from './cells';
import { CatalogProductSearch } from './CatalogProductSearch';
import { PlacementEditor } from './PlacementEditor';

const EDITABLE: LogColumn['key'][] = ['itemDescription', 'role', 'manufacturer', 'model', 'qty', 'length', 'notes'];

export function LogGrid({ refs, itemsByRef, disc, onPasteRows, onDiscovered }: {
  refs: Ref[];
  itemsByRef: Map<string, RefItem[]>;
  disc: Set<string>;
  onPasteRows: (rows: string[][]) => void;
  /** A picked product's discontinued flag, so the page knows before the next lookup. */
  onDiscovered: (id: string, discontinued: boolean) => void;
}) {
  const { data, perms, insert, update, remove } = useDrawings();
  const { user } = useAuth();
  const ro = !perms.canEdit;
  const cols = visibleColumns();
  const firstEditable = cols.find((c) => EDITABLE.includes(c.key))?.key;
  const byTypical = useMemo(() => roomsByTypical(data.rooms), [data.rooms]);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [searchFor, setSearchFor] = useState<string | null>(null);      // item id
  const [replaceFor, setReplaceFor] = useState<string | null>(null);    // item id (manual replace)
  const [placeFor, setPlaceFor] = useState<Ref | null>(null);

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

  const pickProduct = async (it: RefItem, hit: CatalogHit) => {
    setSearchFor(null);
    onDiscovered(hit.id, hit.discontinued);
    await patch(it, {
      catalogProductId: hit.id, manufacturer: hit.manufacturer, model: hit.modelNumber,
      description: it.description || hit.description,
      ...(it.validatedAt ? { catalogStatus: hit.discontinued ? 'discontinued' : 'current' } : {}),
    });
  };

  /** Typed manufacturer / model: re-link to the catalog when the pair matches a product. */
  const commitMfrModel = async (it: RefItem, change: { manufacturer?: string; model?: string }) => {
    const manufacturer = change.manufacturer ?? it.manufacturer;
    const model = change.model ?? it.model;
    let hit: CatalogHit | null = null;
    try { [hit] = await matchCatalog([{ manufacturer, model }]); } catch { /* no link; still save the text */ }
    if (hit) onDiscovered(hit.id, hit.discontinued);
    await patch(it, {
      ...change,
      catalogProductId: hit?.id ?? null,
      ...(hit && !manufacturer ? { manufacturer: hit.manufacturer } : {}),
      ...(hit && !it.description ? { description: hit.description } : {}),
    });
  };

  const replaceWith = async (old: RefItem, hit: CatalogHit, reason: ReplaceReason) => {
    onDiscovered(hit.id, hit.discontinued);
    const [created] = (await insert<RefItem>('dw_ref_items', {
      refId: old.refId, catalogProductId: hit.id, manufacturer: hit.manufacturer, model: hit.modelNumber,
      description: old.description || hit.description, role: old.role, qtyPerInstance: old.qtyPerInstance, length: old.length,
      scrubCode: 'REP', replacesItemKey: itemKey(old.manufacturer, old.model), replacesReason: reason,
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

  const cell = (col: LogColumn, it: RefItem, ref: Ref) => {
    const replaced = isReplaced(it);
    const k = (v: string) => `${it.id}:${v}`;
    switch (col.key) {
      case 'tag': return <span className="px-1.5 text-xs font-semibold text-fg-3">{ref.tag ?? 'Misc'}</span>;
      case 'itemDescription': return <TextCell key={k('d')} value={it.description} readOnly={ro} placeholder="Description" autoFocus={focusId === it.id && firstEditable === 'itemDescription'} onKeyDown={onKey(ref.id)} onCommit={(v) => patch(it, { description: v })} />;
      case 'role': return <TextCell value={it.role} readOnly={ro} placeholder="display, mount…" autoFocus={focusId === it.id && firstEditable === 'role'} onKeyDown={onKey(ref.id)} onCommit={(v) => patch(it, { role: v || null })} />;
      case 'manufacturer':
      case 'model':
        return (
          <div className="relative flex items-center group">
            <TextCell value={col.key === 'manufacturer' ? it.manufacturer : it.model} readOnly={ro}
              placeholder={col.key === 'manufacturer' ? 'Manufacturer' : 'Model'}
              className={statusOf(it) === 'discontinued' && !replaced ? 'text-status-danger-fg font-semibold' : ''}
              autoFocus={focusId === it.id && firstEditable === col.key} onKeyDown={onKey(ref.id)}
              onCommit={(v) => commitMfrModel(it, col.key === 'manufacturer' ? { manufacturer: v.trim() } : { model: v.trim() })} />
            {!ro && col.key === 'model' && (
              <button className="absolute right-1 opacity-40 group-hover:opacity-100 text-fg-2 hover:text-accent" title="Search the catalog"
                onClick={() => setSearchFor(it.id)}><Search size={13} /></button>
            )}
            {searchFor === it.id && col.key === 'model' && (
              <div className="absolute top-full right-0"><CatalogProductSearch initial={`${it.manufacturer} ${it.model}`.trim()} onPick={(h) => pickProduct(it, h)} onClose={() => setSearchFor(null)} /></div>
            )}
          </div>
        );
      case 'qty': return <NumberCell value={it.qtyPerInstance} readOnly={ro} autoFocus={focusId === it.id && firstEditable === 'qty'} onKeyDown={onKey(ref.id)} onCommit={(n) => patch(it, { qtyPerInstance: n })} />;
      case 'length': return <TextCell value={it.length} readOnly={ro} placeholder="12'" onKeyDown={onKey(ref.id)} onCommit={(v) => patch(it, { length: v || null })} />;
      case 'total': return <div className="px-1.5 text-right text-[13px] tabular-nums text-fg-2">{replaced ? '—' : drawingQty(it, data.placements, byTypical)}</div>;
      case 'placedIn': return <div className="px-1.5 text-xs text-fg-2 truncate" title={placementSummary(ref.id, data, byTypical).join(', ')}>{placementSummary(ref.id, data, byTypical).join(', ') || <span className="text-fg-3">—</span>}</div>;
      case 'sheets': return <div className="px-1.5 text-xs text-fg-2 truncate">{refSheets(ref.id, data).join(', ') || <span className="text-fg-3">—</span>}</div>;
      case 'catalog': {
        const s = statusOf(it);
        return <span className={`px-1.5 text-[11px] font-medium ${s === 'current' ? 'text-status-success-fg' : s === 'discontinued' ? 'text-status-danger-fg' : 'text-fg-3'}`}>
          {s === 'current' ? 'current' : s === 'discontinued' ? 'discontinued' : 'not in catalog'}</span>;
      }
      case 'code':
        return ro ? <div className="text-center"><ScrubChip code={it.scrubCode} /></div> : (
          <div className="flex items-center justify-center gap-1">
            <ScrubChip code={it.scrubCode} />
            <SelectCell<ScrubCode> value={it.scrubCode} allowEmpty emptyLabel="auto"
              options={ENGINEER_CODES.map((c) => ({ key: c, label: `${c} · ${SCRUB_CODES[c].label}` }))}
              onChange={(v) => patch(it, { scrubCode: v, ...(v && !it.validatedAt ? validateStamp(it) : {}) })} />
          </div>
        );
      case 'ofe': return <div className="text-center"><input type="checkbox" checked={it.isOfe} disabled={ro} onChange={(e) => patch(it, { isOfe: e.target.checked })} /></div>;
      case 'byOthers': return <div className="text-center"><input type="checkbox" checked={it.byOthers} disabled={ro} onChange={(e) => patch(it, { byOthers: e.target.checked })} /></div>;
      case 'notes': return <TextCell value={it.notes} readOnly={ro} placeholder="" onKeyDown={onKey(ref.id)} onCommit={(v) => patch(it, { notes: v || null })} />;
      case 'validated':
        return (
          <div className="text-center" title={it.validatedAt ? `Validated ${new Date(it.validatedAt).toLocaleString()}` : 'Not validated'}>
            <input type="checkbox" checked={!!it.validatedAt} disabled={ro}
              onChange={(e) => patch(it, e.target.checked ? validateStamp(it) : { validatedBy: null, validatedAt: null })} />
          </div>
        );
    }
  };

  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-x-auto" onPaste={onPaste}>
      <table className="table-fixed border-collapse" style={{ width: cols.reduce((n, c) => n + c.width, 0) + 40 }}>
        <colgroup>
          {cols.map((c) => <col key={c.key} style={{ width: c.width }} />)}
          <col style={{ width: 40 }} />
        </colgroup>
        <thead className="sticky top-0 z-10 bg-surface-2">
          <tr className="text-[11px] uppercase tracking-wide text-fg-3 border-b border-border">
            {cols.map((c) => <th key={c.key} className={`px-2 py-2 font-semibold text-${c.align ?? 'left'}`}>{c.label}</th>)}
            <th />
          </tr>
        </thead>
        <tbody>
          {refs.map((ref) => {
            const items = itemsByRef.get(ref.id) ?? [];
            return (
              <Fragment key={ref.id}>
                {/* Reference header */}
                <tr className="bg-surface border-t-2 border-border">
                  <td colSpan={cols.length + 1} className="px-2 py-1">
                    <div className="flex items-center gap-2">
                      {ref.kind === 'misc'
                        ? <span className="text-xs font-bold text-accent px-1.5 w-20">Misc</span>
                        : <div className="w-20"><TextCell value={ref.tag} readOnly={ro} className="font-bold text-accent" placeholder="TAG"
                            onCommit={(v) => v.trim() && update<Ref>('dw_refs', ref.id, { tag: v.trim() })} /></div>}
                      <div className="w-36"><SelectCell<RefKind> value={ref.kind} options={REF_KINDS} readOnly={ro} onChange={(v) => v && update<Ref>('dw_refs', ref.id, { kind: v, ...(v === 'misc' ? { tag: null } : {}) })} /></div>
                      <div className="flex-1 min-w-0"><TextCell value={ref.description} readOnly={ro} placeholder="Reference description (Flat Panel Display, 85&quot;)"
                        onCommit={(v) => update<Ref>('dw_refs', ref.id, { description: v })} /></div>
                      <div className="w-44"><TextCell value={ref.deviceLabel} readOnly={ro} placeholder="Wire-list device name"
                        onCommit={(v) => update<Ref>('dw_refs', ref.id, { deviceLabel: v || null })} /></div>
                      <div className="w-40"><TextCell value={ref.locationNote} readOnly={ro} placeholder="Location (Ceiling suspended)"
                        onCommit={(v) => update<Ref>('dw_refs', ref.id, { locationNote: v || null })} /></div>
                      <button className="btn-secondary text-xs py-1 px-2 shrink-0" onClick={() => setPlaceFor(ref)} title="Typicals, rooms and sheets">
                        <MapPin size={12} /> {placementSummary(ref.id, data, byTypical).join(', ') || 'Place it'}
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
                {items.map((it) => {
                  const replaced = isReplaced(it);
                  const discOpen = statusOf(it) === 'discontinued' && !replaced && !it.keepNote;
                  const showReplace = !ro && (replaceFor === it.id || discOpen);
                  const replacement = data.items.find((x) => x.replacesItemKey === itemKey(it.manufacturer, it.model));
                  return (
                    <Fragment key={it.id}>
                      <tr className={`border-b border-border-soft hover:bg-surface/60 ${replaced ? 'opacity-60' : ''} ${discOpen ? 'bg-status-danger-bg/40' : ''}`}>
                        {cols.map((c) => <td key={c.key} className="px-0.5 py-0.5 align-middle">{cell(c, it, ref)}</td>)}
                        <td className="pr-1">
                          {!ro && (
                            <div className="flex items-center gap-1">
                              {!replaced && !it.replacesItemKey && (
                                <button className="text-fg-3 hover:text-accent" title="Replace with another product" onClick={() => setReplaceFor(replaceFor === it.id ? null : it.id)}><Replace size={13} /></button>
                              )}
                              <button className="text-fg-3 hover:text-status-danger-fg" title="Delete product" onClick={() => remove('dw_ref_items', it.id)}><Trash2 size={13} /></button>
                            </div>
                          )}
                        </td>
                      </tr>
                      {(replaced || it.replacesItemKey || it.keepNote) && (
                        <tr className="border-b border-border-soft">
                          <td colSpan={cols.length + 1} className="px-3 py-1 text-xs text-fg-2">
                            {replaced && replacement && <>↳ Replaced by <strong>{replacement.manufacturer} {replacement.model}</strong> ({REPLACE_REASONS.find((r) => r.key === replacement.replacesReason)?.label.toLowerCase() ?? 'replaced'}); not counted.</>}
                            {it.replacesItemKey && <>↳ Replaces <strong>{it.replacesItemKey.replace('|', ' ')}</strong>{it.replacesReason ? ` (${REPLACE_REASONS.find((r) => r.key === it.replacesReason)?.label.toLowerCase()})` : ''}.</>}
                            {it.keepNote && <>↳ Kept although discontinued: {it.keepNote}{!ro && <button className="ml-2 text-accent hover:underline" onClick={() => patch(it, { keepNote: null })}>undo</button>}</>}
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
                  <tr className="border-b border-border-soft"><td colSpan={cols.length + 1} className="px-3 py-1.5 text-xs text-fg-3">
                    No products yet. {!ro && <button className="text-accent hover:underline" onClick={() => addItem(ref.id)}>Add one</button>}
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
    <tr className="border-b border-border-soft bg-status-danger-bg/20">
      <td colSpan={colSpan} className="px-3 py-1.5">
        <div className="flex items-center gap-3 text-xs">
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
          {onCancel && <button className="ml-auto text-fg-3 hover:text-fg" onClick={onCancel}>Cancel</button>}
        </div>
      </td>
    </tr>
  );
}
