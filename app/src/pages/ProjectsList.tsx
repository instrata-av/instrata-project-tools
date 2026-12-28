import { useMemo, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Plus, Search, ChevronRight, ChevronLeft, ChevronsLeft, ChevronsRight, UserPlus, Check, Loader2,
} from 'lucide-react';
import { useStore } from '../store';
import { StatusBadge } from '../components/StatusBadge';
import { DToolsSyncDot } from '../components/DToolsSyncDot';
import { PageHeader } from '../components/ui';
import { PipelineBar, tilesForPhase, buildPipelineCounts } from '../components/PipelineBar';
import { countByPhase, otherPhase, useStoredPhase, PHASE_STYLE } from '../lib/phase';
import type { ProjectPhase, ProjectStatus } from '../types';

// Rows per page. The choice is remembered per browser.
const PAGE_SIZES = [25, 50, 100] as const;
const PAGE_SIZE_KEY = 'ipt.projectsList.pageSize';

// Project column width in px (padding included). Names longer than the
// column are cut off with an ellipsis; hovering shows the full name. Users
// can drag the column edge wider or narrower; double-click resets it. The
// width is remembered per browser.
const NAME_COL_DEFAULT = 340;
const NAME_COL_MIN = 200;
const NAME_COL_MAX = 900;
const NAME_COL_KEY = 'ipt.projectsList.nameColWidth';
const NAME_COL_PAD_X = 40; // px-5 on each side

function readStoredNumber(key: string, fallback: number, isValid: (n: number) => boolean): number {
  try {
    const n = Number(localStorage.getItem(key));
    return Number.isFinite(n) && isValid(n) ? n : fallback;
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: number | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(value));
  } catch { /* storage blocked */ }
}

const clampNameWidth = (w: number) => Math.round(Math.min(NAME_COL_MAX, Math.max(NAME_COL_MIN, w)));

