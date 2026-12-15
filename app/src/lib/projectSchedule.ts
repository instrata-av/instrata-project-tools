// Schedule & Milestones: milestones, deliverables and tasks on a project. The page
// lists them, draws a Gantt and a calendar from them, and pastes rows in from
// Excel. Table: project_schedule_items (supabase/migrations/add_project_schedule_items.sql).
// Everyone signed in reads; project-team members (and admins) write.
import { supabase, isSupabaseConfigured } from './supabase';

// ── Vocabulary ────────────────────────────────────────────────────────────────

export type ScheduleKind = 'milestone' | 'deliverable' | 'task';
export type ScheduleCategory =
  | 'design' | 'submittals' | 'procurement' | 'install'
  | 'programming' | 'commissioning' | 'closeout' | 'other';
export type ScheduleStatus =
  | 'not_started' | 'in_progress' | 'internal_review' | 'issued'
  | 'approved' | 'revise_resubmit' | 'complete';
/** Status as shown: the stored status, or overdue / at risk laid over an open row. */
export type ScheduleHealth = 'done' | 'overdue' | 'at_risk' | 'on_track' | 'undated';

export const KINDS: { value: ScheduleKind; label: string }[] = [
  { value: 'milestone',   label: 'Milestone' },
  { value: 'deliverable', label: 'Deliverable' },
  { value: 'task',        label: 'Task' },
];

export const CATEGORIES: { value: ScheduleCategory; label: string }[] = [
  { value: 'design',        label: 'Design' },
  { value: 'submittals',    label: 'Submittals' },
  { value: 'procurement',   label: 'Procurement' },
  { value: 'install',       label: 'Install' },
  { value: 'programming',   label: 'Programming' },
  { value: 'commissioning', label: 'Commissioning' },
  { value: 'closeout',      label: 'Closeout' },
  { value: 'other',         label: 'Other' },
];

export const STATUSES: { value: ScheduleStatus; label: string; bg: string; fg: string; bar: string }[] = [
  { value: 'not_started',     label: 'Not started',       bg: 'var(--color-status-neutral-bg)', fg: 'var(--color-status-neutral-fg)', bar: 'var(--color-gray-400, #9CA3AF)' },
  { value: 'in_progress',     label: 'In progress',       bg: 'var(--color-status-info-bg)', fg: 'var(--color-status-info-fg)', bar: '#3B82F6' },
  { value: 'internal_review', label: 'Internal review',   bg: 'var(--color-violet-100, #EDE9FE)', fg: 'var(--color-violet-700, #6D28D9)', bar: '#8B5CF6' },
  { value: 'issued',          label: 'Issued',            bg: 'var(--color-sky-100, #E0F2FE)', fg: 'var(--color-sky-700, #0369A1)', bar: '#0EA5E9' },
  { value: 'revise_resubmit', label: 'Revise & resubmit', bg: 'var(--color-orange-100, #FFEDD5)', fg: 'var(--color-orange-700, #C2410C)', bar: 'var(--color-orange)' },
  { value: 'approved',        label: 'Approved',          bg: 'var(--color-status-success-bg)', fg: 'var(--color-status-success-fg)', bar: '#22C55E' },
  { value: 'complete',        label: 'Complete',          bg: 'var(--color-status-success-bg)', fg: 'var(--color-status-success-fg)', bar: '#22C55E' },
];

/** The statuses that make sense for each kind. A deliverable goes through review;
 *  milestones and tasks are just started or finished. */
export const STATUSES_FOR_KIND: Record<ScheduleKind, ScheduleStatus[]> = {
  deliverable: ['not_started', 'in_progress', 'internal_review', 'issued', 'revise_resubmit', 'approved'],
  task:        ['not_started', 'in_progress', 'complete'],
  milestone:   ['not_started', 'in_progress', 'complete'],
};

export const DONE_STATUSES: ScheduleStatus[] = ['approved', 'complete'];
export const AT_RISK_DAYS = 7;

