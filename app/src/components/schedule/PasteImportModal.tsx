// Paste rows from Excel: copy the cells (with or without a header row), paste,
// check how each column was read, fix the mapping if needed, then add them all.
import { useMemo, useState } from 'react';
import { AlertTriangle, ClipboardPaste } from 'lucide-react';
import { Modal } from '../Modal';
import {
  CATEGORIES, KINDS, shortDate, type ProfileLite, type ScheduleCategory, type ScheduleItemInput, type ScheduleKind,
} from '../../lib/projectSchedule';
import { buildRows, PASTE_FIELDS, readPaste, type PasteField } from '../../utils/schedulePaste';
import { KindIcon, OwnerAvatars, StatusPill } from './ScheduleShared';

export function PasteImportModal({ open, profiles, onClose, onImport }: {
  open: boolean;
  profiles: ProfileLite[];
  onClose: () => void;
  onImport: (rows: ScheduleItemInput[]) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [override, setOverride] = useState<PasteField[] | null>(null);
  const [defKind, setDefKind] = useState<ScheduleKind>('deliverable');
  const [defCategory, setDefCategory] = useState<ScheduleCategory | ''>('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsed = useMemo(() => readPaste(text), [text]);
  const columns = override && override.length === parsed.columns.length ? override : parsed.columns;
  const rows = useMemo(
    () => buildRows(parsed.cells, columns, profiles, { kind: defKind, category: defCategory || null }),
    [parsed.cells, columns, profiles, defKind, defCategory],
  );
  const good = rows.filter((r) => r.input.title);
  const flagged = rows.filter((r) => r.problems.length > 0).length;

  const reset = () => { setText(''); setOverride(null); setError(null); };
  const close = () => { reset(); onClose(); };

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      await onImport(good.map((r) => r.input));
      reset();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={close} title="Paste rows from Excel" wide>
      <div className="space-y-4">
        {parsed.cells.length === 0 ? (
          <>
            <p className="text-sm text-fg-2 m-0">
              Select the cells in Excel, copy, and paste here. A header row is optional. Without one, columns are read
              as <strong>Type, Category, Title, Owners, Start, Due, Status, Notes</strong>. A single column is read as titles.
            </p>
            <textarea
              autoFocus
              className="input font-mono text-xs"
              rows={10}
              placeholder="Paste here (Ctrl+V)"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span className="text-fg">
                <strong>{good.length}</strong> row{good.length === 1 ? '' : 's'} ready
                {parsed.hasHeader && <span className="text-fg-2"> (header row found)</span>}
              </span>
              {flagged > 0 && (
                <span className="inline-flex items-center gap-1 text-amber-700 text-xs font-semibold">
                  <AlertTriangle size={12} /> {flagged} with notes below
                </span>
              )}
              <button className="text-xs text-accent font-semibold ml-auto" onClick={reset}>Paste something else</button>
            </div>

            <div className="flex flex-wrap gap-3 text-xs text-fg-2 items-center">
              <span>When a row has no type or category, use</span>
              <select className="input-sm w-auto" value={defKind} onChange={(e) => setDefKind(e.target.value as ScheduleKind)}>
                {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
              </select>
              <select className="input-sm w-auto" value={defCategory} onChange={(e) => setDefCategory(e.target.value as ScheduleCategory | '')}>
                <option value="">No category</option>
                {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </div>

            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-fg-2 mb-1.5">How each column was read</div>
              <div className="flex flex-wrap gap-2">
                {columns.map((f, i) => (
                  <label key={i} className="flex flex-col text-[11px] text-fg-2 gap-0.5">
                    <span className="truncate max-w-[130px]" title={parsed.cells[0]?.[i]}>
                      Col {i + 1}: <em>{(parsed.cells[0]?.[i] ?? '').slice(0, 16) || 'empty'}</em>
                    </span>
                    <select
                      className="input-sm w-[130px]"
                      value={f}
                      onChange={(e) => {
                        const next = [...columns];
                        const val = e.target.value as PasteField;
                        // A field maps from one column; free it elsewhere.
                        if (val !== 'skip') next.forEach((x, j) => { if (x === val && j !== i) next[j] = 'skip'; });
                        next[i] = val;
                        setOverride(next);
                      }}
                    >
                      {PASTE_FIELDS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                    </select>
                  </label>
                ))}
              </div>
            </div>

            <div className="border border-border rounded-lg overflow-hidden max-h-[38vh] overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-surface">
                  <tr className="text-left text-[10px] uppercase tracking-wider text-fg-2">
                    <th className="px-2 py-1.5">Type</th>
                    <th className="px-2 py-1.5">Title</th>
                    <th className="px-2 py-1.5">Category</th>
                    <th className="px-2 py-1.5">Owners</th>
                    <th className="px-2 py-1.5">Start</th>
                    <th className="px-2 py-1.5">Due</th>
                    <th className="px-2 py-1.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((r, i) => (
                    <tr key={i} className={!r.input.title ? 'opacity-50' : ''}>
                      <td className="px-2 py-1.5"><span className="inline-flex items-center gap-1"><KindIcon kind={r.input.kind} size={11} />{KINDS.find((k) => k.value === r.input.kind)?.label}</span></td>
                      <td className="px-2 py-1.5">
                        <div className="font-medium text-fg">{r.input.title || <em>no title</em>}</div>
                        {r.problems.map((p, j) => <div key={j} className="text-[10px] text-amber-700">{p}</div>)}
                      </td>
                      <td className="px-2 py-1.5 text-fg-2">{CATEGORIES.find((c) => c.value === r.input.category)?.label ?? '—'}</td>
                      <td className="px-2 py-1.5"><OwnerAvatars ids={r.input.ownerIds} external={r.input.externalOwner} profiles={profiles} max={2} /></td>
                      <td className="px-2 py-1.5 font-mono text-fg-2">{shortDate(r.input.startDate)}</td>
                      <td className="px-2 py-1.5 font-mono text-fg-2">{shortDate(r.input.dueDate)}</td>
                      <td className="px-2 py-1.5"><StatusPill status={r.input.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-fg-2 m-0">
              Owner names that don't match a Project Tools user go in the "outside Instrata" owner field.
            </p>
          </>
        )}

        {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</div>}

        <div className="flex justify-end gap-2 pt-3 border-t border-border">
          <button className="btn-secondary text-sm" onClick={close}>Cancel</button>
          <button className="btn-primary text-sm" disabled={good.length === 0 || saving} onClick={submit}>
            <ClipboardPaste size={14} /> {saving ? 'Adding…' : `Add ${good.length} row${good.length === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </Modal>
  );
}
