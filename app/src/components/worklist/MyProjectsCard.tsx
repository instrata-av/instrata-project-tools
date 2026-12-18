// My projects card (My Day side column): your own initiatives, separate from
// jobs. Collapsed, each project is its name and a progress bar. Expanded, it
// shows its dates, its own tasks and the My Day items you added to it.

import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Check, ChevronRight, ExternalLink, FolderKanban, Pencil, Plus, X } from 'lucide-react';
import { Card } from '../ui';
import type { MyProject, MyProjectItem, MyProjectProgress, MyProjectTask, WorkItemStatus } from './types';
import { KIND_LABEL } from './types';
import { formatDue } from './format';
import type { MyProjects, ProjectInput } from '../../hooks/useMyProjects';

/** "Nov 2, 2026" from YYYY-MM-DD, without a time-zone shift. */
function shortDate(ymd: string): string {
  return new Date(`${ymd}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function dateRange(p: Pick<MyProject, 'startDate' | 'endDate'>): string | null {
  if (p.startDate && p.endDate) return `${shortDate(p.startDate)} – ${shortDate(p.endDate)}`;
  if (p.startDate) return `Starts ${shortDate(p.startDate)}`;
  if (p.endDate) return `Ends ${shortDate(p.endDate)}`;
  return null;
}

interface Props {
  mp: MyProjects;
  today: string;
  /** Check off (or reopen) a linked My Day item. */
  onItemStatus: (id: string, status: WorkItemStatus) => void;
  /** Take a My Day item off its project. */
  onUnlinkItem: (id: string) => void;
}

export function MyProjectsCard({ mp, today, onItemStatus, onUnlinkItem }: Props) {
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <Card
      title="My projects"
      action={
        !creating && (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="flex items-center gap-1 text-xs font-medium text-accent px-2 py-1 rounded-lg hover:bg-surface"
          >
            <Plus size={13} /> New project
          </button>
        )
      }
      flush
    >
      {mp.error && (
        <div role="alert" className="flex items-start justify-between gap-2 px-5 py-2 text-xs text-status-danger-fg bg-status-danger-bg border-b border-border-soft">
          <span>{mp.error}</span>
          <button onClick={mp.dismissError} aria-label="Dismiss" className="hover:opacity-70"><X size={13} /></button>
        </div>
      )}

      {creating && (
        <ProjectForm
          submitLabel="Create"
          onSubmit={async (input) => {
            const id = await mp.create(input);
            if (id) { setCreating(false); setOpen(id); }
          }}
          onCancel={() => setCreating(false)}
        />
      )}

      {mp.projects.length === 0 && !creating && (
        <p className="px-5 py-4 text-sm text-fg-2 m-0">
          Group what you're working on into projects of your own, like "Project Tools rollout". Then add My Day items to them from each task's project button.
        </p>
      )}

      <ul className="m-0 p-0 list-none">
        {mp.projects.map((p) => (
          <ProjectRow
            key={p.id}
            project={p}
            progress={mp.progressOf(p.id)}
            expanded={open === p.id}
            onToggle={() => setOpen(open === p.id ? null : p.id)}
            tasks={mp.tasksOf(p.id)}
            items={mp.itemsOf(p.id)}
            today={today}
            mp={mp}
            onItemStatus={onItemStatus}
            onUnlinkItem={onUnlinkItem}
          />
        ))}
      </ul>

      {mp.archived.length > 0 && (
        <details className="border-t border-border">
          <summary className="px-5 py-2.5 text-xs text-fg-3 cursor-pointer hover:text-fg-2">
            {mp.archived.length} archived
          </summary>
          <ul className="m-0 p-0 list-none pb-1">
            {mp.archived.map((p) => {
              const pr = mp.progressOf(p.id);
              return (
                <li key={p.id} className="flex items-center justify-between gap-3 px-5 py-1.5 text-xs text-fg-2">
                  <span className="truncate">{p.name} <span className="text-fg-3">· {pr.done} of {pr.total} done</span></span>
                  <button type="button" onClick={() => mp.setArchived(p.id, false)} className="text-accent font-medium hover:underline flex-shrink-0">
                    Restore
                  </button>
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </Card>
  );
}

// ── One project ───────────────────────────────────────────────────────────────
type Line =
  | { kind: 'task'; task: MyProjectTask; done: boolean }
  | { kind: 'item'; item: MyProjectItem; done: boolean };

interface RowProps {
  project: MyProject;
  progress: MyProjectProgress;
  expanded: boolean;
  onToggle: () => void;
  tasks: MyProjectTask[];
  items: MyProjectItem[];
  today: string;
  mp: MyProjects;
  onItemStatus: (id: string, status: WorkItemStatus) => void;
  onUnlinkItem: (id: string) => void;
}

function ProjectRow({ project, progress, expanded, onToggle, tasks, items, today, mp, onItemStatus, onUnlinkItem }: RowProps) {
  const [editing, setEditing] = useState(false);
  const pct = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  const counts = progress.total === 0 ? 'No tasks yet' : `${progress.done} of ${progress.total} done`;
  const range = dateRange(project);
  // One list: open things first (project tasks, then My Day items), then done.
  // Dismissed My Day items aren't shown.
  const lines: Line[] = [
    ...tasks.map((t): Line => ({ kind: 'task', task: t, done: t.done })),
    ...items.filter((i) => i.status !== 'dismissed').map((i): Line => ({ kind: 'item', item: i, done: i.status === 'done' })),
  ].sort((a, b) => Number(a.done) - Number(b.done));

  return (
    <li className="border-b border-border-soft last:border-b-0">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        title={counts}
        className="w-full text-left px-5 py-3 hover:bg-surface/60"
      >
        <span className="flex items-center gap-1.5 min-w-0">
          <ChevronRight size={14} className={`text-fg-3 flex-shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`} />
          <span className="text-sm font-medium text-fg truncate">{project.name}</span>
        </span>
        <span
          className="block h-1.5 bg-surface rounded-full mt-2 ml-5 overflow-hidden"
          role="progressbar"
          aria-label={`${project.name}: ${counts}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
        >
          <span
            className={`block h-full rounded-full ${pct === 100 ? 'bg-status-success-fg' : 'bg-orange'}`}
            style={{ width: `${pct}%` }}
          />
        </span>
      </button>

      {expanded && (
        <div className="pb-3">
          {editing ? (
            <ProjectForm
              initial={project}
              submitLabel="Save"
              onSubmit={(input) => { mp.update(project.id, input); setEditing(false); }}
              onCancel={() => setEditing(false)}
              extra={
                <div className="flex items-center gap-3 mt-2 text-xs">
                  <button type="button" onClick={() => mp.setArchived(project.id, true)} className="text-fg-2 hover:text-accent hover:underline">
                    Archive
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm(`Delete "${project.name}" and its ${tasks.length} task${tasks.length === 1 ? '' : 's'}? My Day items stay on your list. This can't be undone.`)) {
                        mp.remove(project.id);
                      }
                    }}
                    className="text-status-danger-fg hover:underline"
                  >
                    Delete
                  </button>
                </div>
              }
            />
          ) : (
            <div className="flex items-center justify-between gap-2 px-5 pl-10 text-xs text-fg-2">
              <span>{range ?? 'No dates'} <span className="text-fg-3">· {counts}</span></span>
              <button
                type="button"
                onClick={() => setEditing(true)}
                className="p-1 rounded-md text-fg-3 hover:text-accent hover:bg-surface"
                title="Edit, archive or delete"
                aria-label="Edit, archive or delete"
              >
                <Pencil size={12} />
              </button>
            </div>
          )}

          <ul className="m-0 p-0 list-none mt-2">
            {lines.map((l) =>
              l.kind === 'task' ? (
                <TaskLine
                  key={l.task.id}
                  done={l.done}
                  title={l.task.title}
                  due={l.task.due}
                  today={today}
                  onToggle={() => mp.toggleTask(l.task.id)}
                  onRemove={() => mp.removeTask(l.task.id)}
                  removeLabel="Delete task"
                />
              ) : (
                <TaskLine
                  key={l.item.id}
                  done={l.done}
                  title={l.item.title}
                  due={l.item.due}
                  today={today}
                  tag={l.item.status === 'snoozed' ? 'My Day · snoozed' : `My Day · ${KIND_LABEL[l.item.kind]}`}
                  link={l.item.link}
                  onToggle={() => onItemStatus(l.item.id, l.done ? 'open' : 'done')}
                  onRemove={() => onUnlinkItem(l.item.id)}
                  removeLabel="Take off this project (stays on My Day)"
                />
              ),
            )}
          </ul>

          <AddProjectTask onAdd={(title, due) => mp.addTask(project.id, title, due)} />
        </div>
      )}
    </li>
  );
}