export function statusDef(s: ScheduleStatus) {
  return STATUSES.find((x) => x.value === s) ?? STATUSES[0];
}
export function kindLabel(k: ScheduleKind) {
  return KINDS.find((x) => x.value === k)?.label ?? k;
}
export function categoryLabel(c: ScheduleCategory | null) {
  return c ? CATEGORIES.find((x) => x.value === c)?.label ?? c : 'Uncategorized';
}
export function isDone(s: ScheduleStatus) {
  return DONE_STATUSES.includes(s);
}

/** Moving a row to another kind keeps its status when that status still applies,
 *  and otherwise maps it to the nearest one (approved ↔ complete). */
export function statusForKind(kind: ScheduleKind, status: ScheduleStatus): ScheduleStatus {
  const allowed = STATUSES_FOR_KIND[kind];
  if (allowed.includes(status)) return status;
  if (isDone(status)) return kind === 'deliverable' ? 'approved' : 'complete';
  return status === 'not_started' ? 'not_started' : 'in_progress';
}

// ── Dates (all YYYY-MM-DD, local calendar days) ──────────────────────────────

export function todayISO(): string {
  const d = new Date();
  return toISO(d);
}
export function toISO(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
export function parseISO(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function addDays(s: string, n: number): string {
  const d = parseISO(s);
  d.setDate(d.getDate() + n);
  return toISO(d);
}
/** Whole days from a to b (b - a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((parseISO(b).getTime() - parseISO(a).getTime()) / 86_400_000);
}
export function shortDate(s: string | null): string {
  if (!s) return '—';
  return parseISO(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function healthOf(item: Pick<ScheduleItem, 'status' | 'dueDate'>, today = todayISO()): ScheduleHealth {
  if (isDone(item.status)) return 'done';
  if (!item.dueDate) return 'undated';
  // Issued means it went out on time and the reviewer has it; it isn't late on us.
  if (item.status === 'issued') return 'on_track';
  const left = daysBetween(today, item.dueDate);
  if (left < 0) return 'overdue';
  if (left <= AT_RISK_DAYS) return 'at_risk';
  return 'on_track';
}

// ── Rows ──────────────────────────────────────────────────────────────────────

export interface ScheduleItem {
  id: string;
  projectId: string;
  kind: ScheduleKind;
  category: ScheduleCategory | null;
  title: string;
  status: ScheduleStatus;
  startDate: string | null;
  dueDate: string | null;
  completedOn: string | null;
  ownerIds: string[];
  externalOwner: string;
  notes: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export type ScheduleItemInput = Pick<ScheduleItem,
  'kind' | 'category' | 'title' | 'status' | 'startDate' | 'dueDate' | 'ownerIds' | 'externalOwner' | 'notes'>;

export interface ProfileLite {
  id: string;
  name: string;
  email: string;
}

interface Row {
  id: string;
  project_id: string;
  kind: ScheduleKind;
  category: ScheduleCategory | null;
  title: string;
  status: ScheduleStatus;
  start_date: string | null;
  due_date: string | null;
  completed_on: string | null;
  owner_ids: string[] | null;
  external_owner: string | null;
  notes: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

const COLS = 'id, project_id, kind, category, title, status, start_date, due_date, completed_on, owner_ids, external_owner, notes, sort_order, created_at, updated_at';

function toItem(r: Row): ScheduleItem {
  return {
    id: r.id,
    projectId: r.project_id,
    kind: r.kind,
    category: r.category,
    title: r.title,
    status: r.status,
    startDate: r.start_date,
    dueDate: r.due_date,
    completedOn: r.completed_on,
    ownerIds: r.owner_ids ?? [],
    externalOwner: r.external_owner ?? '',
    notes: r.notes ?? '',
    sortOrder: r.sort_order,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function toRow(p: Partial<ScheduleItem>): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  if (p.kind !== undefined)          row.kind = p.kind;
  if (p.category !== undefined)      row.category = p.category || null;
  if (p.title !== undefined)         row.title = p.title.trim().slice(0, 300);
  if (p.status !== undefined)        row.status = p.status;
  if (p.startDate !== undefined)     row.start_date = p.startDate || null;
  if (p.dueDate !== undefined)       row.due_date = p.dueDate || null;
  if (p.ownerIds !== undefined)      row.owner_ids = p.ownerIds;
  if (p.externalOwner !== undefined) row.external_owner = p.externalOwner.trim().slice(0, 200) || null;
  if (p.notes !== undefined)         row.notes = p.notes.slice(0, 4000);
  if (p.sortOrder !== undefined)     row.sort_order = p.sortOrder;
  return row;
}

/** "relation does not exist": add_project_schedule_items.sql isn't applied yet. */
export class ScheduleNotMigratedError extends Error {
  constructor() {
    super('The schedule table is not in the database yet. Run supabase/migrations/add_project_schedule_items.sql.');
  }
}
function notMigrated(error: { code?: string } | null): boolean {
  return !!error && (error.code === '42P01' || error.code === 'PGRST205');
}

/** Start and due must not cross; the database refuses it, so fix it before sending. */
export function normalizeDates<T extends Partial<Pick<ScheduleItem, 'startDate' | 'dueDate' | 'kind'>>>(p: T, current?: ScheduleItem): T {
  const kind = p.kind ?? current?.kind;
  const start = p.startDate !== undefined ? p.startDate : current?.startDate ?? null;
  const due = p.dueDate !== undefined ? p.dueDate : current?.dueDate ?? null;
  const out = { ...p };
  if (kind === 'milestone' && start) {
    out.startDate = null;
  } else if (start && due && start > due) {
    // Whichever side the person just changed wins; move the other to match.
    if (p.startDate !== undefined) out.dueDate = start;
    else out.startDate = due;
  }
  return out;
}

// ── Demo mode (no Supabase): an in-memory list so the page can be tried offline ──

let demoItems: ScheduleItem[] | null = null;
function demo(): ScheduleItem[] {
  if (demoItems) return demoItems;
  const t = todayISO();
  const mk = (i: number, p: Partial<ScheduleItem> & Pick<ScheduleItem, 'title' | 'kind'>): ScheduleItem => ({
    id: `demo-s${i}`, projectId: 'p1', category: null, status: 'not_started', startDate: null, dueDate: null,
    completedOn: null, ownerIds: ['demo-user'], externalOwner: '', notes: '', sortOrder: i * 10,
    createdAt: t, updatedAt: t, ...p,
  });
  demoItems = [
    mk(1, { title: 'Kickoff with GC', kind: 'milestone', category: 'design', dueDate: addDays(t, -20), status: 'complete', completedOn: addDays(t, -20) }),
    mk(2, { title: 'Line diagrams', kind: 'deliverable', category: 'design', startDate: addDays(t, -18), dueDate: addDays(t, -4), status: 'issued' }),
    mk(3, { title: 'Rack elevations', kind: 'deliverable', category: 'design', startDate: addDays(t, -10), dueDate: addDays(t, 3), status: 'internal_review' }),
    mk(4, { title: 'Submittal package', kind: 'deliverable', category: 'submittals', startDate: addDays(t, -3), dueDate: addDays(t, 12), status: 'in_progress' }),
    mk(5, { title: 'Submittal approval', kind: 'milestone', category: 'submittals', dueDate: addDays(t, 33), externalOwner: 'Consultant', ownerIds: [] }),
    mk(6, { title: 'Order long-lead equipment', kind: 'task', category: 'procurement', startDate: addDays(t, 34), dueDate: addDays(t, 40) }),
    mk(7, { title: 'Rough-in complete', kind: 'milestone', category: 'install', dueDate: addDays(t, 55), externalOwner: 'GC' }),
    mk(8, { title: 'Bench staging', kind: 'task', category: 'install', startDate: addDays(t, 45), dueDate: addDays(t, 60) }),
    mk(9, { title: 'DSP / control programming', kind: 'task', category: 'programming', startDate: addDays(t, 50), dueDate: addDays(t, 70) }),
    mk(10, { title: 'Cable schedules', kind: 'deliverable', category: 'design', startDate: addDays(t, -6), dueDate: addDays(t, -1), status: 'revise_resubmit', notes: 'Consultant asked for labels on both ends.' }),
    mk(11, { title: 'As-builts', kind: 'deliverable', category: 'closeout', startDate: addDays(t, 80), dueDate: addDays(t, 95) }),
  ];
  return demoItems;
}

// ── Reads and writes ─────────────────────────────────────────────────────────

export async function fetchScheduleItems(projectId: string): Promise<ScheduleItem[]> {
  if (!isSupabaseConfigured()) {
    return demo().filter((x) => x.projectId === projectId).map((x) => ({ ...x }));
  }
  const { data, error } = await supabase
    .from('project_schedule_items')
    .select(COLS)
    .eq('project_id', projectId)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true });
  if (notMigrated(error)) throw new ScheduleNotMigratedError();
  if (error) throw new Error(`The schedule didn't load: ${error.message}`);
  return ((data ?? []) as Row[]).map(toItem);
}

