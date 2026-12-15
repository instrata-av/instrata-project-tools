// Schedule & Milestones, rebuilt on project_schedule_items (branch feature/project-tasks).
// Enter milestones, deliverables and tasks in an editable list (or paste them from
// Excel), then read the same rows as a Gantt or a month calendar. Overdue and due-soon
// are worked out from the due date; nothing about the schedule is stored twice.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, Calendar, CalendarDays, CheckCircle2, ClipboardPaste, Clock, Diamond, GanttChart,
  LayoutList, Plus, RefreshCw, Search,
} from 'lucide-react';
import { useStore } from '../../store';
import { useAuth } from '../../contexts/AuthContext';
import { ProjectHeader } from '../../components/ProjectHeader';
import { PhaseRibbon } from '../../components/PhaseRibbon';
import {
  CATEGORIES, KINDS, ScheduleNotMigratedError, addScheduleItems, deleteScheduleItems, fetchProfiles,
  fetchScheduleItems, healthOf, isDone, shortDate, todayISO, daysBetween, updateScheduleItem,
  type ProfileLite, type ScheduleCategory, type ScheduleItem, type ScheduleItemInput, type ScheduleKind,
} from '../../lib/projectSchedule';
import { ScheduleGrid } from '../../components/schedule/ScheduleGrid';
import { GanttView } from '../../components/schedule/GanttView';
import { CalendarView } from '../../components/schedule/CalendarView';
import { PasteImportModal } from '../../components/schedule/PasteImportModal';
import { ItemEditModal } from '../../components/schedule/ScheduleShared';

type View = 'list' | 'gantt' | 'calendar';
type Sort = 'entry' | 'due';

