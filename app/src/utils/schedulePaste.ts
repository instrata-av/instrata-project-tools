// Turns rows copied out of Excel (tab-separated) into schedule rows. The first
// line is read as a header when it names columns we know; otherwise columns are
// taken in the page's order: Type, Category, Title, Owners, Start, Due, Status, Notes.
// A single column of text is read as titles.
import {
  KINDS, CATEGORIES, STATUSES, statusForKind, toISO,
  type ScheduleItemInput, type ScheduleKind, type ScheduleCategory, type ScheduleStatus, type ProfileLite,
} from '../lib/projectSchedule';

export type PasteField = 'kind' | 'category' | 'title' | 'owners' | 'start' | 'due' | 'status' | 'notes' | 'skip';

export const PASTE_FIELDS: { value: PasteField; label: string }[] = [
  { value: 'title', label: 'Title' },
  { value: 'kind', label: 'Type' },
  { value: 'category', label: 'Category' },
  { value: 'owners', label: 'Owner(s)' },
  { value: 'start', label: 'Start' },
  { value: 'due', label: 'Due' },
  { value: 'status', label: 'Status' },
  { value: 'notes', label: 'Notes' },
  { value: 'skip', label: '(ignore)' },
];

const DEFAULT_ORDER: PasteField[] = ['kind', 'category', 'title', 'owners', 'start', 'due', 'status', 'notes'];

const HEADER_WORDS: Record<Exclude<PasteField, 'skip'>, RegExp> = {
  title:    /^(title|name|task|deliverable|milestone|item|description|activity)s?$/,
  kind:     /^(type|kind|task type|item type)$/,
  category: /^(category|phase|group|discipline|area)$/,
  owners:   /^(owners?|assigned( to)?|assignees?|responsible|who|ball in court|bic)$/,
  start:    /^(start|start date|begin|begins|from)$/,
  due:      /^(due|due date|date|end|end date|finish|deadline|target|target date)$/,
  status:   /^(status|state|progress)$/,
  notes:    /^(notes?|comments?|remarks)$/,
};

export interface PasteRow {
  input: ScheduleItemInput;
  /** Owner names that matched no Project Tools user; they go in external owner. */
  unmatchedOwners: string[];
  problems: string[];
}

export interface PasteResult {
  columns: PasteField[];
  hasHeader: boolean;
  /** The raw cells, header removed. */
  cells: string[][];
}

export function splitPaste(text: string): string[][] {
  // Excel wraps a cell holding a newline or tab in quotes; handle that one case.
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === '\t') {
      row.push(cell); cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      rows.push(row); row = [];
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row); }
  return rows
    .map((r) => r.map((c) => c.trim()))
    .filter((r) => r.some((c) => c !== ''));
}

export function readPaste(text: string): PasteResult {
  const cells = splitPaste(text);
  if (cells.length === 0) return { columns: [], hasHeader: false, cells: [] };
  const width = Math.max(...cells.map((r) => r.length));
  const first = cells[0].map((c) => c.toLowerCase().replace(/[^a-z ()]/g, '').trim());
  const fromHeader = first.map((h): PasteField | null => {
    for (const [field, re] of Object.entries(HEADER_WORDS)) {
      if (re.test(h)) return field as PasteField;
    }
    return null;
  });
  const known = fromHeader.filter(Boolean).length;
  if (known >= 1 && known >= Math.ceil(first.filter(Boolean).length / 2)) {
    const used = new Set<PasteField>();
    const columns = Array.from({ length: width }, (_, i) => {
      const f = fromHeader[i];
      if (f && !used.has(f)) { used.add(f); return f; }
      return 'skip' as PasteField;
    });
    return { columns, hasHeader: true, cells: cells.slice(1) };
  }
  const columns: PasteField[] = width === 1
    ? ['title']
    : Array.from({ length: width }, (_, i) => DEFAULT_ORDER[i] ?? 'skip');
  return { columns, hasHeader: false, cells };
}

function pick<T extends string>(raw: string, options: { value: T; label: string }[], aliases: Record<string, T> = {}): T | null {
  const k = raw.toLowerCase().replace(/[^a-z&]/g, '');
  if (!k) return null;
  for (const o of options) {
    if (o.value.replace(/_/g, '') === k || o.label.toLowerCase().replace(/[^a-z&]/g, '') === k) return o.value;
  }
  return aliases[k] ?? null;
}

