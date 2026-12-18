import { useState } from 'react';
import type { ProjectPhase } from '../types';

// ── Phase look ────────────────────────────────────────────────────────────
// One place for the Pre-Sales (blue) / Post-Sales (orange) colors so the
// phase toggle, the pipeline card band, and row accents all agree. The
// tokens live in index.css with light and dark values.
export const PHASES: readonly ProjectPhase[] = ['Pre-Sales', 'Post-Sales'];

export interface PhaseStyle {
  /** Solid background (toggle fill, card band, row accent bar). */
  fill: string;
  /** Text/icons on top of `fill`. */
  on: string;
  /** Phase-colored text on normal surfaces. */
  text: string;
  /** Faint wash for selected tiles and hints. */
  tint: string;
}

export const PHASE_STYLE: Record<ProjectPhase, PhaseStyle> = {
  'Pre-Sales': {
    fill: 'var(--color-phase-pre)',
    on: 'var(--color-phase-pre-on)',
    text: 'var(--color-phase-pre-text)',
    tint: 'color-mix(in srgb, var(--color-phase-pre) 8%, transparent)',
  },
  'Post-Sales': {
    fill: 'var(--color-phase-post)',
    on: 'var(--color-phase-post-on)',
    text: 'var(--color-phase-post-text)',
    tint: 'color-mix(in srgb, var(--color-phase-post) 10%, transparent)',
  },
};

export function countByPhase(projects: Array<{ phase: ProjectPhase }>): Record<ProjectPhase, number> {
  const out: Record<ProjectPhase, number> = { 'Pre-Sales': 0, 'Post-Sales': 0 };
  for (const p of projects) if (p.phase in out) out[p.phase] += 1;
  return out;
}

export function otherPhase(phase: ProjectPhase): ProjectPhase {
  return phase === 'Pre-Sales' ? 'Post-Sales' : 'Pre-Sales';
}

/**
 * Phase view state that is remembered per browser under `storageKey`, so a
 * post-sales person who switches once doesn't land on Pre-Sales every visit.
 */
export function useStoredPhase(storageKey: string, fallback: ProjectPhase = 'Pre-Sales') {
  const [phase, setPhaseState] = useState<ProjectPhase>(() => {
    try {
      const v = localStorage.getItem(storageKey);
      return (PHASES as readonly string[]).includes(v ?? '') ? (v as ProjectPhase) : fallback;
    } catch {
      return fallback;
    }
  });
  const setPhase = (p: ProjectPhase) => {
    setPhaseState(p);
    try { localStorage.setItem(storageKey, p); } catch { /* storage blocked */ }
  };
  return [phase, setPhase] as const;
}
