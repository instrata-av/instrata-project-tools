// The schedule as an editable list: every cell saves as you leave it, a quick-add
// row at the bottom keeps the last type and category so a long list goes in fast,
// and ticked rows can be given a status, category, owners or dates, or deleted, together.
import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  CATEGORIES, KINDS, STATUSES_FOR_KIND, normalizeDates, statusDef, statusForKind, healthOf,
  type ProfileLite, type ScheduleCategory, type ScheduleItem, type ScheduleItemInput, type ScheduleKind, type ScheduleStatus,
  STATUSES,
} from '../../lib/projectSchedule';
import { HealthFlag, KindIcon, OwnerPicker } from './ScheduleShared';

interface Props {
  items: ScheduleItem[];
  profiles: ProfileLite[];
  canEdit: boolean;
  onUpdate: (id: string, patch: Partial<ScheduleItem>) => void;
  onDelete: (ids: string[]) => void;
  onAdd: (input: ScheduleItemInput) => void;
}

const cellInput = 'w-full bg-transparent border border-transparent rounded-md px-1.5 py-1 text-[13px] text-fg hover:border-border focus:border-accent focus:bg-surface-2 outline-none disabled:hover:border-transparent';

export function ScheduleGrid({ items, profiles, canEdit, onUpdate, onDelete, onAdd }: Props) {
  const [ticked, setSelected] = useState<string[]>([]);
  // Ticks on rows that were deleted or filtered away don't count.
  const selected = ticked.filter((id) => items.some((x) => x.id === id));

  const allOn = items.length > 0 && selected.length === items.length;
  const patch = (item: ScheduleItem, p: Partial<ScheduleItem>) => onUpdate(item.id, normalizeDates(p, item));

  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm">
      {canEdit && selected.length > 0 && (
        <BulkBar
          ids={selected}
          items={items}
          profiles={profiles}
          onUpdate={onUpdate}
          onDelete={(ids) => { onDelete(ids); setSelected([]); }}
          onClear={() => setSelected([])}
        />
      )}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1380px] border-collapse table-fixed">
          <colgroup>
            <col style={{ width: 40 }} />
            <col style={{ width: 140 }} />
            <col />
            <col style={{ width: 135 }} />
            <col style={{ width: 175 }} />
            <col style={{ width: 140 }} />
            <col style={{ width: 140 }} />
            <col style={{ width: 160 }} />
            <col style={{ width: 210 }} />
            <col style={{ width: 44 }} />
          </colgroup>
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wider text-fg-2 bg-surface/60">
              <th className="pl-4 py-2.5">
                {canEdit && (
                  <input
                    type="checkbox"
                    checked={allOn}
                    onChange={() => setSelected(allOn ? [] : items.map((x) => x.id))}
                    aria-label="Select all"
                  />
                )}
              </th>
              <th className="px-2 py-2.5 font-semibold">Type</th>
              <th className="px-2 py-2.5 font-semibold">Title</th>
              <th className="px-2 py-2.5 font-semibold">Category</th>
              <th className="px-2 py-2.5 font-semibold">Owners</th>
              <th className="px-2 py-2.5 font-semibold">Start</th>
              <th className="px-2 py-2.5 font-semibold">Due</th>
              <th className="px-2 py-2.5 font-semibold">Status</th>
              <th className="px-2 py-2.5 font-semibold">Notes</th>
              <th />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {items.map((item) => {
              const health = healthOf(item);
              const on = selected.includes(item.id);
              return (
                <tr
                  key={item.id}
                  className={`align-middle ${on ? 'bg-accent/[0.04]' : 'hover:bg-surface/40'} ${health === 'overdue' ? 'shadow-[inset_3px_0_0_#EF4444]' : ''}`}
                >
                  <td className="pl-4 py-1.5">
                    {canEdit && (
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => setSelected((s) => (on ? s.filter((x) => x !== item.id) : [...s, item.id]))}
                        aria-label={`Select ${item.title}`}
                      />
                    )}
                  </td>
                  <td className="px-2 py-1.5">
                    <div className="flex items-center gap-1">
                      <KindIcon kind={item.kind} />
                      <select
                        className={cellInput}
                        disabled={!canEdit}
                        value={item.kind}
                        onChange={(e) => {
                          const kind = e.target.value as ScheduleKind;
                          patch(item, { kind, status: statusForKind(kind, item.status) });
                        }}
                      >
                        {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
                      </select>
                    </div>
                  </td>
                  <td className="px-2 py-1.5">
                    <TextCell
                      value={item.title}
                      disabled={!canEdit}
                      required
                      maxLength={300}
                      className={`${cellInput} font-medium`}
                      onCommit={(title) => patch(item, { title })}
                    />
                    <div className="pl-1.5"><HealthFlag item={item} /></div>
                  </td>
                  <td className="px-2 py-1.5">
                    <select
                      className={cellInput}
                      disabled={!canEdit}
                      value={item.category ?? ''}
                      onChange={(e) => patch(item, { category: (e.target.value || null) as ScheduleCategory | null })}
                    >
                      <option value="">—</option>
                      {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                    </select>
                  </td>
                  <td className="px-2 py-1.5">
                    <OwnerPicker
                      ids={item.ownerIds}
                      external={item.externalOwner}
                      profiles={profiles}
                      disabled={!canEdit}
                      onChange={(ownerIds, externalOwner) => {
                        if (
                          ownerIds.join() !== item.ownerIds.join() || externalOwner !== item.externalOwner
                        ) patch(item, { ownerIds, externalOwner });
                      }}
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    {item.kind === 'milestone' ? (
                      <span className="text-xs text-fg-3 px-1.5">—</span>
                    ) : (
                      <input
                        type="date"
                        className={cellInput}
                        disabled={!canEdit}
                        value={item.startDate ?? ''}
                        onChange={(e) => patch(item, { startDate: e.target.value || null })}
                      />
                    )}
                  </td>
                  <td className="px-2 py-1.5">
                    <input
                      type="date"
                      className={cellInput}
                      disabled={!canEdit}
                      value={item.dueDate ?? ''}
                      onChange={(e) => patch(item, { dueDate: e.target.value || null })}
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <StatusSelect item={item} disabled={!canEdit} onChange={(status) => patch(item, { status })} />
                  </td>
                  <td className="px-2 py-1.5">
                    <TextCell
                      value={item.notes}
                      disabled={!canEdit}
                      maxLength={4000}
                      placeholder={canEdit ? 'Add a note' : ''}
                      className={`${cellInput} text-fg-2`}
                      onCommit={(notes) => patch(item, { notes })}
                    />
                  </td>
                  <td className="pr-3 py-1.5 text-right">
                    {canEdit && (
                      <button
                        className="p-1.5 rounded-md text-fg-3 hover:text-red-600 hover:bg-red-50"
                        title="Delete"
                        onClick={() => { if (window.confirm(`Delete "${item.title}"?`)) onDelete([item.id]); }}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
            {items.length === 0 && (
              <tr><td colSpan={10} className="px-6 py-8 text-center text-sm text-fg-2">Nothing matches these filters.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {canEdit && <QuickAdd onAdd={onAdd} />}
    </div>
  );
}

/**
 * What can be done to every ticked row at once. Status and category apply as soon as
 * they're picked. Owners and dates wait for a button, so half-chosen owners or a
 * half-typed year never land on every row.
 */
function BulkBar({ ids, items, profiles, onUpdate, onDelete, onClear }: {
  ids: string[];
  items: ScheduleItem[];
  profiles: ProfileLite[];
  onUpdate: (id: string, patch: Partial<ScheduleItem>) => void;
  onDelete: (ids: string[]) => void;
  onClear: () => void;
}) {
  const [ownerIds, setOwnerIds] = useState<string[]>([]);
  const [external, setExternal] = useState('');
  const [start, setStart] = useState('');
  const [due, setDue] = useState('');
  const rows = ids.map((id) => items.find((x) => x.id === id)).filter((x): x is ScheduleItem => !!x);

  const each = (fn: (it: ScheduleItem) => Partial<ScheduleItem> | null) => {
    for (const it of rows) {
      const p = fn(it);
      if (p) onUpdate(it.id, p);
    }
  };

  const hasOwners = ownerIds.length > 0 || external.trim() !== '';
  const applyOwners = (mode: 'add' | 'replace') => {
    const ext = external.trim();
    each((it) => {
      const next = mode === 'replace' ? ownerIds : [...it.ownerIds, ...ownerIds.filter((x) => !it.ownerIds.includes(x))];
      const nextExt = mode === 'replace' ? ext : ext || it.externalOwner;
      if (next.join() === it.ownerIds.join() && nextExt === it.externalOwner) return null;
      return { ownerIds: next, externalOwner: nextExt };
    });
    setOwnerIds([]); setExternal('');
  };

  const applyDates = () => {
    each((it) => {
      const p: Partial<ScheduleItem> = {};
      if (start && it.kind !== 'milestone') p.startDate = start;
      if (due) p.dueDate = due;
      return Object.keys(p).length ? normalizeDates(p, it) : null;
    });
    setStart(''); setDue('');
  };

  const n = ids.length;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 border-b border-border bg-accent/[0.03] rounded-t-xl">
      <span className="text-sm font-semibold text-accent">{n} selected</span>

      <select
        className="input-sm w-auto"
        value=""
        aria-label="Set status"
        onChange={(e) => {
          const status = e.target.value as ScheduleStatus;
          if (status) each((it) => ({ status: statusForKind(it.kind, status) }));
        }}
      >
        <option value="">Set status…</option>
        {STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
      </select>

      <select
        className="input-sm w-auto"
        value=""
        aria-label="Set category"
        onChange={(e) => {
          const v = e.target.value;
          if (!v) return;
          const category = (v === 'none' ? null : v) as ScheduleCategory | null;
          each((it) => (it.category === category ? null : { category }));
        }}
      >
        <option value="">Set category…</option>
        {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        <option value="none">No category</option>
      </select>

      <div className="flex items-center gap-1.5">
        <span className="text-xs text-fg-2">Owners</span>
        <div className="w-[150px] bg-surface-2 border border-border rounded-lg">
          <OwnerPicker
            ids={ownerIds}
            external={external}
            profiles={profiles}
            onChange={(next, ext) => { setOwnerIds(next); setExternal(ext); }}
          />
        </div>
        <button
          className="btn-secondary text-xs py-1 px-2"
          disabled={!hasOwners}
          title="Keep each row's owners and add these"
          onClick={() => applyOwners('add')}
        >
          Add
        </button>
        <button
          className="btn-secondary text-xs py-1 px-2"
          title={hasOwners ? "Swap each row's owners for these" : 'Remove every owner from these rows'}
          onClick={() => {
            if (hasOwners || window.confirm(`Remove all owners from ${n} row${n === 1 ? '' : 's'}?`)) applyOwners('replace');
          }}
        >
          {hasOwners ? 'Replace' : 'Clear'}
        </button>
      </div>

      <div className="flex items-center gap-1.5">
        <label className="flex items-center gap-1 text-xs text-fg-2">
          Start
          <input type="date" className="input-sm w-[130px]" value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label className="flex items-center gap-1 text-xs text-fg-2">
          Due
          <input type="date" className="input-sm w-[130px]" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
        <button className="btn-secondary text-xs py-1 px-2" disabled={!start && !due} onClick={applyDates}>
          Set dates
        </button>
      </div>

      <div className="flex items-center gap-3 ml-auto">
        <button
          className="flex items-center gap-1 text-xs font-medium text-red-600 hover:text-red-700"
          onClick={() => {
            if (window.confirm(`Delete ${n} row${n === 1 ? '' : 's'}?`)) onDelete(ids);
          }}
        >
          <Trash2 size={13} /> Delete
        </button>
        <button className="text-xs text-fg-2 hover:text-accent" onClick={onClear}>Clear selection</button>
      </div>
    </div>
  );
}

function StatusSelect({ item, disabled, onChange }: { item: ScheduleItem; disabled: boolean; onChange: (s: ScheduleStatus) => void }) {
  const s = statusDef(item.status);
  return (
    <select
      disabled={disabled}
      value={item.status}
      onChange={(e) => onChange(e.target.value as ScheduleStatus)}
      className="w-full rounded-full px-2.5 py-1 text-[12px] font-semibold border-0 outline-none cursor-pointer disabled:cursor-default appearance-none"
      style={{ background: s.bg, color: s.fg }}
    >
      {STATUSES_FOR_KIND[item.kind].map((v) => <option key={v} value={v}>{statusDef(v).label}</option>)}
    </select>
  );
}

/** Text that saves when you leave the box or press Enter; Escape puts it back. */
function TextCell({ value, onCommit, className, disabled, required, maxLength, placeholder }: {
  value: string;
  onCommit: (v: string) => void;
  className: string;
  disabled?: boolean;
  required?: boolean;
  maxLength?: number;
  placeholder?: string;
}) {
  const [v, setV] = useState(value);
  useEffect(() => { setV(value); }, [value]);
  const commit = () => {
    const next = required ? v.trim() : v;
    if (required && !next) { setV(value); return; }
    if (next !== value) onCommit(next);
  };
  return (
    <input
      className={className}
      value={v}
      title={v}
      disabled={disabled}
      maxLength={maxLength}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') { setV(value); (e.target as HTMLInputElement).blur(); }
      }}
    />
  );
}

function QuickAdd({ onAdd }: { onAdd: (input: ScheduleItemInput) => void }) {
  const [kind, setKind] = useState<ScheduleKind>('deliverable');
  const [category, setCategory] = useState<ScheduleCategory | ''>('');
  const [title, setTitle] = useState('');
  const [startDate, setStart] = useState('');
  const [dueDate, setDue] = useState('');
  const titleRef = useRef<HTMLInputElement>(null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) { titleRef.current?.focus(); return; }
    onAdd(normalizeDates({
      kind,
      category: category || null,
      title: title.trim(),
      status: 'not_started',
      startDate: kind === 'milestone' ? null : startDate || null,
      dueDate: dueDate || null,
      ownerIds: [],
      externalOwner: '',
      notes: '',
    }));
    // Keep type and category; clear the rest for the next row.
    setTitle(''); setStart(''); setDue('');
    titleRef.current?.focus();
  };

  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2 px-4 py-3 border-t border-border bg-surface/40 rounded-b-xl">
      <Plus size={15} className="text-fg-2" />
      <select className="input-sm w-[130px]" value={kind} onChange={(e) => setKind(e.target.value as ScheduleKind)} aria-label="Type">
        {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
      </select>
      <input
        ref={titleRef}
        className="input-sm flex-1 min-w-[220px]"
        placeholder="Add a row: title, then Enter"
        maxLength={300}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        aria-label="Title"
      />
      <select className="input-sm w-[140px]" value={category} onChange={(e) => setCategory(e.target.value as ScheduleCategory | '')} aria-label="Category">
        <option value="">No category</option>
        {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
      </select>
      {kind !== 'milestone' && (
        <label className="flex items-center gap-1.5 text-xs text-fg-2">
          Start
          <input type="date" className="input-sm w-[140px]" value={startDate} onChange={(e) => setStart(e.target.value)} />
        </label>
      )}
      <label className="flex items-center gap-1.5 text-xs text-fg-2">
        {kind === 'milestone' ? 'Date' : 'Due'}
        <input type="date" className="input-sm w-[140px]" value={dueDate} onChange={(e) => setDue(e.target.value)} />
      </label>
      <button type="submit" className="btn-primary text-sm py-1.5">Add</button>
    </form>
  );
}
