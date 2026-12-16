// Sheets & Revisions (spec §7.3): the set's sheet list (paste a sheet index from
// Excel to seed it) and its revision block, with the sheets each revision touched.
import { useMemo, useState } from 'react';
import { Plus, ClipboardPaste, Trash2 } from 'lucide-react';
import { Modal } from '../Modal';
import {
  SHEET_TYPES, WORK_STATUS, dropHeader, guessSheetType, natSort,
  type Revision, type RevisionSheet, type Sheet, type SheetType, type WorkStatus,
} from '../../lib/drawings';
import { useDrawings } from './useDrawingSet';
import { PasteModal, SectionHeader, SelectCell, TextCell } from './cells';
import { useAuth } from '../../contexts/AuthContext';

export function SheetsRevisionsTab() {
  const { data, perms, insert, update, remove, set } = useDrawings();
  const { user } = useAuth();
  const ro = !perms.canEdit;
  const [pasteOpen, setPasteOpen] = useState(false);
  const [newSheet, setNewSheet] = useState({ number: '', title: '' });
  const [touchFor, setTouchFor] = useState<Revision | null>(null);

  const sheets = useMemo(() => [...data.sheets].sort((a, b) => a.sortOrder - b.sortOrder || natSort(a.number, b.number)), [data.sheets]);
  const revisions = useMemo(() => [...data.revisions].sort((a, b) => a.sortOrder - b.sortOrder), [data.revisions]);
  const revOrder = new Map(revisions.map((r, i) => [r.id, i]));
  const latestRev = (sheetId: string) => {
    const touched = data.revisionSheets.filter((rs) => rs.sheetId === sheetId).map((rs) => rs.revisionId);
    const best = touched.sort((a, b) => (revOrder.get(b) ?? 0) - (revOrder.get(a) ?? 0))[0];
    return revisions.find((r) => r.id === best)?.revLabel ?? '';
  };
  const nextOrder = () => (sheets.at(-1)?.sortOrder ?? 0) + 10;

  const addSheet = async () => {
    if (!newSheet.number.trim()) return;
    const saved = await insert<Sheet>('dw_sheets', {
      setId: set.id, number: newSheet.number.trim(), title: newSheet.title.trim(),
      sheetType: guessSheetType(newSheet.number, newSheet.title), sortOrder: nextOrder(),
    });
    if (saved) setNewSheet({ number: '', title: '' });
  };

  const importIndex = async (rows: string[][]) => {
    const body = dropHeader(rows, /sheet\s*(number|no)|title/i);
    const byNumber = new Map(sheets.map((s) => [s.number.toUpperCase(), s]));
    const fresh: Record<string, unknown>[] = [];
    let order = nextOrder();
    for (const [num, title = ''] of body) {
      if (!num) continue;
      const existing = byNumber.get(num.toUpperCase());
      if (existing) {
        if (title && title !== existing.title) await update<Sheet>('dw_sheets', existing.id, { title });
        continue;
      }
      fresh.push({ setId: set.id, number: num, title, sheetType: guessSheetType(num, title), sortOrder: order });
      byNumber.set(num.toUpperCase(), {} as Sheet);
      order += 10;
    }
    if (fresh.length) await insert<Sheet>('dw_sheets', fresh);
  };

  const setStatus = (s: Sheet, workStatus: WorkStatus) =>
    update<Sheet>('dw_sheets', s.id, workStatus === 'done'
      ? { workStatus, doneBy: user?.id ?? null, doneAt: new Date().toISOString() }
      : { workStatus, doneBy: null, doneAt: null });

  const addRevision = () => insert<Revision>('dw_revisions', {
    setId: set.id, revLabel: String(revisions.length), description: revisions.length === 0 ? 'Initial issue' : '',
    revDate: new Date().toISOString().slice(0, 10), sortOrder: (revisions.at(-1)?.sortOrder ?? 0) + 10,
  });

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[3fr_2fr] gap-5">
      {/* Sheets */}
      <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden">
        <SectionHeader title="Sheets" count={sheets.length}
          actions={!ro && (
            <button className="btn-secondary text-xs py-1.5 px-3" onClick={() => setPasteOpen(true)}>
              <ClipboardPaste size={12} /> Paste sheet index
            </button>
          )}>
          <span className="text-xs text-fg-3">{sheets.filter((s) => s.workStatus === 'done').length} done</span>
        </SectionHeader>
        <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[640px]">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wide text-fg-3 border-b border-border">
              <th className="px-3 py-2 w-24">Number</th><th className="px-3 py-2">Title</th>
              <th className="px-3 py-2 w-36">Type</th><th className="px-3 py-2 w-36">Status</th>
              <th className="px-3 py-2 w-16">Rev</th><th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {sheets.map((s) => (
              <tr key={s.id} className="border-b border-border-soft hover:bg-surface/60">
                <td className="px-2 py-0.5"><TextCell value={s.number} readOnly={ro} onCommit={(v) => v.trim() && update<Sheet>('dw_sheets', s.id, { number: v.trim() })} className="font-semibold" /></td>
                <td className="px-2 py-0.5"><TextCell value={s.title} readOnly={ro} onCommit={(v) => update<Sheet>('dw_sheets', s.id, { title: v })} /></td>
                <td className="px-2 py-0.5"><SelectCell<SheetType> value={s.sheetType} options={SHEET_TYPES} readOnly={ro} onChange={(v) => v && update<Sheet>('dw_sheets', s.id, { sheetType: v })} /></td>
                <td className="px-2 py-0.5">
                  <div className="flex items-center gap-1.5">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${WORK_STATUS.find((w) => w.key === s.workStatus)?.dot}`} />
                    <SelectCell<WorkStatus> value={s.workStatus} options={WORK_STATUS} readOnly={ro} onChange={(v) => v && setStatus(s, v)} />
                  </div>
                </td>
                <td className="px-3 py-0.5 text-xs text-fg-2">{latestRev(s.id)}</td>
                <td className="pr-2">
                  {!ro && <button className="text-fg-3 hover:text-status-danger-fg" title="Delete sheet"
                    onClick={() => window.confirm(`Delete sheet ${s.number}? Its placements and room references to it go too.`) && remove('dw_sheets', s.id)}>
                    <Trash2 size={14} /></button>}
                </td>
              </tr>
            ))}
            {!ro && (
              <tr>
                <td className="px-2 py-1.5"><input className="input-sm w-full" placeholder="AV101" value={newSheet.number}
                  onChange={(e) => setNewSheet((n) => ({ ...n, number: e.target.value }))} onKeyDown={(e) => e.key === 'Enter' && addSheet()} /></td>
                <td className="px-2 py-1.5" colSpan={4}><input className="input-sm w-full" placeholder="Equipment Plan - Level 1" value={newSheet.title}
                  onChange={(e) => setNewSheet((n) => ({ ...n, title: e.target.value }))} onKeyDown={(e) => e.key === 'Enter' && addSheet()} /></td>
                <td className="pr-2"><button className="text-accent" title="Add sheet" onClick={addSheet}><Plus size={16} /></button></td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
        {sheets.length === 0 && <p className="text-sm text-fg-3 px-4 py-3 m-0">No sheets yet. Paste the sheet index from the cover sheet to start.</p>}
      </div>

      {/* Revisions */}
      <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden self-start">
        <SectionHeader title="Revisions" count={revisions.length}
          actions={!ro && <button className="btn-secondary text-xs py-1.5 px-3" onClick={addRevision}><Plus size={12} /> Revision</button>} />
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wide text-fg-3 border-b border-border">
              <th className="px-3 py-2 w-14">Rev</th><th className="px-3 py-2 w-32">Date</th><th className="px-3 py-2">Description</th>
              <th className="px-3 py-2 w-20">Issued for</th><th className="px-3 py-2 w-20">Sheets</th><th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {revisions.map((r) => {
              const touched = data.revisionSheets.filter((rs) => rs.revisionId === r.id).length;
              return (
                <tr key={r.id} className="border-b border-border-soft">
                  <td className="px-2 py-0.5"><TextCell value={r.revLabel} readOnly={ro} onCommit={(v) => v.trim() && update<Revision>('dw_revisions', r.id, { revLabel: v.trim() })} /></td>
                  <td className="px-2 py-0.5">
                    {ro ? <span className="text-[13px] px-1.5">{r.revDate ?? ''}</span> : (
                      <input type="date" className="bg-transparent text-[13px] px-1 py-1 text-fg" value={r.revDate ?? ''}
                        onChange={(e) => update<Revision>('dw_revisions', r.id, { revDate: e.target.value || null })} />
                    )}
                  </td>
                  <td className="px-2 py-0.5"><TextCell value={r.description} readOnly={ro} onCommit={(v) => update<Revision>('dw_revisions', r.id, { description: v })} /></td>
                  <td className="px-2 py-0.5"><TextCell value={r.issuedFor} readOnly={ro} placeholder="IFC" onCommit={(v) => update<Revision>('dw_revisions', r.id, { issuedFor: v || null })} /></td>
                  <td className="px-3 py-0.5">
                    <button className="text-xs text-accent hover:underline" onClick={() => setTouchFor(r)}>{touched || (ro ? '0' : 'Pick')}</button>
                  </td>
                  <td className="pr-2">{!ro && <button className="text-fg-3 hover:text-status-danger-fg" title="Delete revision"
                    onClick={() => window.confirm(`Delete revision ${r.revLabel}?`) && remove('dw_revisions', r.id)}><Trash2 size={14} /></button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {revisions.length === 0 && <p className="text-sm text-fg-3 px-4 py-3 m-0">No revisions yet.</p>}
      </div>

      <PasteModal open={pasteOpen} onClose={() => setPasteOpen(false)} title="Paste sheet index"
        columns={['Sheet number', 'Sheet title']} onImport={importIndex}
        hint="Existing sheet numbers get their title updated; new ones are added in order. The sheet type is guessed from the title." />
      {touchFor && <TouchedSheetsModal revision={touchFor} sheets={sheets} onClose={() => setTouchFor(null)} />}
    </div>
  );
}

function TouchedSheetsModal({ revision, sheets, onClose }: { revision: Revision; sheets: Sheet[]; onClose: () => void }) {
  const { data, perms, insert, remove } = useDrawings();
  const links = data.revisionSheets.filter((rs) => rs.revisionId === revision.id);
  const linked = new Map(links.map((l) => [l.sheetId, l]));
  const toggle = (s: Sheet) => {
    const l = linked.get(s.id);
    if (l) void remove('dw_revision_sheets', l.id);
    else void insert<RevisionSheet>('dw_revision_sheets', { revisionId: revision.id, sheetId: s.id });
  };
  return (
    <Modal open onClose={onClose} title={`Sheets touched by revision ${revision.revLabel}`}>
      <div className="flex gap-2 mb-2">
        {perms.canEdit && <>
          <button className="btn-secondary text-xs py-1 px-2" onClick={() => insert<RevisionSheet>('dw_revision_sheets',
            sheets.filter((s) => !linked.has(s.id)).map((s) => ({ revisionId: revision.id, sheetId: s.id })))}>All</button>
          <button className="btn-secondary text-xs py-1 px-2" onClick={() => remove('dw_revision_sheets', links.map((l) => l.id))}>None</button>
        </>}
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 max-h-[60vh] overflow-auto">
        {sheets.map((s) => (
          <label key={s.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={linked.has(s.id)} disabled={!perms.canEdit} onChange={() => toggle(s)} />
            <span className="font-semibold">{s.number}</span><span className="text-fg-2 truncate">{s.title}</span>
          </label>
        ))}
      </div>
    </Modal>
  );
}