export function ProjectsList() {
  const navigate = useNavigate();
  // Global registry: every authenticated user sees every project. RLS on the
  // server enforces the same thing — this page deliberately does not scope
  // to membership. The Dashboard is the user-scoped view.
  const projects = useStore((s) => s.projects);
  const myProjectIds = useStore((s) => s.myProjectIds);
  const addSelfToProject = useStore((s) => s.addSelfToProject);

  const [search, setSearch] = useState('');
  // Remembered per browser; first visit defaults to Pre-Sales.
  const [phaseView, setPhaseView] = useStoredPhase('ipt.projectsList.phase');
  const [statusFilter, setStatusFilter] = useState<'All' | ProjectStatus>('All');
  const [buFilter, setBuFilter] = useState<string>('All');

  // Local UX state for the "Add me" affordance — keeps the row in a loading
  // state until the optimistic write resolves so a fast double-click can't
  // fire two inserts.
  const [pendingAddIds, setPendingAddIds] = useState<Set<string>>(() => new Set());

  const tiles = tilesForPhase(phaseView);

  // Pipeline counts reflect EVERY project in the active phase — this is the
  // org-wide registry view, so tiles answer "how many projects are in each
  // status across the company."
  const { counts: pipelineCounts, total: phaseProjectTotal } = useMemo(
    () => buildPipelineCounts(projects, phaseView, tiles),
    [projects, phaseView, tiles],
  );

  const businessUnits = useMemo(() => {
    const set = new Set<string>();
    for (const p of projects) if (p.businessUnit) set.add(p.businessUnit);
    return Array.from(set).sort();
  }, [projects]);

  const query = search.trim().toLowerCase();

  const filtered = useMemo(() => {
    return projects
      .filter((p) => {
        if (p.phase !== phaseView) return false;
        if (statusFilter !== 'All' && p.status !== statusFilter) return false;
        if (buFilter !== 'All' && p.businessUnit !== buFilter) return false;
        return matchesQuery(p, query);
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [projects, query, phaseView, statusFilter, buFilter]);

  const phaseCounts = useMemo(() => countByPhase(projects), [projects]);

  // When someone searches, count matches on the *other* phase too, so a
  // project that's on the wrong side of the toggle doesn't just look missing.
  // Status filter is ignored here: the two phases use different statuses and
  // switching phase resets it anyway.
  const altPhase = otherPhase(phaseView);
  const altPhaseMatches = useMemo(() => {
    if (!query) return 0;
    return projects.filter((p) =>
      p.phase === altPhase
      && (buFilter === 'All' || p.businessUnit === buFilter)
      && matchesQuery(p, query),
    ).length;
  }, [projects, query, altPhase, buFilter]);

  const filtersActive = search.trim() !== '' || statusFilter !== 'All' || buFilter !== 'All';
  const totalInPhase = projects.filter((p) => p.phase === phaseView).length;

  // ── Pagination ────────────────────────────────────────────────────────
  const [pageSize, setPageSize] = useState<number>(() =>
    readStoredNumber(PAGE_SIZE_KEY, PAGE_SIZES[0], (n) => (PAGE_SIZES as readonly number[]).includes(n)),
  );
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  // Clamp in case the list shrank underneath us (e.g. a live Monday refresh).
  const currentPage = Math.min(page, pageCount - 1);
  const pageStart = currentPage * pageSize;
  const pageRows = filtered.slice(pageStart, pageStart + pageSize);

  // Any filter change starts the list over at page 1.
  const updateSearch = (v: string) => { setSearch(v); setPage(0); };
  const updateStatus = (s: 'All' | ProjectStatus) => { setStatusFilter(s); setPage(0); };
  const updateBu = (bu: string) => { setBuFilter(bu); setPage(0); };
  const updatePhase = (p: ProjectPhase) => { setPhaseView(p); setStatusFilter('All'); setPage(0); };
  const updatePageSize = (n: number) => {
    // Keep the first visible row on screen when the page size changes.
    setPage(Math.floor(pageStart / n));
    setPageSize(n);
    writeStored(PAGE_SIZE_KEY, n);
  };

  // ── Resizable, sticky Project column ──────────────────────────────────
  const [nameWidth, setNameWidth] = useState<number>(() =>
    readStoredNumber(NAME_COL_KEY, NAME_COL_DEFAULT, (n) => n >= NAME_COL_MIN && n <= NAME_COL_MAX),
  );

  const startNameResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startWidth = nameWidth;
    let latest = startWidth;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      latest = clampNameWidth(startWidth + ev.clientX - startX);
      setNameWidth(latest);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      writeStored(NAME_COL_KEY, latest);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const nudgeNameWidth = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    let next: number | null = null;
    if (e.key === 'ArrowLeft') next = clampNameWidth(nameWidth - step);
    else if (e.key === 'ArrowRight') next = clampNameWidth(nameWidth + step);
    else if (e.key === 'Home' || e.key === 'Enter') next = NAME_COL_DEFAULT;
    if (next === null) return;
    e.preventDefault();
    setNameWidth(next);
    writeStored(NAME_COL_KEY, next === NAME_COL_DEFAULT ? null : next);
  };

  const resetNameWidth = () => {
    setNameWidth(NAME_COL_DEFAULT);
    writeStored(NAME_COL_KEY, null);
  };

  const handleAddMe = async (projectId: string) => {
    if (pendingAddIds.has(projectId) || myProjectIds.has(projectId)) return;
    setPendingAddIds((s) => new Set(s).add(projectId));
    try {
      await addSelfToProject(projectId);
    } finally {
      setPendingAddIds((s) => {
        const next = new Set(s);
        next.delete(projectId);
        return next;
      });
    }
  };

  return (
    <div className="px-8 pt-7 pb-10 max-w-[1400px]">
      <PageHeader
        eyebrow="Workspace"
        title="Projects"
        subtitle={
          <>
            {filtered.length}
            {filtersActive && <> of {totalInPhase}</>}
            {' '}project{filtered.length === 1 ? '' : 's'}
            {' · '}
            Live from Monday.com
          </>
        }
        actions={
          <button onClick={() => navigate('/projects/new')} className="btn-orange">
            <Plus size={16} /> New Project
          </button>
        }
      />

      {/* Pipeline tiles + phase toggle — drives status filter for the list below */}
      <PipelineBar
        tiles={tiles}
        counts={pipelineCounts}
        total={phaseProjectTotal}
        selected={statusFilter}
        onSelect={updateStatus}
        phaseView={phaseView}
        onPhaseChange={updatePhase}
        phaseCounts={phaseCounts}
        hint={<>Showing <strong className="text-fg">all</strong> projects · click a status to filter the list below</>}
      />

      {/* Filter bar */}
      <div className="flex items-center gap-3 mt-5 mb-5 flex-wrap">
        <div className="relative flex-1 min-w-[240px] max-w-md">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-2 pointer-events-none" />
          <input
            value={search}
            onChange={(e) => updateSearch(e.target.value)}
            placeholder="Search name, number, client, or BU"
            className="input"
            style={{ paddingLeft: '2.5rem' }}
          />
        </div>

        <select
          value={buFilter}
          onChange={(e) => updateBu(e.target.value)}
          className="input"
          style={{ width: 'auto', minWidth: 180, paddingTop: '0.5rem', paddingBottom: '0.5rem' }}
        >
          <option value="All">All Business Units</option>
          {businessUnits.map((bu) => (
            <option key={bu} value={bu}>{bu}</option>
          ))}
        </select>

        {statusFilter !== 'All' && (
          <button
            onClick={() => updateStatus('All')}
            className="inline-flex items-center gap-1.5 bg-accent/[0.06] text-accent text-xs font-semibold px-2.5 py-1.5 rounded-md hover:bg-accent/10 transition-colors"
          >
            Status: {statusFilter}
            <span aria-hidden>×</span>
          </button>
        )}
      </div>

      {/* Search also matches on the other phase: say so above the table. */}
      {filtered.length > 0 && altPhaseMatches > 0 && (
        <div
          className="flex items-center gap-3 mb-3 px-3.5 py-2 rounded-lg text-[13px] text-fg-2"
          style={{ background: PHASE_STYLE[altPhase].tint }}
        >
          <span>
            <span className="font-semibold" style={{ color: PHASE_STYLE[altPhase].text }}>
              {altPhaseMatches} more
            </span>{' '}
            match{altPhaseMatches === 1 ? 'es' : ''} “{search.trim()}” in {altPhase}.
          </span>
          <SwitchPhaseButton phase={altPhase} onClick={() => updatePhase(altPhase)} compact>
            Show {altPhase.toLowerCase()}
          </SwitchPhaseButton>
        </div>
      )}

      {/* Table in card. The table scrolls sideways inside the card when the
          columns can't all fit; the Project column stays pinned on the left
          so the name is always readable. The pager sits below the scroll
          area so its controls (and the scrollbar above them) stay close to
          the rows instead of hundreds of rows down the page. */}
      <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden">
        {filtered.length === 0 ? (
          <div className="px-6 py-16 text-center text-sm text-fg-2">
            {altPhaseMatches > 0 ? (
              <div className="flex flex-col items-center gap-3">
                <div>
                  No {phaseView.toLowerCase()} projects match these filters.{' '}
                  <span className="font-semibold text-fg">
                    {altPhaseMatches} {altPhase.toLowerCase()} project{altPhaseMatches === 1 ? '' : 's'} match
                    {altPhaseMatches === 1 ? 'es' : ''} “{search.trim()}”.
                  </span>
                </div>
                <SwitchPhaseButton phase={altPhase} onClick={() => updatePhase(altPhase)}>
                  Show {altPhase.toLowerCase()} matches
                </SwitchPhaseButton>
              </div>
            ) : (
              'No projects match these filters.'
            )}
          </div>
        ) : (
          <>
          <div className="overflow-x-auto">
          <table className="w-full min-w-[960px]">
            <thead className="bg-navy text-white text-left text-[11px]">
              <tr>
                <th
                  className="sticky left-0 z-20 bg-navy px-5 py-2.5 font-semibold uppercase tracking-[0.05em] shadow-[1px_0_0_rgba(255,255,255,0.18)]"
                  style={{ width: nameWidth, minWidth: nameWidth, maxWidth: nameWidth }}
                >
                  Project
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize Project column"
                    aria-valuemin={NAME_COL_MIN}
                    aria-valuemax={NAME_COL_MAX}
                    aria-valuenow={nameWidth}
                    tabIndex={0}
                    title="Drag to resize · double-click to reset"
                    onPointerDown={startNameResize}
                    onDoubleClick={resetNameWidth}
                    onKeyDown={nudgeNameWidth}
                    onClick={(e) => e.stopPropagation()}
                    className="group/resize absolute top-0 -right-1.5 z-10 h-full w-3 cursor-col-resize touch-none flex justify-center outline-none"
                  >
                    <span className="h-full w-[3px] rounded-full bg-transparent transition-colors group-hover/resize:bg-orange group-focus-visible/resize:bg-orange" />
                  </div>
                </th>
                <th className="px-5 py-2.5 font-semibold uppercase tracking-[0.05em]">Number</th>
                <th className="px-5 py-2.5 font-semibold uppercase tracking-[0.05em]">Client</th>
                <th className="px-5 py-2.5 font-semibold uppercase tracking-[0.05em]">Business Unit</th>
                <th className="px-5 py-2.5 font-semibold uppercase tracking-[0.05em]">Status</th>
                <th className="px-5 py-2.5 font-semibold uppercase tracking-[0.05em]">Updated</th>
                <th className="px-2 py-2.5" aria-label="Membership" />
                <th className="px-2 py-2.5" aria-label="Open" />
              </tr>
            </thead>
            <tbody>
              {pageRows.map((project, i) => {
                const accent = phaseAccent(project.phase);
                const isMember = myProjectIds.has(project.id);
                const isPending = pendingAddIds.has(project.id);
                const stripe = i % 2 === 1;
                return (
                  <tr
                    key={project.id}
                    onClick={() => navigate(`/projects/${project.id}`)}
                    className={`group cursor-pointer transition-colors border-t border-border-soft ${
                      stripe ? 'bg-surface/30 hover:bg-surface/60' : 'hover:bg-surface/60'
                    }`}
                  >
                    {/* Pinned cell: needs an opaque background so the columns
                        scrolling underneath don't show through. The overlay
                        repeats the row's stripe/hover tint on top of it. */}
                    <td
                      className="sticky left-0 z-10 bg-surface-2 px-5 py-3 shadow-[1px_0_0_var(--color-border)]"
                      style={{ width: nameWidth, minWidth: nameWidth, maxWidth: nameWidth }}
                    >
                      <div
                        aria-hidden
                        className={`absolute inset-0 pointer-events-none transition-colors ${
                          stripe ? 'bg-surface/30 group-hover:bg-surface/60' : 'group-hover:bg-surface/60'
                        }`}
                      />
                      <div className="relative flex items-center gap-3" style={{ width: nameWidth - NAME_COL_PAD_X }}>
                        <div className="w-[3px] h-9 rounded-sm flex-shrink-0" style={{ background: accent }} />
                        <div className="min-w-0 flex-1 flex items-center gap-2">
                          <DToolsSyncDot project={project} />
                          <span className="min-w-0 text-sm font-semibold text-fg truncate" title={project.name}>
                            {project.name}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="px-5 py-3 text-[13px] font-mono text-fg-2 whitespace-nowrap">{project.number}</td>
                    <td className="px-5 py-3 text-[13px] text-fg-2">{project.client || '—'}</td>
                    <td className="px-5 py-3 text-[13px] text-fg-2 whitespace-nowrap">{project.businessUnit || '—'}</td>
                    <td className="px-5 py-3 whitespace-nowrap"><StatusBadge status={project.status} dot /></td>
                    <td className="px-5 py-3 text-[12px] text-fg-2 whitespace-nowrap">{project.updatedAt}</td>
                    <td className="px-2 py-3 whitespace-nowrap">
                      {isMember ? (
                        <span
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full"
                          title="You're on this project"
                        >
                          <Check size={11} /> On
                        </span>
                      ) : (
                        <button
                          onClick={(e) => { e.stopPropagation(); handleAddMe(project.id); }}
                          disabled={isPending}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-accent bg-accent/[0.06] hover:bg-accent/10 disabled:opacity-60 disabled:cursor-not-allowed px-2 py-1 rounded-md transition-colors"
                          title="Add yourself to this project"
                        >
                          {isPending
                            ? <Loader2 size={11} className="animate-spin" />
                            : <UserPlus size={11} />}
                          Add me
                        </button>
                      )}
                    </td>
                    <td className="px-2 py-3 text-right pr-4">
                      <ChevronRight size={14} className="text-fg-2 inline" />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>

          {/* Pager */}
          <div className="flex items-center justify-between gap-4 flex-wrap px-5 py-3 border-t border-border text-[12px] text-fg-2">
            <div>
              Showing{' '}
              <span className="font-semibold text-fg">
                {pageStart + 1}–{pageStart + pageRows.length}
              </span>
              {' '}of {filtered.length}
            </div>
            <div className="flex items-center gap-5">
              <label className="flex items-center gap-2">
                Rows per page
                <select
                  value={pageSize}
                  onChange={(e) => updatePageSize(Number(e.target.value))}
                  className="input"
                  style={{ width: 'auto', paddingTop: '0.25rem', paddingBottom: '0.25rem', fontSize: 12 }}
                >
                  {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <div className="flex items-center gap-1">
                <PagerButton label="First page" disabled={currentPage === 0} onClick={() => setPage(0)}>
                  <ChevronsLeft size={14} />
                </PagerButton>
                <PagerButton label="Previous page" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>
                  <ChevronLeft size={14} />
                </PagerButton>
                <span className="px-2 whitespace-nowrap">
                  Page <span className="font-semibold text-fg">{currentPage + 1}</span> of {pageCount}
                </span>
                <PagerButton label="Next page" disabled={currentPage >= pageCount - 1} onClick={() => setPage(currentPage + 1)}>
                  <ChevronRight size={14} />
                </PagerButton>
                <PagerButton label="Last page" disabled={currentPage >= pageCount - 1} onClick={() => setPage(pageCount - 1)}>
                  <ChevronsRight size={14} />
                </PagerButton>
              </div>
            </div>
          </div>
          </>
        )}
      </div>
    </div>
  );
}

function PagerButton({ label, disabled, onClick, children }: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex items-center justify-center w-7 h-7 rounded-md text-fg-2 hover:bg-surface hover:text-fg disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent transition-colors"
    >
      {children}
    </button>
  );
}

function phaseAccent(phase: ProjectPhase): string {
  return PHASE_STYLE[phase].fill;
}

function matchesQuery(
  p: { name: string; number: string; client: string; businessUnit?: string | null },
  q: string,
): boolean {
  if (!q) return true;
  return (
    p.name.toLowerCase().includes(q)
    || p.number.toLowerCase().includes(q)
    || p.client.toLowerCase().includes(q)
    || (p.businessUnit?.toLowerCase().includes(q) ?? false)
  );
}

function SwitchPhaseButton({ phase, onClick, compact, children }: {
  phase: ProjectPhase;
  onClick: () => void;
  compact?: boolean;
  children: ReactNode;
}) {
  const s = PHASE_STYLE[phase];
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 font-semibold rounded-md transition-opacity hover:opacity-90 ${
        compact ? 'text-[12px] px-2.5 py-1' : 'text-[13px] px-3.5 py-1.5'
      }`}
      style={{ background: s.fill, color: s.on }}
    >
      {children}
      <ChevronRight size={compact ? 13 : 14} />
    </button>
  );
}