function TaskLine({
  done, title, due, today, tag, link, onToggle, onRemove, removeLabel,
}: {
  done: boolean;
  title: string;
  due?: string;
  today: string;
  tag?: string;
  link?: string;
  onToggle: () => void;
  onRemove: () => void;
  removeLabel: string;
}) {
  const d = due && !done ? formatDue(due, today) : null;
  return (
    <li className="group flex items-start gap-2 px-5 pl-10 py-1">
      <button
        type="button"
        onClick={onToggle}
        className={[
          'mt-0.5 w-4 h-4 rounded border flex items-center justify-center flex-shrink-0',
          done ? 'bg-status-success-fg border-status-success-fg text-white' : 'border-gray-300 hover:border-accent',
        ].join(' ')}
        title={done ? 'Mark not done' : 'Mark done'}
        aria-label={done ? 'Mark not done' : 'Mark done'}
      >
        {done && <Check size={10} strokeWidth={3} />}
      </button>
      <span className="flex-1 min-w-0">
        <span className={`block text-xs leading-snug ${done ? 'line-through text-fg-3' : 'text-fg'}`}>{title}</span>
        {(tag || d) && (
          <span className="flex items-center gap-2 text-[10px] text-fg-3">
            {tag && <span className="font-semibold uppercase tracking-[0.06em]">{tag}</span>}
            {d && <span className={d.overdue ? 'text-status-danger-fg font-medium' : ''}>Due {d.label}</span>}
          </span>
        )}
      </span>
      {link && /^https?:\/\//i.test(link) && (
        <a href={link} target="_blank" rel="noreferrer" className="p-0.5 text-fg-3 hover:text-accent opacity-0 group-hover:opacity-100 focus:opacity-100" title="Open the source" aria-label="Open the source">
          <ExternalLink size={12} />
        </a>
      )}
      <button
        type="button"
        onClick={onRemove}
        className="p-0.5 text-fg-3 hover:text-status-danger-fg opacity-0 group-hover:opacity-100 focus:opacity-100"
        title={removeLabel}
        aria-label={removeLabel}
      >
        <X size={12} />
      </button>
    </li>
  );
}