/** Adds rows after the project's last one, in the order given. */
export async function addScheduleItems(projectId: string, inputs: ScheduleItemInput[], startOrder: number): Promise<ScheduleItem[]> {
  if (inputs.length === 0) return [];
  const prepared = inputs.map((p, i) => ({ ...normalizeDates(p), sortOrder: startOrder + (i + 1) * 10 }));
  if (!isSupabaseConfigured()) {
    const now = new Date().toISOString();
    const made = prepared.map((p, i): ScheduleItem => ({
      id: `demo-new-${Date.now()}-${i}`, projectId, completedOn: isDone(p.status) ? todayISO() : null,
      createdAt: now, updatedAt: now,
      kind: p.kind, category: p.category, title: p.title.trim(), status: p.status,
      startDate: p.startDate || null, dueDate: p.dueDate || null,
      ownerIds: p.ownerIds, externalOwner: p.externalOwner, notes: p.notes, sortOrder: p.sortOrder,
    }));
    demo().push(...made);
    return made.map((x) => ({ ...x }));
  }
  const rows = prepared.map((p) => ({ project_id: projectId, ...toRow(p) }));
  const { data, error } = await supabase.from('project_schedule_items').insert(rows).select(COLS);
  if (notMigrated(error)) throw new ScheduleNotMigratedError();
  if (error) throw new Error(`The rows didn't save: ${error.message}`);
  return ((data ?? []) as Row[]).map(toItem);
}

