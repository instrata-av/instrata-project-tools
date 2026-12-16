// Where a reference is placed: in typicals (applies to every room of the typical)
// or single rooms, with a count per typical room / room, and the sheets it shows on.
import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Modal } from '../Modal';
import { natSort, refProgress, typicalCounter, type Placement, type PlacementSheet, type Ref } from '../../lib/drawings';
import { useDrawings } from './useDrawingSet';
import { NumberCell } from './cells';

export function PlacementEditor({ refRow, onClose, defaultTarget }: { refRow: Ref; onClose: () => void; defaultTarget?: string }) {
  const { data, perms, insert, update, remove } = useDrawings();
  const ro = !perms.canEdit;
  const [target, setTarget] = useState(defaultTarget ?? '');
  const count0 = useMemo(() => typicalCounter(data), [data]);
  const progress = refProgress(refRow, data.placements, count0);
  const [count, setCount] = useState('1');
  const placements = data.placements.filter((p) => p.refId === refRow.id);
  const sheets = useMemo(() => [...data.sheets].sort((a, b) => a.sortOrder - b.sortOrder || natSort(a.number, b.number)), [data.sheets]);
  const typicals = [...data.typicals].sort((a, b) => natSort(a.code, b.code));
  const rooms = [...data.rooms].sort((a, b) => natSort(a.roomNumber ?? a.roomName, b.roomNumber ?? b.roomName));
  const used = new Set(placements.map((p) => p.typicalId ?? p.roomId));

  const add = async () => {
    if (!target) return;
    const [kind, id] = target.split(':');
    const n = parseFloat(count);
    await insert<Placement>('dw_placements', {
      refId: refRow.id, typicalId: kind === 't' ? id : null, roomId: kind === 'r' ? id : null, count: Number.isFinite(n) && n > 0 ? n : 1,
    });
    setTarget(''); setCount('1');
  };

  const label = (p: Placement) => {
    if (p.typicalId) {
      const t = data.typicals.find((x) => x.id === p.typicalId);
      return { name: `${t?.code ?? '?'}${t?.name ? ` · ${t.name}` : ''}`, rooms: count0(p.typicalId) };
    }
    const r = data.rooms.find((x) => x.id === p.roomId);
    return { name: `${r?.roomNumber ?? ''} ${r?.roomName ?? ''}`.trim(), rooms: 1 };
  };

  const toggleSheet = (p: Placement, sheetId: string) => {
    const link = data.placementSheets.find((ps) => ps.placementId === p.id && ps.sheetId === sheetId);
    if (link) void remove('dw_placement_sheets', link.id);
    else void insert<PlacementSheet>('dw_placement_sheets', { placementId: p.id, sheetId });
  };

  return (
    <Modal open onClose={onClose} title={`Placements of ${refRow.tag ?? 'misc material'}${refRow.description ? ` · ${refRow.description}` : ''}`} wide>
      <p className="text-sm text-fg-2 mt-0 mb-3">
        A typical placement counts once per room of that typical. Drawing qty of each product = qty each × count × rooms.
        {progress.target > 0 && <> <strong className={progress.unplaced > 0 ? 'text-status-warn-fg' : 'text-status-success-fg'}>
          {progress.placed} of {progress.target} placed{progress.unplaced > 0 ? `, ${progress.unplaced} to go` : ''}.</strong></>}
      </p>
      {placements.length === 0 && <p className="text-sm text-fg-3">Not placed anywhere yet, so it counts as 0.</p>}
      <div className="space-y-3">
        {placements.map((p) => {
          const l = label(p);
          const on = new Set(data.placementSheets.filter((ps) => ps.placementId === p.id).map((ps) => ps.sheetId));
          return (
            <div key={p.id} className="border border-border rounded-lg p-3">
              <div className="flex items-center gap-3">
                <div className="font-semibold text-sm text-accent flex-1">{l.name}
                  <span className="ml-2 text-xs font-normal text-fg-3">{p.typicalId ? `${l.rooms} room${l.rooms === 1 ? '' : 's'}` : 'single room'}</span>
                </div>
                <span className="text-xs text-fg-2">Count {p.typicalId ? 'per room' : ''}</span>
                <div className="w-16"><NumberCell value={p.count} min={0.001} readOnly={ro} onCommit={(n) => n > 0 && update<Placement>('dw_placements', p.id, { count: n })} /></div>
                {!ro && <button className="text-fg-3 hover:text-status-danger-fg" title="Remove placement" onClick={() => remove('dw_placements', p.id)}><Trash2 size={14} /></button>}
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                {sheets.length === 0 && <span className="text-xs text-fg-3">Add sheets on Sheets & Revisions to record where it's drawn.</span>}
                {sheets.map((s) => (
                  <button key={s.id} disabled={ro} onClick={() => toggleSheet(p, s.id)} title={s.title}
                    className={`text-[11px] px-2 py-0.5 rounded-full border ${on.has(s.id) ? 'bg-accent text-surface-2 border-accent' : 'border-border text-fg-2 hover:border-accent'}`}>
                    {s.number}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      {!ro && (
        <div className="flex items-center gap-2 mt-4 pt-3 border-t border-border">
          <select className="input-sm flex-1" value={target} onChange={(e) => {
            setTarget(e.target.value);
            const [kind, id] = e.target.value.split(':');
            const rooms = kind === 't' ? count0(id) : 1;
            if (progress.unplaced > 0 && rooms > 0) setCount(String(Math.max(1, Math.floor(progress.unplaced / rooms))));
          }}>
            <option value="">Add a placement…</option>
            {typicals.length > 0 && (
              <optgroup label="Typicals">
                {typicals.filter((t) => !used.has(t.id)).map((t) => (
                  <option key={t.id} value={`t:${t.id}`}>{t.code}{t.name ? ` · ${t.name}` : ''} ({count0(t.id)} room{count0(t.id) === 1 ? '' : 's'})</option>
                ))}
              </optgroup>
            )}
            {rooms.length > 0 && (
              <optgroup label="Rooms">
                {rooms.filter((r) => !used.has(r.id)).map((r) => (
                  <option key={r.id} value={`r:${r.id}`}>{r.roomNumber ?? ''} {r.roomName}</option>
                ))}
              </optgroup>
            )}
          </select>
          <input className="input-sm w-20 text-right" value={count} onChange={(e) => setCount(e.target.value)} title="Count (per room for a typical)" />
          <button className="btn-primary text-sm" onClick={add} disabled={!target}><Plus size={14} /> Add</button>
        </div>
      )}
      {data.typicals.length === 0 && data.rooms.length === 0 && (
        <p className="text-xs text-fg-3 mt-3">Add typicals and rooms on Rooms & Typicals first.</p>
      )}
    </Modal>
  );
}
