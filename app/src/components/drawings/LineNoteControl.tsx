// v0.2 line notes (spec §7.3): the engineer's reason and note for a product line
// in the scrub, keyed by product ('MANUFACTURER|MODEL'), never by tag, so a
// renumber in CAD keeps it. Drawn products can be REP (replaces a D-Tools item),
// OFE, BBO or a plain note; undrawn D-Tools products can be KEEP (kept, not
// drawn) or a plain note. Saving re-runs the live comparison.
import { useState } from 'react';
import { MessageSquarePlus, Pencil, Trash2, Loader2 } from 'lucide-react';
import type { ScrubLine } from '../../lib/drawingScrub';
import { deleteLineNote, productKey, saveLineNote, type LineNoteRow, type NoteCode } from '../../lib/cadSnapshots';

const CODE_LABEL: Record<NoteCode, string> = {
  REP: 'Replaces a D-Tools item', OFE: 'Owner furnished', BBO: 'By others', KEEP: 'Keep, not drawn', NOTE: 'Note only',
};
const REASONS = [
  { key: 'discontinued', label: 'Discontinued' }, { key: 'wrong_item', label: 'Wrong item' },
  { key: 'better_fit', label: 'Better fit' }, { key: 'other', label: 'Other' },
] as const;

export function LineNoteControl({ setId, line, note, dtoolsProducts, readOnly, onSaved, onError }: {
  setId: string;
  line: ScrubLine;
  note: LineNoteRow | undefined;
  /** D-Tools products a REP can replace ('MANUFACTURER|MODEL' → label). */
  dtoolsProducts: { key: string; label: string }[];
  readOnly: boolean;
  onSaved: () => void;
  onError: (msg: string) => void;
}) {
  const drawn = line.drawingQty > 0 && line.side !== 'remove';
  const codes: NoteCode[] = drawn ? ['NOTE', 'REP', 'OFE', 'BBO'] : ['NOTE', 'KEEP'];
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState<NoteCode>(note?.code ?? (drawn ? 'NOTE' : 'KEEP'));
  const [reason, setReason] = useState<LineNoteRow['reason']>(note?.reason ?? 'discontinued');
  const [replaces, setReplaces] = useState(note?.replacesItemKey ?? '');
  const [text, setText] = useState(note?.note ?? '');

  const save = async () => {
    setBusy(true);
    try {
      await saveLineNote(setId, {
        lineKey: productKey(line.manufacturer, line.model), code,
        reason: code === 'REP' ? reason : null, replacesItemKey: code === 'REP' ? (replaces || null) : null, note: text,
      });
      setOpen(false);
      onSaved();
    } catch (e) { onError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (!note) return;
    setBusy(true);
    try { await deleteLineNote(note.id); setOpen(false); onSaved(); }
    catch (e) { onError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  if (!open) {
    return (
      <div className="mt-1 text-xs">
        {note && (
          <div className="text-fg-2">
            <span className="font-semibold text-accent">{note.code === 'NOTE' ? 'Note' : note.code}</span>
            {note.code === 'REP' && note.replacesItemKey && <> · replaces {note.replacesItemKey.replace('|', ' ')}</>}
            {note.note && <> · “{note.note}”</>}
          </div>
        )}
        {!readOnly && (
          <button className="text-accent hover:underline inline-flex items-center gap-1 mt-0.5" onClick={() => setOpen(true)}>
            {note ? <><Pencil size={11} /> Edit note</> : <><MessageSquarePlus size={11} /> Add note</>}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="mt-1 p-2 rounded-lg border border-border bg-surface space-y-1.5 text-xs w-60">
      <select className="input-sm w-full text-xs" value={code} onChange={(e) => setCode(e.target.value as NoteCode)}>
        {codes.map((c) => <option key={c} value={c}>{CODE_LABEL[c]}</option>)}
      </select>
      {code === 'REP' && <>
        <select className="input-sm w-full text-xs" value={replaces} onChange={(e) => setReplaces(e.target.value)}>
          <option value="">Which D-Tools item?</option>
          {dtoolsProducts.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
        </select>
        <select className="input-sm w-full text-xs" value={reason ?? 'other'} onChange={(e) => setReason(e.target.value as LineNoteRow['reason'])}>
          {REASONS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
        </select>
      </>}
      <textarea className="input text-xs h-14" placeholder="Why (goes to pre-sales)" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="flex items-center gap-1.5">
        <button className="btn-primary text-xs py-1 px-2.5 disabled:opacity-50" disabled={busy || (code === 'REP' && !replaces)} onClick={save}>
          {busy && <Loader2 size={11} className="animate-spin" />} Save
        </button>
        <button className="btn-secondary text-xs py-1 px-2.5" onClick={() => setOpen(false)} disabled={busy}>Cancel</button>
        {note && <button className="ml-auto text-fg-3 hover:text-status-danger-fg" title="Delete the note" onClick={remove} disabled={busy}><Trash2 size={13} /></button>}
      </div>
    </div>
  );
}
