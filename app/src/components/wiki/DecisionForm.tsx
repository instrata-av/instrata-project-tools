// Add / edit form for one wiki decision. Shared by the room view (WikiRoomDetail)
// and the wiki page's Decisions card (ProjectDecisionsCard).
import { useState } from 'react';
import { Check, X } from 'lucide-react';
import { Field } from './wikiUi';
import { DECISION_KINDS, type DecisionKind, type WikiDecision } from '../../lib/projectWiki';

export function DecisionForm({ initial, onSubmit, onCancel }: {
  initial?: WikiDecision;
  onSubmit: (d: { kind: DecisionKind; title: string; rationale: string; sourceRef: string | null; assumptionConfirmed: boolean | null }) => void;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState<DecisionKind>(initial?.kind ?? 'rationale');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [rationale, setRationale] = useState(initial?.rationale ?? '');
  const [sourceRef, setSourceRef] = useState(initial?.sourceRef ?? '');
  const [confirmed, setConfirmed] = useState<boolean | null>(initial?.assumptionConfirmed ?? null);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim()) return;
        onSubmit({ kind, title: title.trim(), rationale, sourceRef: sourceRef.trim() || null, assumptionConfirmed: kind === 'assumption' ? (confirmed ?? false) : null });
      }}
      className="space-y-3"
    >
      <div className="grid grid-cols-3 gap-3">
        <Field label="Kind">
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value as DecisionKind)}>
            {DECISION_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
          </select>
        </Field>
        <Field label="Decision (one line)" required className="col-span-2">
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="3 transmitters, 4 receivers" required autoFocus />
        </Field>
      </div>
      <Field label="Rationale" hint="Why. This is the field future readers search for.">
        <textarea className="input" rows={4} value={rationale} onChange={(e) => setRationale(e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-3 items-end">
        <Field label="Source reference" hint="Consultant doc, sheet number, spec section">
          <input className="input" value={sourceRef} onChange={(e) => setSourceRef(e.target.value)} placeholder="AV-201 Rev 3 / 27 41 16 §2.3" />
        </Field>
        {kind === 'assumption' && (
          <label className="flex items-center gap-2 text-sm text-fg pb-2.5">
            <input type="checkbox" checked={!!confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            Assumption confirmed by a human
          </label>
        )}
      </div>
      <div className="flex gap-2 justify-end">
        <button type="button" onClick={onCancel} className="btn-secondary text-sm"><X size={14} /> Cancel</button>
        <button type="submit" className="btn-primary text-sm"><Check size={14} /> {initial ? 'Save' : 'Add decision'}</button>
      </div>
    </form>
  );
}
