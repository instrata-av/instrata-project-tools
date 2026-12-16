// Drawings + BoM Scrub — client for the drawing-scrub edge function and the
// scrub tables (dw_scrub_runs, dw_scrub_decisions). Those tables are read-only
// to the app: every write goes through the function, which checks who may
// send (post-sales engineer / admin) and review (pre-sales engineer / admin).
//
// The function reads the live D-Tools project and never writes to D-Tools.
import { supabase, isSupabaseConfigured } from './supabase';
import type { ScrubCode } from './drawings';

// ── Result types: mirror of supabase/functions/drawing-scrub/compare.ts ──────
export type ScrubCategory = 'changed' | 'pending' | 'validated' | 'not_drawn_keep';
export type PendingReason = 'not_validated' | 'sheets_not_done' | 'discontinued' | 'not_placed';
export type ExcludedReason = 'shipping' | 'services' | 'keep' | 'location' | 'misc' | 'discount';
export type Decision = 'approved' | 'rejected' | 'needs_info';

export interface ScrubLine {
  lineKey: string;
  category: ScrubCategory;
  code: ScrubCode | null;
  side?: 'add' | 'remove';
  manufacturer: string;
  model: string;
  description: string;
  catalogProductId: string | null;
  discontinued: boolean;
  /** Owner furnished (D-Tools IsOfe, or drawn as OFE). Absent on runs before 2026-12-15 round 2. */
  isOfe?: boolean;
  refTags: string[];
  sheets: string[];
  placedIn: string[];
  drawingQty: number;
  dtoolsQty: number;
  dtoolsSiItemIds: string[];
  dtoolsLocations: string[];
  dtoolsByLocation?: { location: string; qty: number }[];
  replaces?: { manufacturer: string; model: string; reason: string | null };
  replacedBy?: { manufacturer: string; model: string }[];
  engineerNote: string;
  pendingReason?: PendingReason;
  ofeMismatch?: string;
  excluded?: ExcludedReason;
  misc?: { location: string; allocated: number; itemized: number; items: { manufacturer: string; model: string; qty: number; unitCost: number | null }[] };
  itemIds: string[];
  decision?: { decision: Decision; note: string | null; decidedBy: string | null; decidedAt: string; lapsed: boolean };
  perLocation?: { location: string; drawingQty: number; dtoolsQty: number }[];
}

export interface DiscontinuedEntry {
  manufacturer: string;
  model: string;
  catalogProductId: string;
  onDrawings: boolean;
  inDtools: boolean;
  resolved: boolean;
  resolution: 'replaced' | 'keep' | null;
  keepNote: string | null;
}

export interface ScrubCounts {
  changed: number;
  pending: number;
  validated: number;
  not_drawn_keep: number;
  byCode: Partial<Record<ScrubCode, number>>;
  discontinuedOpen: number;
}

export interface ScrubResult {
  meta: {
    projectId: string; projectNumber: string; projectName: string; setId: string; setName: string;
    dtoolsProjectName: string; ranAt: string; ranBy: string; sheetsDone: number; sheetsTotal: number; perLocation: boolean;
    /** D-Tools Project.Approved as read by the run (absent on runs before 2026-12-15). */
    dtoolsApproved?: boolean | null;
    /** v0.2: the CAD snapshot compared (absent when the typed v0.1 log was used). */
    snapshot?: { id: string; takenAt: string; file: string | null; errors: number; warnings: number } | null;
    /** v0.2: the set was marked complete when this ran. */
    setComplete?: boolean;
  };
  counts: ScrubCounts;
  discontinued: DiscontinuedEntry[];
  lines: ScrubLine[];
  warnings: string[];
  laborSummary?: { lines: number; hours: number };
  miscAllocations?: MiscAllocation[];
  dtoolsLocations?: string[];
  /** Raw D-Tools locations that hold lines (setup wizard). Absent before round 3. */
  locationSummary?: { location: string; products: number; labor: number; misc: number; excluded: boolean }[];
  unplaced?: { refId: string; tag: string | null; target: number; placed: number }[];
}

export interface MiscAllocation {
  location: string;
  key: string;
  manufacturer: string;
  model: string;
  description: string;
  qty: number;
  amount: number;
  claimedByRefId: string | null;
}

