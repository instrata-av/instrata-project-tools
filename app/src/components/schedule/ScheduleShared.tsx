// Pieces shared by the schedule list, Gantt and calendar: status pill, health
// flag, owner avatars and picker, and the edit dialog.
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Clock, Diamond, FileText, ListTodo, Trash2, UserPlus, X } from 'lucide-react';
import { Modal } from '../Modal';
import {
  CATEGORIES, KINDS, STATUSES_FOR_KIND, healthOf, initials, normalizeDates, statusDef, statusForKind,
  type ProfileLite, type ScheduleCategory, type ScheduleItem, type ScheduleKind, type ScheduleStatus,
} from '../../lib/projectSchedule';

export function StatusPill({ status }: { status: ScheduleStatus }) {
  const s = statusDef(status);
  return (
    <span
      className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap"
      style={{ background: s.bg, color: s.fg }}
    >
      {s.label}
    </span>
  );
}

/** Small flag for open rows that are late or due within the at-risk window. */
export function HealthFlag({ item }: { item: Pick<ScheduleItem, 'status' | 'dueDate'> }) {
  const h = healthOf(item);
  if (h === 'overdue') {
    return <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700"><AlertTriangle size={11} /> Overdue</span>;
  }
  if (h === 'at_risk') {
    return <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700"><Clock size={11} /> Due soon</span>;
  }
  return null;
}

export function KindIcon({ kind, size = 13 }: { kind: ScheduleKind; size?: number }) {
  if (kind === 'milestone') return <Diamond size={size} className="text-accent" />;
  if (kind === 'deliverable') return <FileText size={size} className="text-blue" />;
  return <ListTodo size={size} className="text-fg-2" />;
}

export function OwnerAvatars({ ids, external, profiles, max = 3, compact }: {
  ids: string[]; external: string; profiles: ProfileLite[]; max?: number;
  /** Avatars only: no name beside a single owner, nothing when unassigned. */
  compact?: boolean;
}) {
  const people = ids.map((id) => profiles.find((p) => p.id === id)).filter(Boolean) as ProfileLite[];
  const shown = people.slice(0, max);
  const extra = people.length - shown.length;
  if (people.length === 0 && !external) return compact ? null : <span className="text-xs text-fg-3">Unassigned</span>;
  if (compact && people.length === 0) {
    return <span className="text-[10px] px-1.5 py-0.5 rounded bg-orange/10 text-orange-dark font-medium truncate max-w-[90px]" title={external}>{external}</span>;
  }
  return (
    <span className="inline-flex items-center gap-1.5 min-w-0">
      {shown.length > 0 && (
        <span className="inline-flex -space-x-1.5">
          {shown.map((p) => (
            <span
              key={p.id}
              title={p.name}
              className="w-6 h-6 rounded-full bg-navy text-white text-[10px] font-bold flex items-center justify-center ring-2 ring-white"
            >
              {initials(p.name)}
            </span>
          ))}
          {extra > 0 && (
            <span className="w-6 h-6 rounded-full bg-surface text-fg-2 text-[10px] font-bold flex items-center justify-center ring-2 ring-white">
              +{extra}
            </span>
          )}
        </span>
      )}
      {people.length === 1 && !external && !compact && <span className="text-xs text-fg truncate">{people[0].name}</span>}
      {external && !compact && (
        <span className="text-[11px] px-1.5 py-0.5 rounded bg-orange/10 text-orange-dark font-medium truncate" title="Outside Instrata">
          {external}
        </span>
      )}
    </span>
  );
}

/** Button that shows the owners and opens a picker: tick Project Tools users,
 *  and type an outside party (GC, consultant) underneath. */
