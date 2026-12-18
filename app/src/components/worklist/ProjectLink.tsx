// Connect a task to a project (My Day 2.4). Linking is always Seth's call: the
// morning run can only suggest (suggested_project_id), and the database puts
// back any link the run tries to make. A link writes the project's activity log.
// Tasks can also go into one of your own projects (My projects), listed first.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { FolderOpen, FolderKanban, X, Check, Search, Plus } from 'lucide-react';
import type { Project } from '../../types';
import type { MyProject } from './types';
import { projectCode, searchProjects, shortName } from './projects';

// ── The chip for one of your own projects ─────────────────────────────────────
export function MyProjectChip({ project, onUnlink }: { project: MyProject | undefined; onUnlink?: () => void }) {
  const label = project ? shortName(project.name, 36) : 'My project';
  return (
    <span className="inline-flex items-center rounded border border-orange/40 bg-orange/[0.06] text-[10px] font-semibold text-fg max-w-[300px]">
      <span className="flex items-center gap-1 pl-1.5 pr-1 py-px truncate" title={project ? `In your project: ${project.name}` : undefined}>
        <FolderKanban size={11} className="flex-shrink-0 text-orange" />
        <span className="truncate">{label}</span>
      </span>
      {onUnlink && (
        <button
          type="button"
          onClick={onUnlink}
          className="px-1 py-px border-l border-orange/25 text-fg-3 hover:text-status-danger-fg"
          title="Take off this project"
          aria-label="Take off this project"
        >
          <X size={10} />
        </button>
      )}
    </span>
  );
}

// ── The chip on a linked task ─────────────────────────────────────────────────
export function ProjectChip({ project, onUnlink }: { project: Project | undefined; onUnlink?: () => void }) {
  const label = project ? `${projectCode(project)} · ${shortName(project.name)}` : 'Linked project';
  return (
    <span className="inline-flex items-center rounded border border-accent/25 bg-accent/[0.04] text-[10px] font-semibold text-accent max-w-[300px]">
      {project ? (
        <Link
          to={`/projects/${project.id}`}
          className="flex items-center gap-1 pl-1.5 pr-1 py-px truncate hover:underline"
          title={`Open ${project.name}`}
        >
          <FolderOpen size={11} className="flex-shrink-0" />
          <span className="truncate">{label}</span>
        </Link>
      ) : (
        <span className="flex items-center gap-1 pl-1.5 pr-1 py-px"><FolderOpen size={11} /> {label}</span>
      )}
      {onUnlink && (
        <button
          type="button"
          onClick={onUnlink}
          className="px-1 py-px border-l border-accent/15 text-fg-3 hover:text-status-danger-fg"
          title="Unlink from this project"
          aria-label="Unlink from this project"
        >
          <X size={10} />
        </button>
      )}
    </span>
  );
}

// ── The run's suggestion, waiting for a yes or no ─────────────────────────────
export function SuggestionLine({
  project, onConfirm, onDismiss,
}: { project: Project; onConfirm: () => void; onDismiss: () => void }) {
  return (
    <div className="flex items-center gap-2 mt-1.5 text-xs">
      <span className="flex items-center gap-1 text-fg-2 min-w-0">
        <FolderOpen size={12} className="text-fg-3 flex-shrink-0" />
        <span className="truncate">
          Link to <span className="font-semibold text-accent">{projectCode(project)} · {shortName(project.name, 40)}</span>?
        </span>
      </span>
      <button
        type="button"
        onClick={onConfirm}
        className="flex items-center gap-1 px-2 py-0.5 rounded-md border border-accent/25 text-accent font-medium hover:bg-surface"
      >
        <Check size={11} /> Link
      </button>
      <button
        type="button"
        onClick={onDismiss}
        className="px-2 py-0.5 rounded-md text-fg-3 hover:text-fg hover:bg-surface"
        title="Not this project. The run won't suggest it again for this task."
      >
        No
      </button>
    </div>
  );
}

// ── The picker ────────────────────────────────────────────────────────────────
interface ModalProps {
  /** What's being connected: a task title, a read-me line or a note. */
  title: string;
  /** Heading; "Connect project" by default. */
  heading?: string;
  /** One line under the title, e.g. who will see it once shared. */
  hint?: string;
  projects: Project[];
  /** Projects linked on other tasks, most recent first: offered before typing. */
  recent: Project[];
  onPick: (projectId: string) => void;
  onClose: () => void;
  /** Your own active projects (tasks only). Shown first; a name with no match can be created. */
  mine?: MyProject[];
  onPickMine?: (myProjectId: string) => void;
  onCreateMine?: (name: string) => void;
}

type Entry =
  | { type: 'mine'; project: MyProject }
  | { type: 'create'; name: string }
  | { type: 'job'; project: Project };

const entryKey = (e: Entry) => (e.type === 'create' ? 'create' : `${e.type}:${e.project.id}`);