export function ScheduleMilestonesPage() {
  const { projectId } = useParams();
  const project = useStore((s) => s.projects.find((p) => p.id === projectId));
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const view = (['list', 'gantt', 'calendar'].includes(params.get('view') ?? '') ? params.get('view') : 'list') as View;
  const setView = (v: View) => setParams((p) => { p.set('view', v); return p; }, { replace: true });

  const [items, setItems] = useState<ScheduleItem[]>([]);
  const [profiles, setProfiles] = useState<ProfileLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notMigrated, setNotMigrated] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [kindFilter, setKindFilter] = useState<ScheduleKind | 'all'>('all');
  const [categoryFilter, setCategoryFilter] = useState<ScheduleCategory | 'all' | 'none'>('all');
  const [ownerFilter, setOwnerFilter] = useState<string>('all');
  const [hideDone, setHideDone] = useState(false);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('entry');
  const [groupByCategory, setGroupByCategory] = useState(true);
  const [showStarts, setShowStarts] = useState(true);

  const [editing, setEditing] = useState<ScheduleItem | null>(null);
  const [showPaste, setShowPaste] = useState(false);

  // Project-team members and admins can edit; the database enforces it. Only
  // admins reach this page while it's in testing (see App.tsx / Layout.tsx).
  const canEdit = !notMigrated;

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [rows, people] = await Promise.all([fetchScheduleItems(projectId), fetchProfiles().catch(() => [])]);
      setItems(rows);
      setProfiles(people);
      setNotMigrated(false);
    } catch (e) {
      if (e instanceof ScheduleNotMigratedError) setNotMigrated(true);
      else setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);

  // ── Writes: update the page first, then save; on failure, say so and reload. ──
  const fail = (e: unknown) => {
    setSaveError(e instanceof Error ? e.message : String(e));
    void load();
  };

  const onUpdate = (id: string, patch: Partial<ScheduleItem>) => {
    setItems((list) => list.map((x) => (x.id === id ? { ...x, ...patch } : x)));
    updateScheduleItem(id, patch)
      .then((saved) => setItems((list) => list.map((x) => (x.id === id ? saved : x))))
      .catch(fail);
  };

  const onDelete = (ids: string[]) => {
    setItems((list) => list.filter((x) => !ids.includes(x.id)));
    deleteScheduleItems(ids).catch(fail);
  };

  const lastOrder = items.reduce((m, x) => Math.max(m, x.sortOrder), 0);

  const onAdd = (input: ScheduleItemInput) => {
    addScheduleItems(projectId!, [input], lastOrder)
      .then((made) => setItems((list) => [...list, ...made]))
      .catch(fail);
  };

  const onImport = async (inputs: ScheduleItemInput[]) => {
    // Supabase takes a few hundred rows a call comfortably; send in chunks anyway.
    let order = lastOrder;
    const made: ScheduleItem[] = [];
    for (let i = 0; i < inputs.length; i += 200) {
      const chunk = await addScheduleItems(projectId!, inputs.slice(i, i + 200), order);
      made.push(...chunk);
      order = chunk.reduce((m, x) => Math.max(m, x.sortOrder), order);
    }
    setItems((list) => [...list, ...made]);
  };

  // ── Filtering and sorting ──
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = items.filter((x) =>
      (kindFilter === 'all' || x.kind === kindFilter)
      && (categoryFilter === 'all' || (categoryFilter === 'none' ? !x.category : x.category === categoryFilter))
      && (ownerFilter === 'all'
        || (ownerFilter === 'unassigned' ? x.ownerIds.length === 0 && !x.externalOwner
          : ownerFilter === 'external' ? !!x.externalOwner
            : x.ownerIds.includes(ownerFilter)))
      && (!hideDone || !isDone(x.status))
      && (!q || x.title.toLowerCase().includes(q) || x.notes.toLowerCase().includes(q) || x.externalOwner.toLowerCase().includes(q)));
    if (sort === 'due') {
      list = [...list].sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.sortOrder - b.sortOrder);
    } else {
      list = [...list].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
    }
    return list;
  }, [items, kindFilter, categoryFilter, ownerFilter, hideDone, query, sort]);

  if (!project) return null;

  // People who own something here, for the owner filter.
  const ownerOptions = profiles.filter((p) => items.some((x) => x.ownerIds.includes(p.id)));

  return (
    <div className="px-8 pt-7 pb-10 max-w-[1600px]">
      <ProjectHeader project={project} />

      <div style={{ marginTop: 22 }}>
        <PhaseRibbon phase="Operations" toolLabel="Schedule & Milestones" toolIcon={Calendar} />
      </div>

      <div className="flex items-end justify-between mb-5 gap-4 flex-wrap">
        <div>
          <h2 className="text-2xl font-bold text-accent m-0">Schedule &amp; Milestones</h2>
          <p className="text-sm text-fg-2 mt-1 m-0">
            Milestones, deliverables and tasks for this project. Enter them in the list; the Gantt and calendar draw themselves.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <ViewToggle view={view} onChange={setView} />
          {canEdit && (
            <button onClick={() => setShowPaste(true)} className="btn-secondary text-sm">
              <ClipboardPaste size={14} /> Paste from Excel
            </button>
          )}
        </div>
      </div>

      {notMigrated && (
        <div className="mb-5 bg-amber-50 border border-amber-200 text-amber-800 rounded-xl px-5 py-4 text-sm">
          <div className="font-semibold mb-1">The schedule table isn't in the database yet.</div>
          Run <code className="font-mono text-xs bg-white/70 px-1 py-0.5 rounded">supabase/migrations/add_project_schedule_items.sql</code> in
          the Supabase SQL Editor, then <button className="underline font-semibold" onClick={() => void load()}>reload</button>.
        </div>
      )}
      {loadError && (
        <div className="mb-5 bg-red-50 border border-red-200 text-red-800 rounded-xl px-5 py-3 text-sm flex items-center gap-3">
          {loadError}
          <button className="btn-secondary text-xs ml-auto" onClick={() => void load()}><RefreshCw size={12} /> Retry</button>
        </div>
      )}
      {saveError && (
        <div className="mb-5 bg-red-50 border border-red-200 text-red-800 rounded-xl px-5 py-3 text-sm flex items-center gap-3">
          <AlertTriangle size={14} /> {saveError} The page was reloaded from the database.
          <button className="text-xs font-semibold ml-auto" onClick={() => setSaveError(null)}>Dismiss</button>
        </div>
      )}

      {loading ? (
        <div className="bg-surface-2 border border-border rounded-xl px-6 py-14 text-center text-sm text-fg-2">Loading the schedule…</div>
      ) : notMigrated ? null : items.length === 0 ? (
        <EmptyState canEdit={canEdit} onPaste={() => setShowPaste(true)} onAdd={onAdd} />
      ) : (
        <>
          <SummaryStrip items={items} />

          <Toolbar>
            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-3" />
              <input
                className="input-sm w-[200px]"
                style={{ paddingLeft: 30 }}
                placeholder="Search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className="inline-flex border border-border rounded-lg overflow-hidden text-xs bg-surface-2">
              {([{ value: 'all', label: 'All' }, ...KINDS] as { value: ScheduleKind | 'all'; label: string }[]).map((k, i) => (
                <button
                  key={k.value}
                  onClick={() => setKindFilter(k.value)}
                  className={`px-2.5 py-1.5 ${i > 0 ? 'border-l border-border' : ''} ${kindFilter === k.value ? 'bg-navy text-white' : 'text-fg-2 hover:bg-surface'}`}
                >
                  {k.value === 'all' ? 'All' : `${k.label}s`}
                </button>
              ))}
            </div>
            <select className="input-sm w-auto" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value as ScheduleCategory | 'all' | 'none')}>
              <option value="all">All categories</option>
              {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              <option value="none">No category</option>
            </select>
            <select className="input-sm w-auto" value={ownerFilter} onChange={(e) => setOwnerFilter(e.target.value)}>
              <option value="all">Any owner</option>
              {user && items.some((x) => x.ownerIds.includes(user.id)) && <option value={user.id}>Mine</option>}
              {ownerOptions.filter((p) => p.id !== user?.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              <option value="external">Outside Instrata</option>
              <option value="unassigned">Unassigned</option>
            </select>
            <label className="flex items-center gap-1.5 text-xs text-fg-2">
              <input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} /> Hide finished
            </label>
            <div className="ml-auto flex items-center gap-3">
              {view === 'list' && (
                <label className="flex items-center gap-1.5 text-xs text-fg-2">
                  Sort
                  <select className="input-sm w-auto" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                    <option value="entry">As entered</option>
                    <option value="due">By due date</option>
                  </select>
                </label>
              )}
              {view === 'gantt' && (
                <label className="flex items-center gap-1.5 text-xs text-fg-2">
                  <input type="checkbox" checked={groupByCategory} onChange={(e) => setGroupByCategory(e.target.checked)} /> Group by category
                </label>
              )}
              {view === 'calendar' && (
                <label className="flex items-center gap-1.5 text-xs text-fg-2">
                  <input type="checkbox" checked={showStarts} onChange={(e) => setShowStarts(e.target.checked)} /> Show start dates
                </label>
              )}
              {filtered.length !== items.length && (
                <span className="text-xs text-fg-2">{filtered.length} of {items.length} shown</span>
              )}
            </div>
          </Toolbar>

          {view === 'list' && (
            <ScheduleGrid items={filtered} profiles={profiles} canEdit={canEdit} onUpdate={onUpdate} onDelete={onDelete} onAdd={onAdd} />
          )}
          {view === 'gantt' && (
            <GanttView items={filtered} profiles={profiles} groupByCategory={groupByCategory} onSelect={setEditing} />
          )}
          {view === 'calendar' && (
            <CalendarView items={filtered} showStarts={showStarts} onSelect={setEditing} />
          )}
        </>
      )}

      <ItemEditModal
        item={editing ? items.find((x) => x.id === editing.id) ?? null : null}
        profiles={profiles}
        canEdit={canEdit}
        onClose={() => setEditing(null)}
        onSave={onUpdate}
        onDelete={(id) => onDelete([id])}
      />
      <PasteImportModal open={showPaste} profiles={profiles} onClose={() => setShowPaste(false)} onImport={onImport} />
    </div>
  );
}

