import type { ReactNode } from 'react';
import { Sparkles } from 'lucide-react';
import type { ProjectPhase, ProjectStatus } from '../types';
import { PHASES, PHASE_STYLE } from '../lib/phase';

export interface PipelineTileSpec {
  key: ProjectStatus;
  color: string;
  bg: string;
}

// Pre-sales bar: the buckets that matter for the sales pipeline. Off-pipeline
// states (On Hold / Declined to Bid / Rebid) deliberately omitted so the bar
// stays scannable — those projects are still visible in the table below.
export const PRE_SALES_TILES: PipelineTileSpec[] = [
  { key: 'Not Started', color: 'var(--color-gray-400, #9CA3AF)', bg: 'var(--color-status-neutral-bg)' },
  { key: 'In Progress', color: 'var(--color-orange-dark)', bg: 'color-mix(in srgb, var(--color-orange) 12%, transparent)' },
  { key: 'Review',      color: 'var(--color-status-info-fg)', bg: 'var(--color-status-info-bg)' },
  { key: 'Follow Up',   color: 'var(--color-status-warn-fg)', bg: 'var(--color-status-warn-bg)' },
  { key: 'Won',         color: 'var(--color-status-success-fg)', bg: 'var(--color-status-success-bg)' },
  { key: 'Lost',        color: 'var(--color-status-danger-fg)', bg: 'var(--color-status-danger-bg)' },
];

// Post-sales bar: delivery pipeline. "Won" appears first because it's the
// landing state from Monday's pre-sales → post-sales duplication automation
// (≈ "just arrived, not yet started").
export const POST_SALES_TILES: PipelineTileSpec[] = [
  { key: 'Won',         color: 'var(--color-status-success-fg)', bg: 'var(--color-status-success-bg)' },
  { key: 'Not Started', color: 'var(--color-gray-400, #9CA3AF)', bg: 'var(--color-status-neutral-bg)' },
  { key: 'In Progress', color: 'var(--color-orange-dark)', bg: 'color-mix(in srgb, var(--color-orange) 12%, transparent)' },
  { key: 'Install',     color: 'var(--color-blue)', bg: 'color-mix(in srgb, var(--color-blue) 12%, transparent)' },
  { key: 'Close Out',   color: 'var(--color-accent)', bg: 'color-mix(in srgb, var(--color-accent) 12%, transparent)' },
  { key: 'Completed',   color: 'var(--color-status-success-fg)', bg: 'var(--color-status-success-bg)' },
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
  /** Project count per phase, shown on the toggle so the other side's size
   *  is visible without switching. Omit to hide the counts. */
  phaseCounts?: Record<ProjectPhase, number>;
  /** Optional eyebrow label override (defaults to "{phase} pipeline"). */
  eyebrow?: string;
  /** Optional footer text override; pass null to hide the footer entirely. */
  footer?: ReactNode | null;
}