export type RunStatus = 'draft' | 'sent' | 'in_review' | 'complete';
export interface ScrubRun {
  id: string;
  setId: string;
  runNumber: number;
  runAt: string;
  runByName: string | null;
  status: RunStatus;
  counts: ScrubCounts;
  sentAt: string | null;
}

export const RUN_STATUS: Record<RunStatus, { label: string; cls: string }> = {
  draft:     { label: 'Draft',            cls: 'bg-slate-100 text-slate-700' },
  sent:      { label: 'Sent to pre-sales', cls: 'bg-blue-100 text-blue-700' },
  in_review: { label: 'In review',        cls: 'bg-amber-100 text-amber-800' },
  complete:  { label: 'Review complete',  cls: 'bg-green-100 text-green-700' },
};

// ── Function calls ────────────────────────────────────────────────────────────
async function invoke<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('drawing-scrub', { body });
  if (error) {
    const ctx = (error as { context?: Response }).context;
    const detail = ctx ? await ctx.json().catch(() => null) : null;
    throw new Error(detail?.error ?? error.message);
  }
  return data as T;
}

type RunRow = { id: string; set_id: string; run_number: number; run_at: string; run_by_name: string | null; status: RunStatus; counts: ScrubCounts; sent_at: string | null };
const mapRun = (r: RunRow): ScrubRun => ({
  id: r.id, setId: r.set_id, runNumber: r.run_number, runAt: r.run_at, runByName: r.run_by_name,
  status: r.status, counts: r.counts, sentAt: r.sent_at,
});
const RUN_COLS = 'id, set_id, run_number, run_at, run_by_name, status, counts, sent_at';

/** Compare now without saving (Log side panel, live view). */
export const previewScrub = (projectId: string, setId: string) =>
  invoke<ScrubResult>({ projectId, setId, action: 'preview' });

/** Compare and save a draft run. */
export async function generateScrubRun(projectId: string, setId: string): Promise<{ run: ScrubRun; result: ScrubResult }> {
  const out = await invoke<{ run: RunRow; result: ScrubResult }>({ projectId, setId, action: 'run' });
  return { run: mapRun(out.run), result: out.result };
}

export type SendOutcome =
  | { kind: 'warning'; warning: string }       // unfinished sheets: confirm, then send with force
  | { kind: 'no_presales' }                    // no pre-sales engineer: Continue / Assign / Cancel
  | { kind: 'sent'; run: ScrubRun; notified: number; noPresales: boolean };

/**
 * Send a run to pre-sales. Without `force`, unfinished sheets come back as a
 * warning to confirm. With no pre-sales engineer on the project it comes back
 * as no_presales, unless `continueWithoutPresales` (sent, nobody notified).
 */
export async function sendScrubRun(projectId: string, setId: string, runId: string,
  opts: { force?: boolean; continueWithoutPresales?: boolean } = {}): Promise<SendOutcome> {
  const out = await invoke<{ warning?: string; noPresales?: boolean; run?: RunRow; notified?: number }>(
    { projectId, setId, action: 'send', runId, force: !!opts.force, continueWithoutPresales: !!opts.continueWithoutPresales });
  if (out.warning) return { kind: 'warning', warning: out.warning };
  if (!out.run) return { kind: 'no_presales' };
  return { kind: 'sent', run: mapRun(out.run), notified: out.notified ?? 0, noPresales: !!out.noPresales };
}

export async function decideScrubLine(projectId: string, setId: string, runId: string, lineKey: string, decision: Decision, note: string | null) {
  const out = await invoke<{ run: RunRow; decided: number; changed: number }>({ projectId, setId, action: 'decide', runId, lineKey, decision, note });
  return { run: mapRun(out.run), decided: out.decided, changed: out.changed };
}

// ── Reads ─────────────────────────────────────────────────────────────────────
export async function fetchRuns(setId: string): Promise<ScrubRun[]> {
  if (!isSupabaseConfigured()) return [];
  const { data, error } = await supabase.from('dw_scrub_runs').select(RUN_COLS).eq('set_id', setId).order('run_number', { ascending: false });
  if (error) throw new Error(`Failed to load scrub runs: ${error.message}`);
  return (data ?? []).map((r) => mapRun(r as RunRow));
}

