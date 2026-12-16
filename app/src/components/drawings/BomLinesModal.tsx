// BoM lines (Seth's round-2 notes #3–#6, #8): the live D-Tools BoM as a large
// modal, so engineers can work BoM-first: generate references from it, then
// draw and log, then validate.
//   1. Not on drawings yet: product lines (OFE included and flagged). Pick lines
//      and Create references (tag suggested per line, numbered after existing
//      tags, target = D-Tools qty, optionally placed by D-Tools location), or
//      add one to an existing reference, keep it (not drawn) or remove it now.
//   2. Misc allocations: each D-Tools room's misc line; Pull into a typical or
//      room creates a misc group to itemize against that allocation.
//   3. Excluded from BoM: S&H, Technical Services and "keep, not drawn" lines,
//      each re-includable; labor as one summary row.
// `embedded` is the setup wizard's step 2: no modal chrome, no misc section
// (step 3) and no placing (Generate places by D-Tools location).
import { Fragment, useMemo, useState } from 'react';
import { X, RefreshCw, Loader2, AlertTriangle, EyeOff, Trash2, Undo2, ChevronDown, ChevronRight, Sparkles, PackagePlus } from 'lucide-react';
import {
  itemKey, natSort, nextTag, parseDtoolsLocation, suggestTagPrefix, typicalCounter,
  type LineMarkRow, type Placement, type Ref, type RefItem,
} from '../../lib/drawings';
import { fmtQty, type ScrubLine, type ScrubResult } from '../../lib/drawingScrub';
import { useDrawings } from './useDrawingSet';
import { CategoryChip } from './ScrubChip';

const isMiscModel = (model: string, description: string) =>
  /\bmisc(ellaneous)?\b.*\b(hardware|cables?|connectors?)\b/i.test(`${model} ${description}`);
const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const EXCLUDED_LABEL = { shipping: 'S&H', services: 'Technical Services', keep: 'Kept, not drawn', location: 'Excluded location', misc: 'Misc allocation', discount: 'Discount' } as const;