export function PipelineBar({
  tiles, counts, total, selected, onSelect, phaseView, onPhaseChange, phaseCounts, eyebrow, footer,
}: PipelineBarProps) {
  const look = PHASE_STYLE[phaseView];
  return (
    <div className="relative bg-surface-2 border border-border rounded-xl shadow-sm p-1 overflow-hidden">
      {/* Phase band: the whole card reads blue or orange at a glance. */}
      <div aria-hidden className="absolute inset-x-0 top-0 h-1 transition-colors" style={{ background: look.fill }} />

      <div className="flex items-center justify-between gap-3 flex-wrap px-2 pt-3 pb-2">
        <div
          role="radiogroup"
          aria-label="Project phase"
          className="inline-flex items-center gap-1 p-1 rounded-lg border border-border bg-surface/60"
        >
          {PHASES.map((p) => {
            const active = phaseView === p;
            const s = PHASE_STYLE[p];
            return (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => { if (!active) onPhaseChange(p); }}
                className={[
                  'inline-flex items-center gap-2 px-3.5 py-1.5 rounded-md text-sm font-semibold whitespace-nowrap transition-colors',
                  active ? 'shadow-sm' : 'text-fg-2 hover:bg-surface-2',
                ].join(' ')}
                style={active ? { background: s.fill, color: s.on } : undefined}
              >
                {p}
                {phaseCounts && (
                  <span
                    className="min-w-[1.5rem] text-center text-[11px] font-bold font-mono px-1.5 py-0.5 rounded-full"
                    style={
                      active
                        ? { background: `color-mix(in srgb, ${s.on} 16%, transparent)` }
                        : { background: s.tint, color: s.text }
                    }
                  >
                    {phaseCounts[p]}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="text-[11px] font-bold tracking-[0.08em] uppercase pr-1.5" style={{ color: look.text }}>
          {eyebrow ?? `${phaseView} pipeline`}
        </div>
      </div>
      <div
        className="grid gap-1"
        style={{ gridTemplateColumns: `minmax(140px,180px) repeat(${tiles.length}, 1fr)` }}
      >
        <PipelineTile
          active={selected === 'All'}
          onClick={() => onSelect('All')}
          accent={look.text}
          accentBg={look.tint}
          label="All"
          value={total}
          tagline={`${phaseView.toLowerCase()} projects`}
          dotColor={look.fill}
        />
        {tiles.map((s) => {
          const count = counts.get(s.key) ?? 0;
          const pct = total ? Math.round((count / total) * 100) : 0;
          const active = selected === s.key;
          return (
            <PipelineTile
              key={s.key}
              active={active}
              onClick={() => onSelect(s.key)}
              accent={s.color}
              accentBg={s.bg}
              label={s.key}
              value={count}
              tagline={`${pct}% of pipeline`}
              dotColor={s.color}
              showBar
              barPct={pct}
            />
          );
        })}
      </div>
      {footer !== null && (
        <div className="flex items-center gap-2 px-3.5 pt-2 pb-1.5 mt-1 border-t border-border text-fg-2 text-[11px]">
          <Sparkles size={12} className="text-orange" />
          <span>
            {footer ?? (
              <>
                Live from <strong className="text-fg">Monday.com</strong> · click a status to filter the list below
              </>
            )}
          </span>
        </div>
      )}
    </div>
  );
}

interface PipelineTileProps {
  active: boolean;
  onClick: () => void;
  accent: string;
  accentBg: string;
  label: string;
  value: number;
  tagline: string;
  dotColor: string;
  showBar?: boolean;
  barPct?: number;
}

function PipelineTile({
  active, onClick, accent, accentBg, label, value, tagline, dotColor, showBar, barPct = 0,
}: PipelineTileProps) {
  return (
    <button
      onClick={onClick}
      className="text-left rounded-[9px] px-3.5 pt-3.5 pb-3 transition-all"
      style={{
        background: active ? accentBg : 'transparent',
        border: active ? `1px solid ${accent}` : '1px solid transparent',
        boxShadow: active ? `inset 0 -2px 0 ${accent}` : undefined,
      }}
    >
      <div className="flex items-center gap-2 mb-1.5">
        <span className="w-2 h-2 rounded-full" style={{ background: dotColor }} />
        <div
          className="text-[11px] font-bold tracking-[0.08em] uppercase whitespace-nowrap"
          style={{ color: accent }}
        >
          {label}
        </div>
      </div>
      <div
        className="text-[26px] font-bold leading-none font-mono"
        style={{ color: label === 'All' ? accent : 'var(--color-fg)' }}
      >
        {value}
      </div>
      {showBar ? (
        <>
          <div className="mt-2.5 h-[3px] rounded-sm overflow-hidden bg-black/[0.06]">
            <div className="h-full transition-[width]" style={{ width: `${barPct}%`, background: accent }} />
          </div>
          <div className="text-[11px] text-fg-2 mt-1.5">{tagline}</div>
        </>
      ) : (
        <div className="text-[11px] text-fg-2 mt-1">{tagline}</div>
      )}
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
