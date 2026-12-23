import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, MessageSquareWarning, StickyNote } from 'lucide-react';
import { useStore } from '../store';
import { Modal } from './Modal';
import { StatusBadge } from './StatusBadge';
import { NewRFIForm } from './NewRFIForm';
import { findBoMMatch, rfisForItem } from '../utils/submittalRfis';
import type { SubmittalItem } from '../types';

type Tab = 'notes' | 'rfi';

const plusDaysISO = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().split('T')[0];
};

/**
 * A submittal line's Notes | RFI modal. A note is the line's plain note (it
 * prints under the item on the PDF). An RFI is a normal project RFI — next
 * number, tracked in the RFI log — linked back to this line, with the line's
 * product pre-selected (or filled in as a custom product when the line isn't
 * in the BoM). Its RFIs also print under the item on the PDF.
 */
export function SubmittalItemNotesModal({
  item, projectId, canEditNote, canLogRfi, lineage, onSaveNote, onClose,
}: {
  item: SubmittalItem;
  projectId: string;
  /** False once the revision is submitted (frozen). */
  canEditNote: boolean;
  /** RFIs are project records, so they can still be raised on a frozen line. */
  canLogRfi: boolean;
  /** The line plus its earlier-revision copies, so RFIs raised before a
   *  Revise still show. */
  lineage?: (itemId: string) => string[];
  onSaveNote: (next: string) => void;
  onClose: () => void;
}) {
  const allRfis = useStore((s) => s.rfis);
  const allBoM = useStore((s) => s.projectBoM);
  const linked = rfisForItem(allRfis, item.id, lineage);
  const [tab, setTab] = useState<Tab>(linked.some((r) => r.status === 'Open') ? 'rfi' : 'notes');
  const [draft, setDraft] = useState(item.notes);
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [justCreated, setJustCreated] = useState<string | null>(null);

  const label = `${item.manufacturer} ${item.model}`.trim();
  const bomMatch = findBoMMatch(allBoM.filter((b) => b.projectId === projectId), item);
  const noteDirty = draft.trim() !== item.notes.trim();

  const close = () => {
    if (busy) return;
    if (noteDirty && !confirm('Discard your unsaved note?')) return;
    onClose();
  };

  const saveNote = () => {
    onSaveNote(draft.trim());
    onClose();
  };

  const tabClass = (t: Tab) =>
    `inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-md transition-colors ${
      tab === t ? 'bg-surface-2 text-accent shadow-sm' : 'text-text-secondary hover:text-accent'
    }`;

  return (
    <Modal open onClose={close} title={label} wide>
      <div className="flex items-center justify-between gap-3 mb-4">
        <div className="inline-flex p-1 rounded-lg bg-surface border border-border" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'notes'} onClick={() => setTab('notes')} className={tabClass('notes')}>
            <StickyNote size={14} /> Notes
          </button>
          <button type="button" role="tab" aria-selected={tab === 'rfi'} onClick={() => setTab('rfi')} className={tabClass('rfi')}>
            <MessageSquareWarning size={14} /> RFI
            {linked.length > 0 && <span className="text-xs text-text-secondary">({linked.length})</span>}
          </button>
        </div>
        <span className="text-xs text-text-secondary">Notes and RFIs print under this item on the PDF.</span>
      </div>

      {tab === 'notes' && (
        <div className="space-y-4">
          <label className="block">
            <span className="text-sm font-medium text-text-primary">Note</span>
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={5}
              disabled={!canEditNote}
              autoFocus
              placeholder="e.g. White finish to match ceiling"
              className="input mt-1.5 resize-y"
            />
          </label>
          <div className="flex justify-end gap-3 pt-4 border-t border-border">
            <button type="button" onClick={close} className="btn-secondary">Cancel</button>
            {canEditNote && (
              <button type="button" onClick={saveNote} disabled={!noteDirty} className="btn-primary disabled:opacity-60">Save note</button>
            )}
          </div>
        </div>
      )}

      {tab === 'rfi' && (
        <div className="space-y-4">
          {linked.length > 0 && (
            <div className="rounded-lg border border-border divide-y divide-border">
              {linked.map((r) => (
                <div key={r.id} className={`flex items-center gap-3 px-3 py-2 ${r.id === justCreated ? 'bg-orange/5' : ''}`}>
                  <span className="font-mono text-xs font-semibold text-accent">{r.number}</span>
                  <span className="flex-1 min-w-0 truncate text-sm text-text-primary" title={r.subject}>{r.subject}</span>
                  <StatusBadge status={r.status} />
                  <Link
                    to={`/projects/${projectId}/rfis?rfi=${r.id}`}
                    className="inline-flex items-center gap-1 text-xs text-text-secondary hover:text-accent"
                    title="Open in the RFI log"
                  >
                    Open <ExternalLink size={11} />
                  </Link>
                </div>
              ))}
            </div>
          )}
          {justCreated && (
            <p className="text-sm text-green-700 mb-0">
              {linked.find((r) => r.id === justCreated)?.number ?? 'RFI'} added to the RFI log. You can log another below.
            </p>
          )}
          {canLogRfi ? (
            <>
              <h3 className="text-sm font-semibold text-accent mb-0 pt-1">New RFI</h3>
              <NewRFIForm
                key={formKey}
                projectId={projectId}
                submittalItemId={item.id}
                initial={{
                  subject: label,
                  responseDue: plusDaysISO(7),
                  productRef: bomMatch?.id,
                  productLabel: bomMatch ? `${bomMatch.manufacturer} ${bomMatch.model}`.trim() : label,
                }}
                onCreated={(id) => { setJustCreated(id); setFormKey((k) => k + 1); }}
                onCancel={close}
                onBusyChange={setBusy}
              />
            </>
          ) : (
            <p className="text-sm text-text-secondary m-0">Only project team members can log RFIs.</p>
          )}
        </div>
      )}
    </Modal>
  );
}