export function OwnerPicker({ ids, external, profiles, onChange, disabled }: {
  ids: string[];
  external: string;
  profiles: ProfileLite[];
  onChange: (ids: string[], external: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [ext, setExt] = useState(external);
  // Fixed position, so the popover isn't clipped by a scrolling table.
  const [pos, setPos] = useState<React.CSSProperties>({});
  const ref = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => { setExt(external); }, [external]);
  useEffect(() => {
    if (!open) return;
    const finish = () => {
      setOpen(false);
      if (ext.trim() !== external) onChange(ids, ext.trim());
    };
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) finish();
    };
    const onScroll = (e: Event) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      finish();
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, ext, external, ids, onChange]);

  const toggleOpen = () => {
    if (!open && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      const left = Math.min(r.left, window.innerWidth - 296);
      setPos(r.bottom + 380 > window.innerHeight
        ? { position: 'fixed', left, bottom: window.innerHeight - r.top + 4 }
        : { position: 'fixed', left, top: r.bottom + 4 });
    }
    setOpen((o) => !o);
  };

  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    const hits = t ? profiles.filter((p) => p.name.toLowerCase().includes(t) || p.email.toLowerCase().includes(t)) : profiles;
    // Chosen people first, so they're easy to untick.
    return [...hits.filter((p) => ids.includes(p.id)), ...hits.filter((p) => !ids.includes(p.id))];
  }, [profiles, q, ids]);

  const toggle = (id: string) => {
    onChange(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id], ext.trim());
  };

  return (
    <div className="relative" ref={ref}>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        onClick={toggleOpen}
        className="w-full min-h-[30px] text-left px-1.5 py-1 rounded-md hover:bg-surface disabled:hover:bg-transparent flex items-center"
      >
        {ids.length === 0 && !external
          ? <span className="inline-flex items-center gap-1 text-xs text-fg-3"><UserPlus size={12} /> Assign</span>
          : <OwnerAvatars ids={ids} external={external} profiles={profiles} />}
      </button>
      {open && (
        <div className="z-[60] w-72 bg-surface-2 border border-border rounded-lg shadow-xl p-2" style={pos}>
          <input
            autoFocus
            className="input text-sm py-1.5"
            placeholder="Search people"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div className="max-h-56 overflow-y-auto mt-1.5">
            {list.length === 0 && <div className="text-xs text-fg-2 px-2 py-2">No one matches.</div>}
            {list.map((p) => {
              const on = ids.includes(p.id);
              return (
                <button
                  type="button"
                  key={p.id}
                  onClick={() => toggle(p.id)}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-surface text-left"
                >
                  <span className={`w-4 h-4 rounded border flex items-center justify-center ${on ? 'bg-navy border-accent' : 'border-border'}`}>
                    {on && <Check size={11} className="text-white" />}
                  </span>
                  <span className="text-sm text-fg truncate flex-1">{p.name}</span>
                </button>
              );
            })}
          </div>
          <div className="border-t border-border mt-1.5 pt-2">
            <div className="text-[10px] font-bold uppercase tracking-wider text-fg-2 mb-1">Outside Instrata</div>
            <div className="flex gap-1.5">
              <input
                className="input text-sm py-1.5"
                placeholder="e.g. GC, Consultant, Owner IT"
                value={ext}
                maxLength={200}
                onChange={(e) => setExt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); onChange(ids, ext.trim()); setOpen(false); }
                }}
              />
              {ext && (
                <button type="button" className="p-1.5 text-fg-2 hover:text-red-600" title="Clear" onClick={() => { setExt(''); onChange(ids, ''); }}>
                  <X size={14} />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Edit dialog (used from the Gantt and the calendar) ───────────────────────

export function ItemEditModal({ item, profiles, canEdit, onClose, onSave, onDelete }: {
  item: ScheduleItem | null;
  profiles: ProfileLite[];
  canEdit: boolean;
  onClose: () => void;
  onSave: (id: string, patch: Partial<ScheduleItem>) => void;
  onDelete: (id: string) => void;
}) {
  const [draft, setDraft] = useState<ScheduleItem | null>(item);
  useEffect(() => { setDraft(item); }, [item]);
  if (!item || !draft) return null;

  const set = (p: Partial<ScheduleItem>) => setDraft((d) => (d ? { ...d, ...normalizeDates(p, d) } : d));
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.title.trim()) return;
    onSave(item.id, {
      kind: draft.kind, category: draft.category, title: draft.title.trim(), status: draft.status,
      startDate: draft.startDate, dueDate: draft.dueDate, ownerIds: draft.ownerIds,
      externalOwner: draft.externalOwner, notes: draft.notes,
    });
    onClose();
  };

  return (
    <Modal open onClose={onClose} title={canEdit ? 'Edit schedule item' : 'Schedule item'}>
      <form onSubmit={save} className="space-y-4">
        <fieldset disabled={!canEdit} className="space-y-4">
          <label className="block">
            <span className="text-sm font-medium text-fg">Title</span>
            <input className="input mt-1.5" required maxLength={300} value={draft.title} onChange={(e) => set({ title: e.target.value })} />
          </label>
          <div className="grid grid-cols-3 gap-3">
            <label className="block">
              <span className="text-sm font-medium text-fg">Type</span>
              <select
                className="input mt-1.5"
                value={draft.kind}
                onChange={(e) => {
                  const kind = e.target.value as ScheduleKind;
                  set({ kind, status: statusForKind(kind, draft.status) });
                }}
              >
                {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="text-sm font-medium text-fg">Category</span>
              <select
                className="input mt-1.5"
                value={draft.category ?? ''}
                onChange={(e) => set({ category: (e.target.value || null) as ScheduleCategory | null })}
              >
                <option value="">None</option>
                {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="text-sm font-medium text-fg">Status</span>
              <select className="input mt-1.5" value={draft.status} onChange={(e) => set({ status: e.target.value as ScheduleStatus })}>
                {STATUSES_FOR_KIND[draft.kind].map((s) => <option key={s} value={s}>{statusDef(s).label}</option>)}
              </select>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {draft.kind !== 'milestone' && (
              <label className="block">
                <span className="text-sm font-medium text-fg">Start</span>
                <input type="date" className="input mt-1.5" value={draft.startDate ?? ''} onChange={(e) => set({ startDate: e.target.value || null })} />
              </label>
            )}
            <label className="block">
              <span className="text-sm font-medium text-fg">{draft.kind === 'milestone' ? 'Date' : 'Due'}</span>
              <input type="date" className="input mt-1.5" value={draft.dueDate ?? ''} onChange={(e) => set({ dueDate: e.target.value || null })} />
            </label>
          </div>
          <div>
            <span className="text-sm font-medium text-fg">Owners</span>
            <div className="mt-1.5 border border-border rounded-lg px-1">
              <OwnerPicker
                ids={draft.ownerIds}
                external={draft.externalOwner}
                profiles={profiles}
                disabled={!canEdit}
                onChange={(ownerIds, externalOwner) => set({ ownerIds, externalOwner })}
              />
            </div>
          </div>
          <label className="block">
            <span className="text-sm font-medium text-fg">Notes</span>
            <textarea className="input mt-1.5" rows={3} maxLength={4000} value={draft.notes} onChange={(e) => set({ notes: e.target.value })} />
          </label>
        </fieldset>
        {draft.completedOn && (
          <div className="text-xs text-fg-2">Finished {draft.completedOn}.</div>
        )}
        <div className="flex justify-between pt-3 border-t border-border">
          <div>
            {canEdit && (
              <button
                type="button"
                className="btn-secondary text-sm text-red-600"
                onClick={() => {
                  if (window.confirm(`Delete "${item.title}"?`)) { onDelete(item.id); onClose(); }
                }}
              >
                <Trash2 size={14} /> Delete
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="btn-secondary text-sm">{canEdit ? 'Cancel' : 'Close'}</button>
            {canEdit && <button type="submit" className="btn-primary text-sm">Save</button>}
          </div>
        </div>
      </form>
    </Modal>
  );
}