const KIND_ALIASES: Record<string, ScheduleKind> = {
  ms: 'milestone', milestones: 'milestone', date: 'milestone', checkpoint: 'milestone',
  deliverables: 'deliverable', doc: 'deliverable', document: 'deliverable', drawing: 'deliverable', submittal: 'deliverable',
  tasks: 'task', todo: 'task', work: 'task', activity: 'task',
};
const CATEGORY_ALIASES: Record<string, ScheduleCategory> = {
  engineering: 'design', drawings: 'design', submittal: 'submittals', purchasing: 'procurement',
  ordering: 'procurement', installation: 'install', field: 'install', programming: 'programming',
  commissioning: 'commissioning', testing: 'commissioning', closeoutdocs: 'closeout', misc: 'other',
};
const STATUS_ALIASES: Record<string, ScheduleStatus> = {
  open: 'not_started', todo: 'not_started', pending: 'not_started', notstarted: 'not_started', new: 'not_started',
  wip: 'in_progress', started: 'in_progress', working: 'in_progress', workingonit: 'in_progress', inprogress: 'in_progress',
  review: 'internal_review', inreview: 'internal_review', qa: 'internal_review', qc: 'internal_review',
  submitted: 'issued', sent: 'issued', issuedforreview: 'issued',
  revise: 'revise_resubmit', rejected: 'revise_resubmit', 'revise&resubmit': 'revise_resubmit', resubmit: 'revise_resubmit', rr: 'revise_resubmit',
  done: 'complete', completed: 'complete', closed: 'complete', finished: 'complete',
  approvedasnoted: 'approved', aan: 'approved',
};

/** Accepts 2026-12-08, 12/8/2026, 12/8/26, 12/8 (this year), Dec 8 2026, and Excel serials. */
export function parseDateCell(raw: string): string | null | 'bad' {
  const s = raw.trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?$/);
  if (m) {
    let y = m[3] ? +m[3] : new Date().getFullYear();
    if (y < 100) y += 2000;
    return valid(y, +m[1], +m[2]);
  }
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    // Excel serial date (days since 1899-12-30).
    const d = new Date(1899, 11, 30);
    d.setDate(d.getDate() + Math.floor(+s));
    return toISO(d);
  }
  const t = Date.parse(s);
  if (!Number.isNaN(t)) return toISO(new Date(t));
  return 'bad';
}
function valid(y: number, mo: number, d: number): string | 'bad' {
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return 'bad';
  return toISO(dt);
}

function matchOwners(raw: string, profiles: ProfileLite[]): { ids: string[]; unmatched: string[] } {
  const ids: string[] = [];
  const unmatched: string[] = [];
  for (const part of raw.split(/[,;/&\n]| and /i).map((x) => x.trim()).filter(Boolean)) {
    const p = part.toLowerCase();
    const hit = profiles.find((u) =>
      u.email.toLowerCase() === p
      || u.name.toLowerCase() === p
      || u.email.toLowerCase().split('@')[0] === p
      // First name alone, only when it picks out one person.
      || (profiles.filter((v) => v.name.toLowerCase().split(' ')[0] === p).length === 1
          && u.name.toLowerCase().split(' ')[0] === p),
    );
    if (hit) { if (!ids.includes(hit.id)) ids.push(hit.id); }
    else unmatched.push(part);
  }
  return { ids, unmatched };
}

export function buildRows(
  cells: string[][],
  columns: PasteField[],
  profiles: ProfileLite[],
  defaults: { kind: ScheduleKind; category: ScheduleCategory | null },
): PasteRow[] {
  return cells.map((r) => {
    const get = (f: PasteField) => {
      const i = columns.indexOf(f);
      return i >= 0 ? (r[i] ?? '').trim() : '';
    };
    const problems: string[] = [];

    const kindRaw = get('kind');
    let kind = kindRaw ? pick(kindRaw, KINDS, KIND_ALIASES) : null;
    if (kindRaw && !kind) problems.push(`Type "${kindRaw}" isn't milestone, deliverable or task; used ${defaults.kind}.`);
    kind = kind ?? defaults.kind;

    const catRaw = get('category');
    const category = catRaw ? pick(catRaw, CATEGORIES, CATEGORY_ALIASES) ?? 'other' : defaults.category;
    if (catRaw && !pick(catRaw, CATEGORIES, CATEGORY_ALIASES)) problems.push(`Category "${catRaw}" filed under Other.`);

    const statusRaw = get('status');
    let status = statusRaw ? pick(statusRaw, STATUSES, STATUS_ALIASES) : null;
    if (statusRaw && !status) problems.push(`Status "${statusRaw}" not recognized; set to Not started.`);
    status = statusForKind(kind, status ?? 'not_started');

    let startDate: string | null = null;
    let dueDate: string | null = null;
    const s = parseDateCell(get('start'));
    const d = parseDateCell(get('due'));
    if (s === 'bad') problems.push(`Start "${get('start')}" isn't a date.`); else startDate = s;
    if (d === 'bad') problems.push(`Due "${get('due')}" isn't a date.`); else dueDate = d;
    if (kind === 'milestone' && startDate && !dueDate) { dueDate = startDate; }
    if (kind === 'milestone') startDate = null;
    if (startDate && dueDate && startDate > dueDate) {
      problems.push('Start is after due; start moved to the due date.');
      startDate = dueDate;
    }

    const { ids, unmatched } = matchOwners(get('owners'), profiles);
    const title = get('title');
    if (!title) problems.push('No title; this row is skipped.');

    return {
      input: {
        kind, category, title, status, startDate, dueDate,
        ownerIds: ids, externalOwner: unmatched.join(', ').slice(0, 200), notes: get('notes'),
      },
      unmatchedOwners: unmatched,
      problems,
    };
  });
}
