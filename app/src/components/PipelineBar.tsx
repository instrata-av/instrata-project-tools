import type { ReactNode } from 'react';
import type { ProjectPhase, ProjectStatus } from '../types';
import { PHASES } from '../lib/phase';

export interface PipelineTileSpec {
  key: ProjectStatus;
  /** Label text color. */
  color: string;
  /** Dot and progress-bar fill. */
  dot: string;
  /** Faint wash behind the tile while it's the active filter. */
  bg: string;
}

// Tailwind only emits the palette variables that some class uses, so the
// inline styles below carry the light-mode hex as a fallback. Dark mode
// defines every one of them in index.css.
const DOT = {
  green: 'var(--color-green-600, #16A34A)',
  gray: 'var(--color-gray-400, #9CA3AF)',
  orange: 'var(--color-orange)',
  blue: 'var(--color-blue)',
  yellow: 'var(--color-yellow-500, #EAB308)',
  red: 'var(--color-red-600, #DC2626)',
  navy: 'var(--color-accent)',
};

// Pre-sales tiles: the buckets that matter for the sales pipeline. Off-pipeline
// states (On Hold / Declined to Bid / Rebid) deliberately omitted so the row
// stays scannable — those projects are still visible in the list below.
export const PRE_SALES_TILES: PipelineTileSpec[] = [
  { key: 'Not Started', color: 'var(--color-status-neutral-fg)', dot: DOT.gray, bg: 'var(--color-status-neutral-bg)' },
  { key: 'In Progress', color: 'var(--color-orange-dark)', dot: DOT.orange, bg: 'color-mix(in srgb, var(--color-orange) 12%, transparent)' },
  { key: 'Review',      color: 'var(--color-status-info-fg)', dot: DOT.blue, bg: 'var(--color-status-info-bg)' },
  { key: 'Follow Up',   color: 'var(--color-status-warn-fg)', dot: DOT.yellow, bg: 'var(--color-status-warn-bg)' },
  { key: 'Won',         color: 'var(--color-status-success-fg)', dot: DOT.green, bg: 'var(--color-status-success-bg)' },
  { key: 'Lost',        color: 'var(--color-status-danger-fg)', dot: DOT.red, bg: 'var(--color-status-danger-bg)' },
];

// Post-sales tiles: delivery pipeline. "Won" appears first because it's the
// landing state from Monday's pre-sales → post-sales duplication automation
// (≈ "just arrived, not yet started").
export const POST_SALES_TILES: PipelineTileSpec[] = [
  { key: 'Won',         color: 'var(--color-status-success-fg)', dot: DOT.green, bg: 'var(--color-status-success-bg)' },
  { key: 'Not Started', color: 'var(--color-status-neutral-fg)', dot: DOT.gray, bg: 'var(--color-status-neutral-bg)' },
  { key: 'In Progress', color: 'var(--color-orange-dark)', dot: DOT.orange, bg: 'color-mix(in srgb, var(--color-orange) 12%, transparent)' },
  { key: 'Install',     color: 'var(--color-status-info-fg)', dot: DOT.blue, bg: 'color-mix(in srgb, var(--color-blue) 12%, transparent)' },
  { key: 'Close Out',   color: 'var(--color-accent)', dot: DOT.navy, bg: 'color-mix(in srgb, var(--color-accent) 12%, transparent)' },
  { key: 'Completed',   color: 'var(--color-status-success-fg)', dot: DOT.green, bg: 'var(--color-status-success-bg)' },
];

export function tilesForPhase(phase: ProjectPhase): PipelineTileSpec[] {
  return phase === 'Pre-Sales' ? PRE_SALES_TILES : POST_SALES_TILES;
}

interface PipelineBarProps {
  tiles: PipelineTileSpec[];
  counts: Map<ProjectStatus, number>;
  total: number;
  selected: 'All' | ProjectStatus;
  onSelect: (s: 'All' | ProjectStatus) => void;
  phaseView: ProjectPhase;
  onPhaseChange: (p: ProjectPhase) => void;
  /** Project count per phase, shown on the phase tiles. */
  phaseCounts: Record<ProjectPhase, number>;
  /** Short note on the right of the header row (what the counts cover). */
  hint?: ReactNode;
}

/**
 * Pipeline card: Pre-Sales / Post-Sales tiles on the left pick the board, the
 * status tiles on the right filter the list below. There's no "All" tile:
 * clicking the selected phase tile, or the selected status tile again, clears
 * the status filter.
 */
