// "BoM lines not on drawings yet" (spec §7.1): live D-Tools lines that no drawing
// item matches. Assign one to a reference (it becomes a drawing item, a VAL
// candidate), mark it "not drawn, keep" (licenses, spares, programming), or
// confirm its removal. Marks are keyed by manufacturer/model so they survive
// D-Tools edits.
import { RefreshCw, Loader2, X, AlertTriangle } from 'lucide-react';
import { itemKey, natSort, type LineMarkRow, type RefItem } from '../../lib/drawings';
import { fmtQty, type ScrubResult, type ScrubLine } from '../../lib/drawingScrub';
import { useDrawings } from './useDrawingSet';
import { CategoryChip } from './ScrubChip';

export function BomLinesPanel({ preview, loading, error, onRefresh, onClose }: {
  preview: ScrubResult | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const { data, perms, insert, remove, set, dtoolsLinked } = useDrawings();
  const ro = !perms.canEdit;
  const notDrawn = (preview?.lines ?? []).filter((l) =>
    l.dtoolsQty > 0 && l.drawingQty === 0 && l.category !== 'not_drawn_keep' && !(l.code === 'REP' && l.side === 'remove') && l.code !== 'OFE' && l.code !== 'BBO');
  const kept = (preview?.lines ?? []).filter((l) => l.category === 'not_drawn_keep');
  const refs = [...data.refs].sort((a, b) => natSort(a.tag ?? '~', b.tag ?? '~'));
  const markFor = (l: ScrubLine) => data.marks.find((m) => itemKey(m.manufacturer, m.model) === itemKey(l.manufacturer, l.model));

  const assign = async (l: ScrubLine, refId: string) => {
    const siblings = data.items.filter((i) => i.refId === refId);
    await insert<RefItem>('dw_ref_items', {
      refId, catalogProductId: l.catalogProductId, manufacturer: l.manufacturer, model: l.model, description: l.description,
      qtyPerInstance: 1, sortOrder: (siblings.at(-1)?.sortOrder ?? 0) + 10,
    });
    onRefresh();
  };
  const mark = async (l: ScrubLine, kind: LineMarkRow['mark']) => {
    const note = kind === 'not_drawn_keep' ? window.prompt('Why is it never drawn? (license, spare, programming…)', '') : null;
    if (kind === 'not_drawn_keep' && note === null) return;
    await insert<LineMarkRow>('dw_dtools_line_marks', { setId: set.id, manufacturer: l.manufacturer, model: l.model, mark: kind, note: note?.trim() || null });
    onRefresh();
  };
  const unmark = async (l: ScrubLine) => {
    const m = markFor(l);
    if (m) { await remove('dw_dtools_line_marks', m.id); onRefresh(); }
  };

  return (
    <aside className="w-[380px] shrink-0 bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden self-start sticky top-4">
      <div className="flex items-center justify-between px-4 py-3 border-b border-border">
        <div>
          <h3 className="text-sm font-semibold text-accent m-0">BoM lines not on drawings yet</h3>
          <div className="text-[11px] text-fg-3">Live from D-Tools{preview ? ` · ${preview.meta.dtoolsProjectName}` : ''}</div>
        </div>
        <div className="flex items-center gap-2">
          <button className="text-fg-2 hover:text-accent" onClick={onRefresh} title="Re-read D-Tools" disabled={loading}>
            {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
          </button>
          <button className="text-fg-3 hover:text-fg" onClick={onClose} aria-label="Close"><X size={14} /></button>
        </div>
      </div>
      <div className="max-h-[calc(100vh-220px)] overflow-auto">
        {!dtoolsLinked && <p className="text-xs text-fg-2 px-4 py-3 m-0">This project isn't linked to D-Tools yet. Link and sync it from the project overview.</p>}
        {error && <p className="text-xs text-status-danger-fg px-4 py-3 m-0">{error}</p>}
        {preview && preview.counts.discontinuedOpen > 0 && (
          <div className="mx-3 mt-3 rounded-lg bg-status-danger-bg text-status-danger-fg text-xs px-3 py-2 flex gap-2">
            <AlertTriangle size={14} className="shrink-0 mt-0.5" />
            <div>{preview.counts.discontinuedOpen} discontinued product{preview.counts.discontinuedOpen === 1 ? '' : 's'} to resolve:{' '}
              {preview.discontinued.filter((d) => !d.resolved).map((d) => `${d.manufacturer} ${d.model}`).join(', ')}</div>
          </div>
        )}
        {preview && notDrawn.length === 0 && <p className="text-xs text-fg-3 px-4 py-3 m-0">Every D-Tools product line is on the drawings or marked.</p>}
        {notDrawn.map((l) => (
          <div key={l.lineKey} className={`px-4 py-2.5 border-b border-border-soft ${l.discontinued ? 'bg-status-danger-bg/30' : ''}`}>
            <div className="flex items-start gap-2">
              <div className="flex-1 min-w-0">
                <div className={`text-sm font-semibold truncate ${l.discontinued ? 'text-status-danger-fg' : 'text-fg'}`}>{l.manufacturer} {l.model}</div>
                <div className="text-xs text-fg-2 truncate">{l.description}</div>
                <div className="text-[11px] text-fg-3 truncate">Qty {fmtQty(l.dtoolsQty)}{l.dtoolsLocations.length ? ` · ${l.dtoolsLocations.join(', ')}` : ''}</div>
              </div>
              <CategoryChip category={l.category} />
            </div>
            {!ro && (
              <div className="flex items-center gap-1.5 mt-1.5">
                <select className="input-sm text-xs flex-1" value="" onChange={(e) => e.target.value && assign(l, e.target.value)} disabled={refs.length === 0}>
                  <option value="">{refs.length ? 'Assign to a reference…' : 'Add a reference first'}</option>
                  {refs.map((r) => <option key={r.id} value={r.id}>{r.tag ?? 'Misc'}{r.description ? ` · ${r.description}` : ''}</option>)}
                </select>
                <button className="btn-secondary text-[11px] py-1 px-2" onClick={() => mark(l, 'not_drawn_keep')} title="Licenses, spares, programming: never drawn">Keep, not drawn</button>
                {l.code !== 'REM' && <button className="btn-secondary text-[11px] py-1 px-2" onClick={() => mark(l, 'confirm_rem')} title="Remove it now, without waiting for every sheet to be done">Remove</button>}
                {markFor(l)?.mark === 'confirm_rem' && <button className="text-[11px] text-accent hover:underline" onClick={() => unmark(l)}>undo</button>}
              </div>
            )}
          </div>
        ))}
        {kept.length > 0 && (
          <div className="px-4 py-3">
            <div className="text-[11px] uppercase tracking-wide font-semibold text-fg-3 mb-1.5">Not drawn, kept ({kept.length})</div>
            {kept.map((l) => (
              <div key={l.lineKey} className="flex items-center gap-2 text-xs py-1">
                <span className="flex-1 truncate text-fg">{l.manufacturer} {l.model} <span className="text-fg-3">× {fmtQty(l.dtoolsQty)}</span>
                  {l.engineerNote && <span className="text-fg-2"> · {l.engineerNote}</span>}</span>
                {!ro && <button className="text-accent hover:underline" onClick={() => unmark(l)}>undo</button>}
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