function AddProjectTask({ onAdd }: { onAdd: (title: string, due: string | null) => void }) {
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    onAdd(title.trim(), due || null);
    setTitle('');
    setDue('');
  };
  return (
    <form onSubmit={submit} className="flex items-center gap-1.5 px-5 pl-10 pt-1.5">
      <Plus size={13} className="text-fg-3 flex-shrink-0" />
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Add a task…"
        aria-label="New project task"
        maxLength={300}
        className="flex-1 min-w-0 text-xs bg-transparent outline-none placeholder:text-fg-3"
      />
      <input
        type="date"
        value={due}
        onChange={(e) => setDue(e.target.value)}
        aria-label="Task due date"
        className="text-[11px] text-fg-2 bg-transparent border border-border rounded-md px-1 py-0.5 w-[112px]"
      />
      <button type="submit" disabled={!title.trim()} className="text-[11px] font-medium px-2 py-1 rounded-md bg-navy text-white disabled:opacity-40">
        Add
      </button>
    </form>
  );
}

// ── Create / edit ─────────────────────────────────────────────────────────────
function ProjectForm({
  initial, submitLabel, onSubmit, onCancel, extra,
}: {
  initial?: MyProject;
  submitLabel: string;
  onSubmit: (input: ProjectInput) => void | Promise<void>;
  onCancel: () => void;
  extra?: ReactNode;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [start, setStart] = useState(initial?.startDate ?? '');
  const [end, setEnd] = useState(initial?.endDate ?? '');
  const [busy, setBusy] = useState(false);
  const badDates = !!start && !!end && end < start;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || badDates || busy) return;
    setBusy(true);
    await onSubmit({ name: name.trim(), startDate: start || null, endDate: end || null });
    setBusy(false);
  };

  return (
    <form onSubmit={submit} className="px-5 py-3 bg-surface/60 border-b border-border-soft">
      <label className="block text-[11px] font-semibold text-fg-2 mb-1">
        <span className="flex items-center gap-1"><FolderKanban size={12} /> Project name</span>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. 2027 AVSS kickoff"
          maxLength={120}
          required
          className="mt-1 w-full text-sm font-normal text-fg bg-surface-2 border border-border rounded-md px-2 py-1.5 outline-none focus:border-accent"
        />
      </label>
      <div className="grid grid-cols-2 gap-2 mt-2">
        <label className="text-[11px] font-semibold text-fg-2">
          Start <span className="font-normal text-fg-3">(optional)</span>
          <input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="mt-1 w-full text-xs font-normal text-fg bg-surface-2 border border-border rounded-md px-1.5 py-1" />
        </label>
        <label className="text-[11px] font-semibold text-fg-2">
          End <span className="font-normal text-fg-3">(optional)</span>
          <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="mt-1 w-full text-xs font-normal text-fg bg-surface-2 border border-border rounded-md px-1.5 py-1" />
        </label>
      </div>
      {badDates && <p className="text-[11px] text-status-danger-fg mt-1 mb-0">The end date is before the start date.</p>}
      <div className="flex items-center gap-2 mt-3">
        <button type="submit" disabled={!name.trim() || badDates || busy} className="text-xs font-medium px-3 py-1.5 rounded-lg bg-navy text-white disabled:opacity-40">
          {submitLabel}
        </button>
        <button type="button" onClick={onCancel} className="text-xs font-medium px-3 py-1.5 rounded-lg text-fg-2 hover:bg-surface">
          Cancel
        </button>
      </div>
      {extra}
    </form>
  );
}