// =============================================================================

function ViewToggle({ view, onChange }: { view: View; onChange: (v: View) => void }) {
  const opts: { v: View; label: string; Icon: typeof LayoutList }[] = [
    { v: 'list', label: 'List', Icon: LayoutList },
    { v: 'gantt', label: 'Gantt', Icon: GanttChart },
    { v: 'calendar', label: 'Calendar', Icon: CalendarDays },
  ];
  return (
    <div className="inline-flex border border-border rounded-lg overflow-hidden bg-surface-2 text-xs">
      {opts.map(({ v, label, Icon }, i) => (
        <button
          key={v}
          onClick={() => onChange(v)}
          className={`px-3 py-2 inline-flex items-center gap-1.5 transition-colors ${i > 0 ? 'border-l border-border' : ''} ${
            view === v ? 'bg-navy text-white' : 'text-fg-2 hover:bg-surface'
          }`}
        >
          <Icon size={13} /> {label}
        </button>
      ))}
    </div>
  );
}

function Toolbar({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2.5 mb-3">{children}</div>;
}

function SummaryStrip({ items }: { items: ScheduleItem[] }) {
  const today = todayISO();
  const done = items.filter((x) => isDone(x.status)).length;
  const pct = items.length ? Math.round((done / items.length) * 100) : 0;
  const overdue = items.filter((x) => healthOf(x) === 'overdue').length;
  const soon = items.filter((x) => healthOf(x) === 'at_risk').length;
  const inReview = items.filter((x) => x.status === 'internal_review' || x.status === 'issued').length;
  const resubmit = items.filter((x) => x.status === 'revise_resubmit').length;

  const dates = items.flatMap((x) => [x.startDate, x.dueDate]).filter(Boolean) as string[];
  const first = dates.length ? dates.reduce((a, b) => (a < b ? a : b)) : null;
  const last = dates.length ? dates.reduce((a, b) => (a > b ? a : b)) : null;
  const weeks = first && last ? Math.max(1, Math.round(daysBetween(first, last) / 7)) : null;

  const nextMilestone = items
    .filter((x) => x.kind === 'milestone' && !isDone(x.status) && x.dueDate && x.dueDate >= today)
    .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!))[0];

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
      <Tile label="Progress">
        <div className="flex items-baseline gap-2">
          <span className="text-2xl font-bold text-accent font-mono">{pct}%</span>
          <span className="text-xs text-fg-2">{done} of {items.length} finished</span>
        </div>
        <div className="h-1.5 bg-gray-100 rounded mt-2 overflow-hidden">
          <div className="h-full bg-green-600" style={{ width: `${pct}%` }} />
        </div>
      </Tile>
      <Tile label="Needs attention">
        <div className="flex flex-col gap-0.5 text-sm">
          <span className={`inline-flex items-center gap-1.5 ${overdue ? 'text-red-700 font-semibold' : 'text-fg-2'}`}><AlertTriangle size={12} /> {overdue} overdue</span>
          <span className={`inline-flex items-center gap-1.5 ${soon ? 'text-amber-700 font-semibold' : 'text-fg-2'}`}><Clock size={12} /> {soon} due within a week</span>
        </div>
      </Tile>
      <Tile label="Review">
        <div className="flex flex-col gap-0.5 text-sm">
          <span className="inline-flex items-center gap-1.5 text-fg"><CheckCircle2 size={12} className="text-violet-600" /> {inReview} in review or issued</span>
          <span className={`inline-flex items-center gap-1.5 ${resubmit ? 'text-orange-dark font-semibold' : 'text-fg-2'}`}><RefreshCw size={12} /> {resubmit} to revise &amp; resubmit</span>
        </div>
      </Tile>
      <Tile label="Schedule">
        <div className="text-sm text-fg">
          {first && last ? <>{shortDate(first)} → {shortDate(last)} <span className="text-fg-2">· {weeks} wk</span></> : <span className="text-fg-2">No dates yet</span>}
        </div>
        <div className="text-xs text-fg-2 mt-1 inline-flex items-center gap-1 truncate max-w-full">
          <Diamond size={11} className="text-accent shrink-0" />
          {nextMilestone ? <span className="truncate">Next: {nextMilestone.title}, {shortDate(nextMilestone.dueDate)}</span> : 'No upcoming milestones'}
        </div>
      </Tile>
    </div>
  );
}