export function BomLinesModal({ preview, loading, error, onRefresh, onClose, embedded = false }: {
  preview: ScrubResult | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onClose?: () => void;
  embedded?: boolean;
}) {
  const { data, perms, insert, update, remove, set, dtoolsLinked, setError, error: saveError } = useDrawings();
  const ro = !perms.canEdit;
  const count = useMemo(() => typicalCounter(data), [data]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [prefixes, setPrefixes] = useState<Record<string, string>>({});
  const [placeByLocationPick, setPlaceByLocation] = useState(true);
  const placeByLocation = placeByLocationPick && !embedded;
  const [busy, setBusy] = useState(false);
  const [showExcluded, setShowExcluded] = useState(false);
  const [q, setQ] = useState('');

  const lines = useMemo(() => preview?.lines ?? [], [preview]);
  const notDrawn = useMemo(() => lines.filter((l) =>
    l.dtoolsQty > 0 && l.drawingQty === 0 && l.itemIds.length === 0 && l.category !== 'not_drawn_keep' && !l.misc &&
    !(l.code === 'REP' && l.side === 'remove') && l.code !== 'BBO' && !isMiscModel(l.model, l.description) &&
    (!q.trim() || `${l.manufacturer} ${l.model} ${l.description}`.toLowerCase().includes(q.trim().toLowerCase()))), [lines, q]);
  const excluded = lines.filter((l) => l.category === 'not_drawn_keep');
  const allocations = preview?.miscAllocations ?? [];
  const refs = useMemo(() => [...data.refs].sort((a, b) => natSort(a.tag ?? '~', b.tag ?? '~')), [data.refs]);
  const typicalByLoc = useMemo(() => new Map(data.typicals.filter((t) => t.dtoolsLocation).map((t) => [t.dtoolsLocation!.trim().toUpperCase(), t])), [data.typicals]);
  const roomByLoc = useMemo(() => new Map(data.rooms.filter((r) => r.dtoolsLocation).map((r) => [r.dtoolsLocation!.trim().toUpperCase(), r])), [data.rooms]);
  const prefixOf = (l: ScrubLine) => prefixes[l.lineKey] ?? suggestTagPrefix(l.manufacturer, l.model, l.description);
  const markFor = (manufacturer: string, model: string) => data.marks.find((m) => !m.location && itemKey(m.manufacturer, m.model) === itemKey(manufacturer, model));

  /** Tags the selected lines would get, in table order (preview before creating). */
  const plannedTags = useMemo(() => {
    const taken = new Set(data.refs.map((r) => (r.tag ?? '').toUpperCase()).filter(Boolean));
    const out = new Map<string, string>();
    for (const l of notDrawn) if (selected.has(l.lineKey)) out.set(l.lineKey, nextTag(prefixOf(l), taken));
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notDrawn, selected, prefixes, data.refs]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); onRefresh(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  /** Placements for a new reference from the line's D-Tools quantity per location. */
  const placementsFor = (refId: string, l: ScrubLine) => {
    const out: Record<string, unknown>[] = [];
    if (!placeByLocation) return out;
    for (const { location, qty } of l.dtoolsByLocation ?? []) {
      const key = location.trim().toUpperCase();
      const t = typicalByLoc.get(key);
      if (t) {
        const rooms = count(t.id);
        const each = rooms > 0 ? qty / rooms : 0;
        // Exact share per room: D-Tools may carry 16 in a "Typical of 26" location.
        if (each > 0) out.push({ refId, typicalId: t.id, roomId: null, count: each });
        continue;
      }
      const room = roomByLoc.get(key);
      if (room && qty > 0) out.push({ refId, typicalId: null, roomId: room.id, count: qty });
    }
    return out;
  };

  const createRefs = () => act(async () => {
    const chosen = notDrawn.filter((l) => selected.has(l.lineKey));
    if (chosen.length === 0) return;
    let order = (data.refs.length + 1) * 10;
    const newRefs = (await insert<Ref>('dw_refs', chosen.map((l) => ({
      setId: set.id, kind: 'equipment', tag: plannedTags.get(l.lineKey), description: l.description.slice(0, 120),
      targetCount: l.dtoolsQty, sortOrder: (order += 10),
    })))) ?? [];
    const byTag = new Map(newRefs.map((r) => [(r.tag ?? '').toUpperCase(), r]));
    const items: Record<string, unknown>[] = [];
    const pls: Record<string, unknown>[] = [];
    for (const l of chosen) {
      const ref = byTag.get((plannedTags.get(l.lineKey) ?? '').toUpperCase());
      if (!ref) continue;
      items.push({
        refId: ref.id, catalogProductId: l.catalogProductId, manufacturer: l.manufacturer, model: l.model,
        description: l.description, qtyPerInstance: 1, isOfe: !!l.isOfe, sortOrder: 10,
      });
      pls.push(...placementsFor(ref.id, l));
    }
    await insert<RefItem>('dw_ref_items', items);
    if (pls.length) await insert<Placement>('dw_placements', pls);
    setSelected(new Set());
  });

  const addToRef = (l: ScrubLine, refId: string) => act(async () => {
    const ref = data.refs.find((r) => r.id === refId);
    const target = ref?.targetCount ?? 0;
    const each = target > 0 ? Math.max(1, Math.round(l.dtoolsQty / target)) : 1;
    const siblings = data.items.filter((i) => i.refId === refId);
    await insert<RefItem>('dw_ref_items', {
      refId, catalogProductId: l.catalogProductId, manufacturer: l.manufacturer, model: l.model, description: l.description,
      qtyPerInstance: each, isOfe: !!l.isOfe, sortOrder: (siblings.at(-1)?.sortOrder ?? 0) + 10,
    });
    // A blank row left by "+ Reference" is replaced, not kept.
    const blank = siblings.find((i) => !i.manufacturer.trim() && !i.model.trim());
    if (blank) await remove('dw_ref_items', blank.id);
  });

  /** Set (or clear) the one mark a manufacturer/model can have. */
  const setMark = (manufacturer: string, model: string, mark: LineMarkRow['mark'] | null, note: string | null = null) => act(async () => {
    const existing = markFor(manufacturer, model);
    if (existing && mark === null) { await remove('dw_dtools_line_marks', existing.id); return; }
    if (existing && mark) { await update<LineMarkRow>('dw_dtools_line_marks', existing.id, { mark, note }); return; }
    if (mark) await insert<LineMarkRow>('dw_dtools_line_marks', { setId: set.id, manufacturer, model, mark, note });
  });
  const keep = (l: ScrubLine) => {
    const note = window.prompt('Why is it never drawn? (license, spare, programming…)', '');
    if (note === null) return;
    void setMark(l.manufacturer, l.model, 'not_drawn_keep', note.trim() || null);
  };
  const reinclude = (l: ScrubLine) => void setMark(l.manufacturer, l.model, l.excluded === 'keep' ? null : 'include');
  /** Location-scoped keep (misc ✗ in setup): clear that one mark. */
  const reincludeAt = (l: ScrubLine) => act(async () => {
    const at = data.marks.filter((m) => m.location && itemKey(m.manufacturer, m.model) === itemKey(l.manufacturer, l.model) &&
      l.dtoolsLocations.some((x) => x.trim().toUpperCase() === m.location!.trim().toUpperCase()));
    if (at.length) await remove('dw_dtools_line_marks', at.map((m) => m.id));
    else await setMark(l.manufacturer, l.model, null);
  });

  const pullMisc = (a: NonNullable<ScrubResult['miscAllocations']>[number], target: string) => act(async () => {
    const [kind, id] = target.split(':');
    const name = parseDtoolsLocation(a.location).name;
    const [ref] = (await insert<Ref>('dw_refs', {
      setId: set.id, kind: 'misc', tag: null, description: `Misc · ${name}`,
      allocLocation: a.location, allocKey: a.key, allocQty: a.qty, allocAmount: a.amount, sortOrder: (data.refs.length + 1) * 10,
    })) ?? [];
    if (ref) await insert<Placement>('dw_placements', { refId: ref.id, typicalId: kind === 't' ? id : null, roomId: kind === 'r' ? id : null, count: 1 });
  });

  const mappedLocations = data.typicals.filter((t) => t.dtoolsLocation).length + data.rooms.filter((r) => r.dtoolsLocation).length;
  const allSelected = notDrawn.length > 0 && notDrawn.every((l) => selected.has(l.lineKey));

  return (
    <div className={embedded ? '' : 'fixed inset-0 z-50 flex items-center justify-center p-4'}>
      {!embedded && <div className="fixed inset-0 bg-black/40" onClick={onClose} />}
      <div className={embedded ? 'bg-surface-2 border border-border rounded-xl flex flex-col' : 'relative bg-surface-2 rounded-xl shadow-2xl w-full max-w-[1400px] h-[88vh] flex flex-col'}>
        {/* Header */}
        <div className="flex items-center gap-3 px-5 py-3.5 border-b border-border">
          <div className="flex-1 min-w-0">
            <h2 className="text-lg font-semibold text-accent m-0">{embedded ? 'Step 2 · BoM references' : 'BoM lines'}</h2>
            <div className="text-xs text-fg-3">Live from D-Tools{preview ? ` · ${preview.meta.dtoolsProjectName}` : ''}. {embedded
              ? 'Pick lines and create references. Generate places them by D-Tools location in step 4.'
              : 'Generate references here, then draw and log, then validate.'}</div>
          </div>
          <input className="input-sm w-56" placeholder="Filter lines…" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn-secondary text-xs py-1.5 px-3" onClick={onRefresh} disabled={loading || busy} title="Re-read D-Tools">
            {loading ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Refresh
          </button>
          {!embedded && <button className="p-1 rounded-lg hover:bg-surface text-fg-2" onClick={onClose} aria-label="Close"><X size={20} /></button>}
        </div>

        <div className={`flex-1 px-5 py-4 space-y-5 ${embedded ? '' : 'overflow-auto'}`}>
          {!dtoolsLinked && <p className="text-sm text-fg-2 m-0">This project isn't linked to D-Tools yet. Link and sync it from the project overview.</p>}
          {(error || saveError) && <p className="text-sm text-status-danger-fg m-0">{error ?? saveError}</p>}
          {!preview && loading && <div className="flex items-center gap-2 text-sm text-fg-2"><Loader2 size={14} className="animate-spin" /> Reading the D-Tools project…</div>}
          {preview && preview.counts.discontinuedOpen > 0 && (
            <div className="rounded-lg bg-status-danger-bg text-status-danger-fg text-xs px-3 py-2 flex gap-2">
              <AlertTriangle size={14} className="shrink-0 mt-0.5" />
              <div>{preview.counts.discontinuedOpen} discontinued product{preview.counts.discontinuedOpen === 1 ? '' : 's'} to resolve:{' '}
                {preview.discontinued.filter((d) => !d.resolved).map((d) => `${d.manufacturer} ${d.model}`).join(', ')}</div>
            </div>
          )}

          {/* 1. Not on drawings yet */}
          {preview && (
            <section>
              <div className="flex flex-wrap items-center gap-3 mb-2">
                <h3 className="text-sm font-semibold text-accent m-0">Not on drawings yet <span className="text-fg-3 font-normal">{notDrawn.length}</span></h3>
                {!ro && <>
                  {!embedded && <label className="flex items-center gap-1.5 text-xs text-fg-2" title={mappedLocations ? 'Place each new reference in the typicals/rooms mapped to its D-Tools locations' : 'Map locations first (Setup → Locations)'}>
                    <input type="checkbox" checked={placeByLocation} disabled={!mappedLocations} onChange={(e) => setPlaceByLocation(e.target.checked)} />
                    Place by D-Tools location {mappedLocations ? `(${mappedLocations} mapped)` : '(none mapped)'}
                  </label>}
                  <button className="btn-primary text-xs py-1.5 px-3 ml-auto disabled:opacity-50" disabled={busy || selected.size === 0} onClick={createRefs}>
                    {busy ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />} Create {selected.size || ''} reference{selected.size === 1 ? '' : 's'}
                  </button>
                </>}
              </div>
              <div className="border border-border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-surface">
                    <tr className="text-left text-[11px] uppercase tracking-wide text-fg-3">
                      {!ro && <th className="px-2 py-2 w-8"><input type="checkbox" checked={allSelected} onChange={(e) => setSelected(e.target.checked ? new Set(notDrawn.map((l) => l.lineKey)) : new Set())} /></th>}
                      {!ro && <th className="px-2 py-2 w-28">New tag</th>}
                      <th className="px-2 py-2">Product</th>
                      <th className="px-2 py-2 w-16 text-right">Qty</th>
                      <th className="px-2 py-2 w-56">D-Tools locations</th>
                      <th className="px-2 py-2 w-24">Status</th>
                      {!ro && <th className="px-2 py-2 w-56">Add to reference</th>}
                      {!ro && <th className="px-2 py-2 w-16" />}
                    </tr>
                  </thead>
                  <tbody>
                    {notDrawn.map((l) => (
                      <tr key={l.lineKey} className={`border-t border-border-soft align-top ${l.discontinued ? 'bg-status-danger-bg/30' : ''}`}>
                        {!ro && <td className="px-2 py-1.5"><input type="checkbox" checked={selected.has(l.lineKey)} onChange={(e) => setSelected((s) => {
                          const n = new Set(s); if (e.target.checked) n.add(l.lineKey); else n.delete(l.lineKey); return n;
                        })} /></td>}
                        {!ro && <td className="px-2 py-1.5">
                          <div className="flex items-center gap-1">
                            <input className="input-sm w-14 text-xs uppercase" value={prefixOf(l)} title="Tag prefix"
                              onChange={(e) => setPrefixes((p) => ({ ...p, [l.lineKey]: e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '') }))} />
                            {plannedTags.get(l.lineKey) && <span className="text-[11px] font-semibold text-accent">{plannedTags.get(l.lineKey)}</span>}
                          </div>
                        </td>}
                        <td className="px-2 py-1.5">
                          <div className={`font-semibold text-[13px] ${l.discontinued ? 'text-status-danger-fg' : 'text-fg'}`}>
                            {l.manufacturer} {l.model}
                            {l.isOfe && <span className="ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded bg-status-neutral-bg text-status-neutral-fg" title="Owner furnished: drawn and referenced, not supplied by us">OFE</span>}
                          </div>
                          {l.description && <div className="text-xs text-fg-2 line-clamp-1" title={l.description}>{l.description}</div>}
                        </td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{fmtQty(l.dtoolsQty)}</td>
                        <td className="px-2 py-1.5 text-xs text-fg-2">
                          <span title={(l.dtoolsByLocation ?? []).map((x) => `${x.location}: ${fmtQty(x.qty)}`).join('\n') || l.dtoolsLocations.join('\n')}>
                            {l.dtoolsLocations.length === 1 ? l.dtoolsLocations[0] : `${l.dtoolsLocations.length} locations`}
                          </span>
                        </td>
                        <td className="px-2 py-1.5"><CategoryChip category={l.category} /></td>
                        {!ro && <td className="px-2 py-1.5">
                          <select className="input-sm text-xs w-full" value="" disabled={busy || refs.length === 0} onChange={(e) => e.target.value && addToRef(l, e.target.value)}>
                            <option value="">{refs.length ? 'Pick a reference…' : 'No references yet'}</option>
                            {refs.filter((r) => r.kind !== 'misc').map((r) => <option key={r.id} value={r.id}>{r.tag}{r.description ? ` · ${r.description.slice(0, 40)}` : ''}</option>)}
                          </select>
                        </td>}
                        {!ro && <td className="px-2 py-1.5">
                          <div className="flex items-center gap-2 text-fg-3">
                            <button className="hover:text-accent" title="Keep, not drawn (license, spare, programming)" onClick={() => keep(l)} disabled={busy}><EyeOff size={14} /></button>
                            {l.code !== 'REM' && <button className="hover:text-status-danger-fg" title="Remove now: confirm it comes off the BoM without waiting for every sheet"
                              onClick={() => setMark(l.manufacturer, l.model, 'confirm_rem')} disabled={busy}><Trash2 size={14} /></button>}
                          </div>
                        </td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {notDrawn.length === 0 && <p className="text-sm text-fg-3 px-3 py-3 m-0">{q ? 'No lines match the filter.' : 'Every D-Tools product line has a reference, or is kept or excluded.'}</p>}
              </div>
            </section>
          )}

          {/* 2. Misc allocations */}
          {preview && !embedded && allocations.length > 0 && (
            <section>
              <h3 className="text-sm font-semibold text-accent m-0 mb-2">Misc allocations <span className="text-fg-3 font-normal">{allocations.length}</span></h3>
              <div className="border border-border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-surface">
                    <tr className="text-left text-[11px] uppercase tracking-wide text-fg-3">
                      <th className="px-2 py-2">D-Tools location</th><th className="px-2 py-2 w-16 text-right">Qty</th>
                      <th className="px-2 py-2 w-28 text-right">Allocation</th><th className="px-2 py-2 w-72">Misc group</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allocations.map((a) => {
                      const claimed = data.refs.find((r) => r.id === a.claimedByRefId) ??
                        data.refs.find((r) => r.allocLocation === a.location && r.allocKey === a.key);
                      const suggested = typicalByLoc.get(a.location.trim().toUpperCase());
                      return (
                        <tr key={`${a.location}|${a.key}`} className="border-t border-border-soft">
                          <td className="px-2 py-1.5 text-[13px]">{a.location}<div className="text-[11px] text-fg-3">{a.manufacturer} {a.model}</div></td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{fmtQty(a.qty)}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{usd(a.amount)}</td>
                          <td className="px-2 py-1.5">
                            {claimed ? <span className="text-xs text-status-success-fg">In {claimed.description || 'a misc group'}</span> : ro ? <span className="text-xs text-fg-3">Not pulled in</span> : (
                              <select className="input-sm text-xs w-full" value="" disabled={busy} onChange={(e) => e.target.value && pullMisc(a, e.target.value)}>
                                <option value="">Pull into…</option>
                                {suggested && <option value={`t:${suggested.id}`}>{suggested.code} · {suggested.name} (mapped)</option>}
                                <optgroup label="Typicals">
                                  {data.typicals.filter((t) => t.id !== suggested?.id).map((t) => <option key={t.id} value={`t:${t.id}`}>{t.code} · {t.name}</option>)}
                                </optgroup>
                                <optgroup label="Rooms">
                                  {data.rooms.map((r) => <option key={r.id} value={`r:${r.id}`}>{r.roomNumber ?? ''} {r.roomName}</option>)}
                                </optgroup>
                              </select>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* 3. Excluded from BoM */}
          {preview && (
            <section>
              <button className="flex items-center gap-1 text-sm font-semibold text-accent" onClick={() => setShowExcluded((s) => !s)}>
                {showExcluded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                Excluded from BoM <span className="text-fg-3 font-normal">{excluded.length + (preview.laborSummary?.lines ? 1 : 0)}</span>
              </button>
              {showExcluded && (
                <div className="border border-border rounded-lg overflow-hidden mt-2">
                  <table className="w-full text-sm">
                    <tbody>
                      {preview.laborSummary && preview.laborSummary.lines > 0 && (
                        <tr className="border-b border-border-soft text-fg-2">
                          <td className="px-2 py-1.5 w-40"><span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-status-neutral-bg text-status-neutral-fg">Labor</span></td>
                          <td className="px-2 py-1.5 text-[13px]">{preview.laborSummary.lines} labor lines · {fmtQty(preview.laborSummary.hours)} hours</td>
                          <td className="px-2 py-1.5 w-16" /><td className="px-2 py-1.5 w-28 text-xs text-fg-3">never drawn</td>
                        </tr>
                      )}
                      {excluded.map((l) => (
                        <Fragment key={l.lineKey + l.excluded}>
                          <tr className="border-b border-border-soft">
                            <td className="px-2 py-1.5 w-40"><span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-status-neutral-bg text-status-neutral-fg">{EXCLUDED_LABEL[l.excluded ?? 'keep']}</span></td>
                            <td className="px-2 py-1.5 text-[13px]">{l.manufacturer} {l.model}
                              {l.engineerNote && <span className="text-xs text-fg-2"> · {l.engineerNote}</span>}
                              <span className="text-xs text-fg-3"> · {l.dtoolsLocations.length} location{l.dtoolsLocations.length === 1 ? '' : 's'}</span></td>
                            <td className="px-2 py-1.5 w-16 text-right tabular-nums">{fmtQty(l.dtoolsQty)}</td>
                            <td className="px-2 py-1.5 w-28">{!ro && (l.excluded === 'location'
                              ? <span className="text-[11px] text-fg-3" title="Restore the location in Setup → Locations">Setup → Locations</span>
                              : <button className="text-xs text-accent hover:underline flex items-center gap-1" disabled={busy}
                                  onClick={() => (data.marks.some((m) => m.location && itemKey(m.manufacturer, m.model) === itemKey(l.manufacturer, l.model)) ? reincludeAt(l) : reinclude(l))}><Undo2 size={12} /> Re-include</button>)}</td>
                          </tr>
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                  {excluded.length === 0 && !preview.laborSummary?.lines && <p className="text-sm text-fg-3 px-3 py-3 m-0">Nothing excluded.</p>}
                </div>
              )}
            </section>
          )}
        </div>

        {!embedded && <div className="px-5 py-2.5 border-t border-border text-[11px] text-fg-3 flex items-center gap-2">
          <PackagePlus size={12} /> New references take the D-Tools quantity as their target; the log shows what's still unplaced.
        </div>}
      </div>
    </div>
  );
}