export async function updateScheduleItem(id: string, patch: Partial<ScheduleItem>): Promise<ScheduleItem> {
  if (!isSupabaseConfigured()) {
    const list = demo();
    const i = list.findIndex((x) => x.id === id);
    if (i < 0) throw new Error('That row is gone.');
    const next = { ...list[i], ...patch, updatedAt: new Date().toISOString() };
    if (patch.status !== undefined) {
      next.completedOn = isDone(next.status) ? (isDone(list[i].status) ? list[i].completedOn : todayISO()) : null;
    }
    list[i] = next;
    return { ...next };
  }
  const { data, error } = await supabase
    .from('project_schedule_items')
    .update(toRow(patch))
    .eq('id', id)
    .select(COLS)
    .single();
  if (error) throw new Error(`The change didn't save: ${error.message}`);
  return toItem(data as Row);
}

export async function deleteScheduleItems(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  if (!isSupabaseConfigured()) {
    demoItems = demo().filter((x) => !ids.includes(x.id));
    return;
  }
  const { error } = await supabase.from('project_schedule_items').delete().in('id', ids);
  if (error) throw new Error(`The rows weren't deleted: ${error.message}`);
}

export async function fetchProfiles(): Promise<ProfileLite[]> {
  if (!isSupabaseConfigured()) {
    return [
      { id: 'demo-user', name: 'Demo Admin', email: 'admin@instrata.com' },
      { id: 'demo-pm', name: 'Pat Manager', email: 'pm@instrata.com' },
      { id: 'demo-eng', name: 'Erin Engineer', email: 'eng@instrata.com' },
    ];
  }
  const { data, error } = await supabase.from('profiles').select('id, email, full_name');
  if (error) throw new Error(`The user list didn't load: ${error.message}`);
  return ((data ?? []) as { id: string; email: string | null; full_name: string | null }[])
    .map((p) => ({ id: p.id, email: p.email ?? '', name: p.full_name || p.email || 'Unknown' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function initials(name: string): string {
  const parts = name.trim().split(/[\s@.]+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
