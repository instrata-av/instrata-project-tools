// Log tab (spec §7.1, layout draft per D-9): sheet rail on the left, the log
// grid, filters, paste from Excel, and the "BoM lines not on drawings yet" panel.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, ClipboardPaste, ListChecks, CheckCircle2, RotateCcw } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import {
  WORK_STATUS, discontinuedIds, itemKey, matchCatalog, natSort,
  type Ref, type RefItem, type Sheet, type ScrubCode,
} from '../../lib/drawings';
import { previewScrub, type ScrubResult } from '../../lib/drawingScrub';
import { useDrawings } from './useDrawingSet';
import { LogGrid } from './LogGrid';
import { BomLinesModal } from './BomLinesModal';
import { LOG_COLUMNS, pasteColumns } from './logColumns';
import { ENGINEER_CODES, SCRUB_CODES } from './scrubCodes';
import { PasteModal } from './cells';

export function LogTab() {
  const { data, perms, insert, update, set, projectId, setError, run } = useDrawings();
  const { user } = useAuth();
  const ro = !perms.canEdit;

  // ── Filters ──
  const [sheetId, setSheetId] = useState<string | null>(null);
  const [typicalId, setTypicalId] = useState('');
  const [roomId, setRoomId] = useState('');
  const [code, setCode] = useState('');
  const [notValidated, setNotValidated] = useState(false);
  const [q, setQ] = useState('');
  const [pasteOpen, setPasteOpen] = useState(false);

  // ── Discontinued flags of the products in the log ──
  const [disc, setDisc] = useState<Set<string>>(new Set());
  const catalogIds = useMemo(() => [...new Set(data.items.map((i) => i.catalogProductId).filter(Boolean) as string[])].sort(), [data.items]);
  const idsKey = catalogIds.join(',');
  useEffect(() => {
    let live = true;
    discontinuedIds(catalogIds).then((s) => { if (live) setDisc(s); }).catch(() => { /* shown as current until the next load */ });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey]);
  const onDiscovered = useCallback((id: string, d: boolean) => setDisc((prev) => {
    if (prev.has(id) === d) return prev;
    const next = new Set(prev);
    if (d) next.add(id); else next.delete(id);
    return next;
  }), []);

  // ── Live D-Tools comparison for the side panel ──
  const [panelOpen, setPanelOpen] = useState(false);
  const [preview, setPreview] = useState<ScrubResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const refreshPreview = useCallback(() => {
    setPreviewLoading(true);
    previewScrub(projectId, set.id)
      .then((r) => { setPreview(r); setPreviewError(null); })
      .catch((e) => setPreviewError(e instanceof Error ? e.message : String(e)))
      .finally(() => setPreviewLoading(false));
  }, [projectId, set.id]);
  useEffect(() => { if (panelOpen) refreshPreview(); }, [panelOpen, refreshPreview]);
  const notDrawnCount = preview?.lines.filter((l) => l.dtoolsQty > 0 && l.drawingQty === 0 && l.itemIds.length === 0 && l.category !== 'not_drawn_keep' && l.side !== 'remove' && !l.misc && l.code !== 'BBO').length;

  // ── Pages of references (#1): the grid's horizontal scrollbar stays on screen ──
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(0);

  const sheets = useMemo(() => [...data.sheets].sort((a, b) => a.sortOrder - b.sortOrder || natSort(a.number, b.number)), [data.sheets]);
  const selectedSheet = sheets.find((s) => s.id === sheetId) ?? null;

  // ── Which refs and items to show ──
  const { refs, itemsByRef } = useMemo(() => {
    const roomTypical = new Map(data.rooms.map((r) => [r.id, r.typicalId]));
    const placementsByRef = new Map<string, typeof data.placements>();
    for (const p of data.placements) placementsByRef.set(p.refId, [...(placementsByRef.get(p.refId) ?? []), p]);
    const sheetPlacements = sheetId ? new Set(data.placementSheets.filter((ps) => ps.sheetId === sheetId).map((ps) => ps.placementId)) : null;
    const term = q.trim().toLowerCase();
    const itemFilterOn = !!code || notValidated || !!term;

    const refOk = (r: Ref) => {
      const pls = placementsByRef.get(r.id) ?? [];
      if (sheetPlacements && !pls.some((p) => sheetPlacements.has(p.id))) return false;
      if (typicalId && !pls.some((p) => p.typicalId === typicalId || (p.roomId && roomTypical.get(p.roomId) === typicalId))) return false;
      if (roomId && !pls.some((p) => p.roomId === roomId || (p.typicalId && p.typicalId === roomTypical.get(roomId)))) return false;
      return true;
    };
    const itemOk = (i: RefItem, r: Ref) => {
      if (code === 'auto' ? i.scrubCode !== null : code && i.scrubCode !== code) return false;
      if (notValidated && i.validatedAt) return false;
      if (term && ![r.tag, r.description, i.manufacturer, i.model, i.description, i.notes].some((v) => (v ?? '').toLowerCase().includes(term))) return false;
      return true;
    };
    const itemsByRef = new Map<string, RefItem[]>();
    const refs: Ref[] = [];
    const sorted = [...data.refs].sort((a, b) =>
      Number(a.kind === 'misc') - Number(b.kind === 'misc') || natSort(a.tag ?? '', b.tag ?? '') || a.sortOrder - b.sortOrder);
    for (const r of sorted) {
      if (!refOk(r)) continue;
      const items = data.items.filter((i) => i.refId === r.id && itemOk(i, r));
      if (itemFilterOn && items.length === 0) continue;
      refs.push(r);
      itemsByRef.set(r.id, items);
    }
    return { refs, itemsByRef };
  }, [data, sheetId, typicalId, roomId, code, notValidated, q]);

  // ── Actions ──
  const addRef = async (kind: 'equipment' | 'misc') => {
    const tag = kind === 'misc' ? null : window.prompt('Reference tag (as on the drawing symbol, e.g. TV1)')?.trim();
    if (kind !== 'misc' && !tag) return;
    const [ref] = (await insert<Ref>('dw_refs', { setId: set.id, kind, tag, description: kind === 'misc' ? 'Misc material' : '', sortOrder: (data.refs.length + 1) * 10 })) ?? [];
    if (ref) await insert<RefItem>('dw_ref_items', { refId: ref.id, qtyPerInstance: 1, sortOrder: 10 });
  };

  const markSheet = (s: Sheet) => update<Sheet>('dw_sheets', s.id, s.workStatus === 'done'
    ? { workStatus: 'in_progress', doneBy: null, doneAt: null }
    : { workStatus: 'done', doneBy: user?.id ?? null, doneAt: new Date().toISOString() });

  /** Rows pasted from Excel: columns as in logColumns' paste list. */
  const importRows = async (rows: string[][]) => run(async () => {
    const keys = pasteColumns();
    const at = (row: string[], k: string) => { const i = keys.indexOf(k as never); return i >= 0 ? (row[i] ?? '').trim() : ''; };
    const header = rows[0] && keys.some((k, i) => (rows[0][i] ?? '').toLowerCase() === (LOG_COLUMNS.find((c) => c.key === k)?.label ?? '').toLowerCase());
    const body = (header ? rows.slice(1) : rows).filter((r) => at(r, 'manufacturer') || at(r, 'model') || at(r, 'itemDescription'));
    if (body.length === 0) { setError('Nothing to import: each row needs a manufacturer, model or description.'); return; }

    const refByTag = new Map(data.refs.filter((r) => r.tag).map((r) => [r.tag!.toUpperCase(), r]));
    let misc = data.refs.find((r) => r.kind === 'misc') ?? null;
    let order = (data.refs.length + 1) * 10;
    const refFor = async (tag: string): Promise<Ref | null> => {
      if (!tag) {
        if (!misc) [misc] = (await insert<Ref>('dw_refs', { setId: set.id, kind: 'misc', tag: null, description: 'Misc material', sortOrder: (order += 10) })) ?? [null];
        return misc;
      }
      const hit = refByTag.get(tag.toUpperCase());
      if (hit) return hit;
      const [created] = (await insert<Ref>('dw_refs', { setId: set.id, kind: 'equipment', tag, description: '', sortOrder: (order += 10) })) ?? [];
      if (created) refByTag.set(tag.toUpperCase(), created);
      return created ?? null;
    };

    const matches = await matchCatalog(body.map((r) => ({ manufacturer: at(r, 'manufacturer'), model: at(r, 'model') }))).catch(() => body.map(() => null));
    const items: Record<string, unknown>[] = [];
    for (const [i, row] of body.entries()) {
      const ref = await refFor(at(row, 'tag'));
      if (!ref) continue;
      const hit = matches[i];
      if (hit) onDiscovered(hit.id, hit.discontinued);
      const qty = parseFloat(at(row, 'qty'));
      items.push({
        refId: ref.id, catalogProductId: hit?.id ?? null,
        manufacturer: at(row, 'manufacturer') || hit?.manufacturer || '', model: at(row, 'model') || hit?.modelNumber || '',
        description: at(row, 'itemDescription') || hit?.description || '', role: at(row, 'role') || null,
        qtyPerInstance: Number.isFinite(qty) && qty >= 0 ? qty : 1, length: at(row, 'length') || null, notes: at(row, 'notes') || null,
        sortOrder: 1000 + i * 10,
      });
    }
    await insert<RefItem>('dw_ref_items', items);
  });

  const typicals = [...data.typicals].sort((a, b) => natSort(a.code, b.code));
  const rooms = [...data.rooms].sort((a, b) => natSort(a.roomNumber ?? a.roomName, b.roomNumber ?? b.roomName));
  const filtersOn = !!(sheetId || typicalId || roomId || code || notValidated || q);
  const pages = pageSize > 0 ? Math.max(1, Math.ceil(refs.length / pageSize)) : 1;
  const pageNow = Math.min(page, pages - 1);
  const pageRefs = pageSize > 0 ? refs.slice(pageNow * pageSize, (pageNow + 1) * pageSize) : refs;
  const pager = refs.length > 0 && (
    <div className="flex items-center gap-2 text-xs text-fg-2">
      <span>References {pageSize > 0 ? `${pageNow * pageSize + 1}–${Math.min(refs.length, (pageNow + 1) * pageSize)}` : `1–${refs.length}`} of {refs.length}</span>
      {pages > 1 && <>
        <button className="btn-secondary text-xs py-1 px-2 disabled:opacity-40" disabled={pageNow === 0} onClick={() => setPage(pageNow - 1)}>‹ Prev</button>
        <span>Page {pageNow + 1} of {pages}</span>
        <button className="btn-secondary text-xs py-1 px-2 disabled:opacity-40" disabled={pageNow >= pages - 1} onClick={() => setPage(pageNow + 1)}>Next ›</button>
      </>}
      <select className="input-sm ml-1" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(0); }} title="References per page">
        {[25, 50, 100].map((n) => <option key={n} value={n}>{n} per page</option>)}
        <option value={0}>All</option>
      </select>
    </div>
  );
  // Rows being replaced don't count: the scrub leaves them out.
  const replacedKeys = new Set(data.items.map((i) => i.replacesItemKey).filter(Boolean));
  const counted = data.items.filter((i) => i.replacesItemKey || !replacedKeys.has(itemKey(i.manufacturer, i.model)));
  const counts = { items: counted.length, validated: counted.filter((i) => i.validatedAt).length };

  return (
    <div className="flex gap-4 items-start">
      {/* Sheet rail */}
      <aside className="w-52 shrink-0 bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden sticky top-4">
        <div className="px-3 py-2.5 border-b border-border flex items-baseline justify-between">
          <span className="text-xs font-semibold text-accent">Sheets</span>
          <span className="text-[11px] text-fg-3">{sheets.filter((s) => s.workStatus === 'done').length} of {sheets.length} done</span>
        </div>
        <div className="max-h-[calc(100vh-260px)] overflow-auto py-1">
          <button onClick={() => setSheetId(null)} className={`w-full text-left px-3 py-1 text-xs ${!sheetId ? 'bg-surface font-semibold text-accent' : 'text-fg-2 hover:bg-surface'}`}>All sheets</button>
          {sheets.map((s) => (
            <button key={s.id} onClick={() => setSheetId(s.id === sheetId ? null : s.id)} title={s.title}
              className={`w-full text-left px-3 py-1 flex items-center gap-2 text-xs ${s.id === sheetId ? 'bg-surface font-semibold text-accent' : 'text-fg hover:bg-surface'}`}>
              <span className={`w-2 h-2 rounded-full shrink-0 ${WORK_STATUS.find((w) => w.key === s.workStatus)?.dot}`} />
              <span className="shrink-0">{s.number}</span>
              <span className="text-fg-3 truncate">{s.title}</span>
            </button>
          ))}
          {sheets.length === 0 && <p className="text-[11px] text-fg-3 px-3 py-2 m-0">Add sheets on Sheets & Revisions.</p>}
        </div>
        {selectedSheet && !ro && (
          <div className="border-t border-border p-2">
            <button className="btn-secondary text-xs py-1.5 px-2 w-full justify-center" onClick={() => markSheet(selectedSheet)}>
              {selectedSheet.workStatus === 'done' ? <><RotateCcw size={12} /> Reopen {selectedSheet.number}</> : <><CheckCircle2 size={12} /> Mark {selectedSheet.number} done</>}
            </button>
          </div>
        )}
      </aside>

      <div className="flex-1 min-w-0 space-y-3">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-2">
          {!ro && <>
            <button className="btn-primary text-xs py-1.5 px-3" onClick={() => addRef('equipment')}><Plus size={12} /> Reference</button>
            <button className="btn-secondary text-xs py-1.5 px-3" onClick={() => addRef('misc')}><Plus size={12} /> Misc group</button>
            <button className="btn-secondary text-xs py-1.5 px-3" onClick={() => setPasteOpen(true)}><ClipboardPaste size={12} /> Paste rows</button>
          </>}
          <input className="input-sm w-48" placeholder="Search ref, model, notes…" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="input-sm" value={typicalId} onChange={(e) => { setTypicalId(e.target.value); setRoomId(''); }}>
            <option value="">All typicals</option>
            {typicals.map((t) => <option key={t.id} value={t.id}>{t.code}</option>)}
          </select>
          <select className="input-sm max-w-[180px]" value={roomId} onChange={(e) => { setRoomId(e.target.value); setTypicalId(''); }}>
            <option value="">All rooms</option>
            {rooms.map((r) => <option key={r.id} value={r.id}>{r.roomNumber ?? ''} {r.roomName}</option>)}
          </select>
          <select className="input-sm" value={code} onChange={(e) => setCode(e.target.value)}>
            <option value="">All codes</option>
            <option value="auto">Auto (no code set)</option>
            {ENGINEER_CODES.map((c: ScrubCode) => <option key={c} value={c}>{c} · {SCRUB_CODES[c].label}</option>)}
          </select>
          <label className="flex items-center gap-1.5 text-xs text-fg-2">
            <input type="checkbox" checked={notValidated} onChange={(e) => setNotValidated(e.target.checked)} /> Not validated
          </label>
          {filtersOn && <button className="text-xs text-accent hover:underline" onClick={() => { setSheetId(null); setTypicalId(''); setRoomId(''); setCode(''); setNotValidated(false); setQ(''); }}>Clear</button>}
          <span className="text-xs text-fg-3 ml-auto">{counts.validated} of {counts.items} validated</span>
          <button className="btn-secondary text-xs py-1.5 px-3" onClick={() => setPanelOpen(true)}>
            <ListChecks size={12} /> BoM lines{notDrawnCount !== undefined ? ` (${notDrawnCount})` : ''}
          </button>
        </div>

        {data.refs.length === 0 ? (
          <div className="bg-surface-2 border border-border rounded-xl p-6 text-sm text-fg-2">
            No references yet. Add one for each tagged configuration on the drawings (TV1, IS1, RK1…), or paste rows from your spreadsheet
            (columns: {pasteColumns().map((k) => LOG_COLUMNS.find((c) => c.key === k)?.label).join(' | ')}).
            {data.sheets.length === 0 && ' Start with the sheet list and room schedule so you can place each reference.'}
          </div>
        ) : (
          <>
            {pager}
            <LogGrid refs={pageRefs} itemsByRef={itemsByRef} disc={disc} onPasteRows={importRows} onDiscovered={onDiscovered} onOpenBom={() => setPanelOpen(true)} />
            {pageRefs.length > 10 && pager}
          </>
        )}
        {filtersOn && refs.length === 0 && data.refs.length > 0 && <p className="text-sm text-fg-3">Nothing matches these filters.</p>}
      </div>

      {panelOpen && <BomLinesModal preview={preview} loading={previewLoading} error={previewError} onRefresh={refreshPreview} onClose={() => setPanelOpen(false)} />}

      <PasteModal open={pasteOpen} onClose={() => setPasteOpen(false)} title="Paste rows from Excel"
        columns={pasteColumns().map((k) => LOG_COLUMNS.find((c) => c.key === k)?.label ?? k)}
        hint="A new Ref tag creates the reference; a blank Ref goes to the Misc group. Models are matched to the catalog. Place each reference afterwards."
        onImport={async (rows) => { await importRows(rows); }} />
    </div>
  );
}