function Tile({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="bg-surface-2 border border-border rounded-xl px-4 py-3.5 shadow-sm min-w-0">
      <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-fg-2 mb-1.5">{label}</div>
      {children}
    </div>
  );
}

function EmptyState({ canEdit, onPaste, onAdd }: { canEdit: boolean; onPaste: () => void; onAdd: (i: ScheduleItemInput) => void }) {
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<ScheduleKind>('deliverable');
  const [due, setDue] = useState('');
  return (
    <div className="bg-surface-2 border border-border rounded-xl px-6 py-12 text-center shadow-sm">
      <div className="text-border mb-3.5 flex justify-center"><Calendar size={44} /></div>
      <div className="text-base font-semibold text-accent">No schedule yet</div>
      <div className="text-[13px] text-fg-2 mt-1.5 max-w-[520px] mx-auto">
        Add the project's milestones, deliverables and tasks. Paste a list straight from Excel, or add the first row here.
      </div>
      {canEdit && (
        <>
          <div className="mt-5">
            <button onClick={onPaste} className="btn-primary text-sm"><ClipboardPaste size={14} /> Paste from Excel</button>
          </div>
          <form
            className="mt-5 flex items-center justify-center gap-2 flex-wrap"
            onSubmit={(e) => {
              e.preventDefault();
              if (!title.trim()) return;
              onAdd({ kind, category: null, title: title.trim(), status: 'not_started', startDate: null, dueDate: due || null, ownerIds: [], externalOwner: '', notes: '' });
              setTitle(''); setDue('');
            }}
          >
            <select className="input-sm w-[130px]" value={kind} onChange={(e) => setKind(e.target.value as ScheduleKind)}>
              {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
            </select>
            <input className="input-sm w-[280px]" placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
            <input type="date" className="input-sm w-[150px]" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due date" />
            <button type="submit" className="btn-secondary text-sm"><Plus size={14} /> Add</button>
          </form>
        </>
      )}
    </div>
  );
}