export function ConnectProjectModal({
  title, heading = 'Connect project', hint, projects, recent, onPick, onClose, mine, onPickMine, onCreateMine,
}: ModalProps) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const q = query.trim();
  const jobs = useMemo(() => (q ? searchProjects(projects, q) : recent.slice(0, 6)), [projects, recent, q]);
  const mineHits = useMemo(() => {
    if (!mine || !onPickMine) return [];
    if (!q) return mine.slice(0, 6);
    const words = q.toLowerCase().split(/\s+/);
    return mine.filter((p) => words.every((w) => p.name.toLowerCase().includes(w))).slice(0, 6);
  }, [mine, onPickMine, q]);
  const canCreate = !!onCreateMine && q.length > 0 && !mine?.some((p) => p.name.trim().toLowerCase() === q.toLowerCase());
  const entries: Entry[] = [
    ...mineHits.map((p): Entry => ({ type: 'mine', project: p })),
    ...(canCreate ? [{ type: 'create', name: q } as Entry] : []),
    ...jobs.map((p): Entry => ({ type: 'job', project: p })),
  ];
  const pick = (e: Entry | undefined) => {
    if (!e) return;
    if (e.type === 'mine') onPickMine?.(e.project.id);
    else if (e.type === 'create') onCreateMine?.(e.name.slice(0, 120));
    else onPick(e.project.id);
  };
  const firstJob = entries.findIndex((e) => e.type === 'job');
  // Jobs get a heading when they follow your projects, or when they're the recent list.
  const jobsLabel = onPickMine ? (q ? 'Jobs' : 'Jobs linked recently') : (q ? null : 'Linked recently');

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4">
      <div className="fixed inset-0 bg-black/40" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-label={heading} className="relative bg-surface-2 rounded-xl shadow-2xl w-full max-w-lg">
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-border">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-accent">{heading}</h2>
            <p className="text-xs text-fg-2 truncate" title={title}>{title}</p>
            {hint && <p className="text-[11px] text-fg-3 mt-0.5">{hint}</p>}
          </div>
          <button onClick={onClose} className="p-1 rounded-lg hover:bg-surface text-fg-3" aria-label="Close"><X size={18} /></button>
        </div>

        <div className="px-5 pt-3">
          <label className="flex items-center gap-2 border border-border rounded-lg px-3 py-2 focus-within:border-accent">
            <Search size={14} className="text-fg-3" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => { setQuery(e.target.value); setActive(0); }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, entries.length - 1)); }
                if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
                if (e.key === 'Enter') { e.preventDefault(); pick(entries[active]); }
              }}
              placeholder={onPickMine ? 'Your project, or a job name, number or code' : 'Name, number, client or code'}
              aria-label="Search projects"
              className="flex-1 text-sm outline-none bg-transparent"
            />
          </label>
        </div>

        <div className="px-2 py-2 min-h-[120px] max-h-[60vh] overflow-y-auto">
          {entries.map((e, idx) => (
            <div key={entryKey(e)}>
              {idx === 0 && e.type !== 'job' && <SectionLabel>My projects</SectionLabel>}
              {idx === firstJob && jobsLabel && <SectionLabel>{jobsLabel}</SectionLabel>}
              <button
                type="button"
                onClick={() => pick(e)}
                onMouseEnter={() => setActive(idx)}
                className={['w-full flex items-center gap-3 px-3 py-2 rounded-lg text-left', idx === active ? 'bg-surface' : ''].join(' ')}
              >
                {e.type === 'job' ? (
                  <>
                    <span className="text-[11px] font-semibold text-accent tabular-nums w-[104px] flex-shrink-0 truncate">{projectCode(e.project)}</span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm text-fg truncate">{e.project.name}</span>
                      <span className="block text-xs text-fg-3 truncate">{[e.project.client, e.project.status].filter(Boolean).join(' · ')}</span>
                    </span>
                  </>
                ) : e.type === 'mine' ? (
                  <>
                    <FolderKanban size={15} className="text-orange flex-shrink-0" />
                    <span className="flex-1 min-w-0 text-sm text-fg truncate">{e.project.name}</span>
                  </>
                ) : (
                  <>
                    <Plus size={15} className="text-accent flex-shrink-0" />
                    <span className="flex-1 min-w-0 text-sm text-fg truncate">
                      Create project <span className="font-semibold">"{e.name}"</span>
                    </span>
                  </>
                )}
              </button>
            </div>
          ))}
          {q && entries.length === 0 && (
            <p className="px-3 py-6 text-center text-sm text-fg-2">No project matches "{q}".</p>
          )}
          {!q && entries.length === 0 && (
            <p className="px-3 py-6 text-center text-sm text-fg-3">Type to search {projects.length.toLocaleString()} projects.</p>
          )}
        </div>
      </div>
    </div>
  );
}

function SectionLabel({ children }: { children: ReactNode }) {
  return <div className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-fg-3">{children}</div>;
}