export function PipelineBar({
  tiles, counts, total, selected, onSelect, phaseView, onPhaseChange, phaseCounts, hint,
}: PipelineBarProps) {
  return (
    <section className="flex flex-wrap bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden">
      <div
        role="radiogroup"
        aria-label="Project phase"
        className="box-border flex-[1_1_220px] max-w-full flex flex-col gap-2 p-3 bg-surface border-r border-border"
      >
        {PHASES.map((p) => (
          <PhaseTile
            key={p}
            phase={p}
            count={phaseCounts[p]}
            active={phaseView === p}
            onClick={() => (phaseView === p ? onSelect('All') : onPhaseChange(p))}
          />
        ))}
      </div>

      <div className="flex-[999_1_560px] min-w-0 flex flex-col">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-border">
          <h2 className="m-0 text-[10px] leading-normal font-bold tracking-[0.15em] uppercase text-orange">
            {phaseView} Pipeline
          </h2>
          <p className="m-0 text-xs leading-normal text-fg-2">
            {hint ?? 'Click a status to filter'}
          </p>
        </div>
        <div
          className="grid gap-2 px-5 py-4"
          style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(120px, 100%), 1fr))' }}
        >
          {tiles.map((s) => {
            const count = counts.get(s.key) ?? 0;
            const pct = total ? Math.round((count / total) * 100) : 0;
            const active = selected === s.key;
            return (
              <StageTile
                key={s.key}
                spec={s}
                count={count}
                pct={pct}
                active={active}
                onClick={() => onSelect(active ? 'All' : s.key)}
              />
            );
          })}
        </div>
      </div>
    </section>
  );
}

function PhaseTile({ phase, count, active, onClick }: {
  phase: ProjectPhase;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      title={active ? 'Show every status' : `Switch to ${phase}`}
      className={[
        'flex flex-col items-start gap-0.5 w-full px-4 py-3.5 rounded-lg border text-left transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-orange/30',
        active
          ? 'bg-navy border-navy text-white'
          : 'bg-surface-2 border-border text-fg hover:border-accent hover:bg-surface',
      ].join(' ')}
    >
      <span
        className={`text-[10px] leading-[1.3] font-bold tracking-[0.15em] uppercase ${active ? 'text-orange' : 'text-fg-2'}`}
      >
        {phase}
      </span>
      <span className="flex items-baseline gap-2">
        <span className={`font-mono text-[30px] leading-[1.2] font-bold ${active ? 'text-white' : 'text-accent'}`}>
          {count}
        </span>
        <span className={`text-xs ${active ? 'text-white/75' : 'text-fg-2'}`}>
          project{count === 1 ? '' : 's'}
        </span>
      </span>
    </button>
  );
}

function StageTile({ spec, count, pct, active, onClick }: {
  spec: PipelineTileSpec;
  count: number;
  pct: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`flex flex-col gap-2 px-3.5 py-3 rounded-lg border text-left transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-orange/30 ${active ? '' : 'border-transparent hover:bg-surface'}`}
      style={active ? {
        background: spec.bg,
        borderColor: spec.color,
        boxShadow: `inset 0 -2px 0 ${spec.color}`,
      } : undefined}
    >
      <span
        className="flex items-center gap-1.5 text-[10px] font-bold tracking-[0.12em] uppercase whitespace-nowrap"
        style={{ color: spec.color }}
      >
        <span aria-hidden className="w-[7px] h-[7px] rounded-full flex-shrink-0" style={{ background: spec.dot }} />
        {spec.key}
      </span>
      <span className="font-mono text-2xl leading-[1.2] font-bold text-fg">{count}</span>
      <span aria-hidden className="block w-full h-[3px] rounded-full bg-border overflow-hidden">
        <span className="block h-[3px] transition-[width]" style={{ width: `${pct}%`, background: spec.dot }} />
      </span>
      <span className="text-[11px] leading-[1.4] text-fg-2">{pct}% of pipeline</span>
    </button>
  );
}

/**
 * Build a status → count map for a slice of projects under a given phase.
 * Caller decides the slice (all projects, my projects, etc.) — keeping the
 * counter dumb keeps it reusable.
 */
export function buildPipelineCounts(
  projects: Array<{ phase: ProjectPhase; status: ProjectStatus }>,
  phase: ProjectPhase,
  tiles: PipelineTileSpec[],
): { counts: Map<ProjectStatus, number>; total: number } {
  const counts = new Map<ProjectStatus, number>();
  for (const t of tiles) counts.set(t.key, 0);
  let total = 0;
  for (const p of projects) {
    if (p.phase !== phase) continue;
    total += 1;
    if (counts.has(p.status)) {
      counts.set(p.status, counts.get(p.status)! + 1);
    }
  }
  return { counts, total };
}