export async function fetchRunResult(runId: string): Promise<ScrubResult> {
  const { data, error } = await supabase.from('dw_scrub_runs').select('result').eq('id', runId).single();
  if (error) throw new Error(`Failed to load the scrub run: ${error.message}`);
  return (data as { result: ScrubResult }).result;
}

/** Latest run on any of the project's sets, for the overview tile and the wiki card. */
export async function fetchLatestProjectRun(projectId: string): Promise<(ScrubRun & { setName: string }) | null> {
  if (!isSupabaseConfigured()) return null;
  const { data, error } = await supabase
    .from('dw_scrub_runs').select(`${RUN_COLS}, dw_sets(name)`)
    .eq('project_id', projectId).order('run_at', { ascending: false }).limit(1).maybeSingle();
  if (error) { console.warn('[drawingScrub] latest run:', error.message); return null; }
  if (!data) return null;
  // PostgREST embeds a to-one relation as an object; the generated type says array.
  const row = data as unknown as RunRow & { dw_sets: { name: string } | { name: string }[] | null };
  const setRow = Array.isArray(row.dw_sets) ? row.dw_sets[0] : row.dw_sets;
  return { ...mapRun(row), setName: setRow?.name ?? '' };
}

export interface DecisionRow {
  lineKey: string;
  decision: Decision;
  note: string | null;
  drawingQty: number | null;
  dtoolsQty: number | null;
  decidedByName: string | null;
  decidedAt: string;
}

export async function fetchDecisions(setId: string): Promise<DecisionRow[]> {
  if (!isSupabaseConfigured()) return [];
  const { data, error } = await supabase.from('dw_scrub_decisions')
    .select('line_key, decision, note, drawing_qty, dtools_qty, decided_by_name, decided_at').eq('set_id', setId);
  if (error) throw new Error(`Failed to load decisions: ${error.message}`);
  return (data ?? []).map((d) => ({
    lineKey: d.line_key, decision: d.decision, note: d.note,
    drawingQty: d.drawing_qty === null ? null : Number(d.drawing_qty), dtoolsQty: d.dtools_qty === null ? null : Number(d.dtools_qty),
    decidedByName: d.decided_by_name, decidedAt: d.decided_at,
  }));
}

/** The run's Changed lines with the current decisions (a run's snapshot only has those made before it ran). */
export function withDecisions(result: ScrubResult, decisions: DecisionRow[]): ScrubResult {
  const byKey = new Map(decisions.map((d) => [d.lineKey, d]));
  return {
    ...result,
    lines: result.lines.map((l) => {
      if (l.category !== 'changed') return l;
      const d = byKey.get(l.lineKey);
      if (!d) return { ...l, decision: undefined };
      const lapsed = Number(d.drawingQty) !== l.drawingQty || Number(d.dtoolsQty) !== l.dtoolsQty;
      return { ...l, decision: { decision: d.decision, note: d.note, decidedBy: d.decidedByName, decidedAt: d.decidedAt, lapsed } };
    }),
  };
}

// ── Run-to-run changes (like CatalogCheckHistory's New / Still open / Cleared) ──
export type LineChange = 'new' | 'still_open' | 'resolved';

/**
 * For each Changed or Pending line of `current`: New if the previous run didn't
 * have it open, Still open if it did. Lines open in `previous` but gone or
 * Validated now are returned as Resolved.
 */
export function diffRuns(current: ScrubResult, previous: ScrubResult | null) {
  const open = (l: ScrubLine) => l.category === 'changed' || l.category === 'pending';
  const id = (l: ScrubLine) => `${l.manufacturer.toUpperCase()}|${l.model.toUpperCase()}|${l.side ?? ''}`;
  const prevOpen = new Map((previous?.lines ?? []).filter(open).map((l) => [id(l), l]));
  const change = new Map<string, LineChange>();
  for (const l of current.lines.filter(open)) change.set(l.lineKey, previous && prevOpen.has(id(l)) ? 'still_open' : 'new');
  const nowOpen = new Set(current.lines.filter(open).map(id));
  const resolved = previous ? [...prevOpen.values()].filter((l) => !nowOpen.has(id(l))) : [];
  return { change, resolved };
}

export const fmtQty = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, ''));
export const fmtWhen = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
