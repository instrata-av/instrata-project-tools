// Project notes: the project wiki's Notes section (My Day 2.6, Wiki Notes).
// Dated notes anyone signed in can read and add in their own name; the author or
// an admin edits or deletes. Two shapes share the table:
//   - one-line notes: things logged in My Day land here through the nightly
//     filing (file_project_notes), plus quick manual lines;
//   - full notes (Wiki Notes): meeting / site-visit / working notes written in
//     the editor, which Claude files into the wiki (decisions, questions, action
//     items, room write-ups) through the wiki-note-file edge function, with a
//     receipt per change and undo.
// Tables: project_notes (add_brain_pages.sql + add_wiki_notes.sql),
// project_note_filings and wiki_action_items (add_wiki_notes.sql).
// Spec: Product Spec/wiki-notes-spec.md.
import { supabase, isSupabaseConfigured } from './supabase';

export type NoteKind = 'meeting' | 'site_visit' | 'thought';
export type FilingStatus = 'none' | 'pending' | 'filed' | 'failed';

export const NOTE_KINDS: { key: NoteKind; label: string }[] = [
  { key: 'meeting', label: 'Meeting' },
  { key: 'site_visit', label: 'Site visit' },
  { key: 'thought', label: 'Thought' },
];

export interface ProjectNote {
  id: string;
  projectId: string;
  /** One-line summary (Claude's, once filed). */
  text: string;
  link: string | null;
  source: 'my_day' | 'manual';
  notedBy: string | null;
  notedByName: string;
  /** When it happened: the meeting / visit date for full notes. */
  notedAt: string;
  title: string | null;
  /** The full note as markdown; null for one-line notes. */
  bodyMd: string | null;
  kind: NoteKind;
  attendees: string | null;
  filingStatus: FilingStatus;
  filingError: string | null;
  filedAt: string | null;
}

export type FilingAction =
  | 'decision_added' | 'question_raised' | 'question_answered' | 'action_item_added' | 'room_appended'
  | 'room_created' | 'context_filled';

export interface NoteFiling {
  id: string;
  noteId: string;
  action: FilingAction;
  targetId: string;
  roomId: string | null;
  summary: string;
  status: 'applied' | 'undone';
  createdAt: string;
}

export interface ActionItem {
  id: string;
  projectId: string;
  roomId: string | null;
  noteId: string | null;
  text: string;
  ownerName: string | null;
  dueDate: string | null;
  done: boolean;
  origin: 'agent' | 'human' | 'agent_human_edited';
  createdAt: string;
}

const BASE_COLS = 'id, project_id, text, link, source, noted_by, noted_at, profiles:noted_by(email, full_name)';
const FULL_COLS = `${BASE_COLS}, title, body_md, note_kind, attendees, filing_status, filing_error, filed_at`;

interface Row {
  id: string;
  project_id: string;
  text: string;
  link: string | null;
  source: 'my_day' | 'manual';
  noted_by: string | null;
  noted_at: string;
  title?: string | null;
  body_md?: string | null;
  note_kind?: NoteKind | null;
  attendees?: string | null;
  filing_status?: FilingStatus | null;
  filing_error?: string | null;
  filed_at?: string | null;
  profiles?: { email?: string; full_name?: string } | null;
}

function toNote(r: Row): ProjectNote {
  return {
    id: r.id,
    projectId: r.project_id,
    text: r.text,
    link: r.link,
    source: r.source,
    notedBy: r.noted_by,
    notedByName: r.profiles?.full_name || r.profiles?.email || 'Someone',
    notedAt: r.noted_at,
    title: r.title ?? null,
    bodyMd: r.body_md ?? null,
    kind: r.note_kind ?? 'thought',
    attendees: r.attendees ?? null,
    filingStatus: r.filing_status ?? 'none',
    filingError: r.filing_error ?? null,
    filedAt: r.filed_at ?? null,
  };
}

/** "relation does not exist": the 2.6 migration isn't applied yet, so there are no notes. */
function notMigrated(error: { code?: string } | null): boolean {
  return !!error && (error.code === '42P01' || error.code === 'PGRST205');
}

/** "column does not exist": add_wiki_notes.sql isn't applied yet. */
function noFullNotes(error: { code?: string } | null): boolean {
  return !!error && (error.code === '42703' || error.code === 'PGRST204');
}

const NOT_SET_UP = 'Full notes need the add_wiki_notes.sql migration, which is not applied yet.';

// Offline demo mode: a few fictional notes on the first sample project.
const demo = (n: Omit<ProjectNote, 'title' | 'bodyMd' | 'kind' | 'attendees' | 'filingStatus' | 'filingError' | 'filedAt'>): ProjectNote => ({
  ...n, title: null, bodyMd: null, kind: 'thought', attendees: null, filingStatus: 'none', filingError: null, filedAt: null,
});
const DEMO_NOTES: ProjectNote[] = [
  demo({
    id: 'demo-n1', projectId: 'p1', source: 'my_day', notedBy: null, notedByName: 'Seth Powell',
    text: 'GC moved the Room 311 walkthrough to Friday at 9; ceiling grid goes in the week after.',
    link: null, notedAt: '2026-11-18T13:05:00Z',
  }),
  demo({
    id: 'demo-n2', projectId: 'p1', source: 'manual', notedBy: null, notedByName: 'Seth Powell',
    text: 'Owner approved the display upgrade in the boardroom (98" instead of 86"). Change order to follow.',
    link: null, notedAt: '2026-11-12T19:40:00Z',
  }),
  demo({
    id: 'demo-n3', projectId: 'p1', source: 'my_day', notedBy: null, notedByName: 'Seth Powell',
    text: 'Consultant confirmed Dante for the training room; no analog tie-lines needed.',
    link: null, notedAt: '2026-10-29T15:20:00Z',
  }),
];

export async function fetchProjectNotes(projectId: string, limit = 200): Promise<ProjectNote[]> {
  if (!isSupabaseConfigured()) return DEMO_NOTES.filter((n) => n.projectId === projectId).slice(0, limit);
  const query = (cols: string) => supabase
    .from('project_notes')
    .select(cols)
    .eq('project_id', projectId)
    .order('noted_at', { ascending: false })
    .limit(limit);
  let { data, error } = await query(FULL_COLS);
  if (noFullNotes(error)) ({ data, error } = await query(BASE_COLS));
  if (notMigrated(error)) return [];
  if (error) throw new Error(`Failed to load notes: ${error.message}`);
  return ((data ?? []) as unknown as Row[]).map(toNote);
}

export async function addProjectNote(projectId: string, text: string, link?: string | null): Promise<ProjectNote> {
  const { data, error } = await supabase
    .from('project_notes')
    .insert({ project_id: projectId, text: text.trim().slice(0, 2000), link: link?.trim() || null, source: 'manual' })
    .select(BASE_COLS)
    .single();
  if (error) throw new Error(`The note didn't save: ${error.message}`);
  return toNote(data as unknown as Row);
}

export async function updateProjectNote(id: string, text: string): Promise<void> {
  const { error } = await supabase.from('project_notes').update({ text: text.trim().slice(0, 2000) }).eq('id', id);
  if (error) throw new Error(`The note didn't save: ${error.message}`);
}

export async function deleteProjectNote(id: string): Promise<void> {
  const { error } = await supabase.from('project_notes').delete().eq('id', id);
  if (error) throw new Error(`The note wasn't deleted: ${error.message}`);
}

// ── Full notes (Wiki Notes) ──────────────────────────────────────────────────
export interface FullNoteInput {
  title: string;
  bodyMd: string;
  kind: NoteKind;
  attendees: string;
  /** YYYY-MM-DD, Eastern. */
  date: string;
}

/** The timeline line before Claude writes a summary: the title, else the first line of text. */
export function provisionalLine(input: Pick<FullNoteInput, 'title' | 'bodyMd'>): string {
  const t = input.title.trim();
  if (t) return t.slice(0, 2000);
  const first = input.bodyMd
    .split('\n')
    .map((l) => l.replace(/^[#>*\-\s]+|\[[ x]\]\s*/gi, '').replace(/[*_`]/g, '').trim())
    .find(Boolean);
  return (first || 'Untitled note').slice(0, 2000);
}

/** Noon Eastern on the chosen day, so the date never slips across midnight. */
function notedAtFor(date: string): string {
  return new Date(`${date}T17:00:00Z`).toISOString();
}

/** Today as YYYY-MM-DD, Eastern. */
export function todayEastern(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
}

/** A note's date as YYYY-MM-DD, Eastern. */
export function noteDateEastern(iso: string): string {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
}

function fullRow(input: FullNoteInput, fileIt: boolean) {
  return {
    title: input.title.trim().slice(0, 200) || null,
    body_md: input.bodyMd.slice(0, 50000),
    note_kind: input.kind,
    attendees: input.kind === 'thought' ? null : input.attendees.trim().slice(0, 1000) || null,
    noted_at: notedAtFor(input.date),
    filing_status: fileIt ? 'pending' : 'none',
    filing_error: null,
  };
}

/** id: optional client-chosen id, so a retried save (Field Notes queue) can't create a duplicate. */
export async function addFullNote(projectId: string, input: FullNoteInput, fileIt: boolean, id?: string): Promise<ProjectNote> {
  const { data, error } = await supabase
    .from('project_notes')
    .insert({ ...(id ? { id } : {}), project_id: projectId, source: 'manual', text: provisionalLine(input), ...fullRow(input, fileIt) })
    .select(FULL_COLS)
    .single();
  if (noFullNotes(error)) throw new Error(NOT_SET_UP);
  if (error) throw new Error(`The note didn't save: ${error.message}`);
  return toNote(data as unknown as Row);
}

/** Save edits to a full note. The one-line summary resets until it's filed again. */
export async function updateFullNote(id: string, input: FullNoteInput, fileIt: boolean, keepSummary: string | null): Promise<ProjectNote> {
  const row: Record<string, unknown> = { ...fullRow(input, fileIt) };
  if (fileIt || !keepSummary) row.text = provisionalLine(input);
  if (!fileIt && keepSummary) row.filing_status = 'filed';
  const { data, error } = await supabase.from('project_notes').update(row).eq('id', id).select(FULL_COLS).single();
  if (error) throw new Error(`The note didn't save: ${error.message}`);
  return toNote(data as unknown as Row);
}

export interface FileResult {
  ok: boolean;
  changes: number;
  error: string | null;
}

/** Ask Claude to file the note (wiki-note-file). replace = re-file a filed note. */
export async function fileNote(noteId: string, replace = false): Promise<FileResult> {
  const { data, error } = await supabase.functions.invoke<{ ok?: boolean; changes?: number; error?: string }>('wiki-note-file', {
    body: { note_id: noteId, replace },
  });
  if (error) return { ok: false, changes: 0, error: error.message || 'Filing failed.' };
  if (data?.error) return { ok: false, changes: 0, error: data.error };
  return { ok: true, changes: data?.changes ?? 0, error: null };
}

export async function fetchNote(id: string): Promise<ProjectNote | null> {
  const { data, error } = await supabase.from('project_notes').select(FULL_COLS).eq('id', id).maybeSingle();
  if (error) throw new Error(`Failed to load the note: ${error.message}`);
  return data ? toNote(data as unknown as Row) : null;
}

// ── Filing receipts and undo ─────────────────────────────────────────────────
export async function fetchFilings(noteIds: string[]): Promise<NoteFiling[]> {
  if (!isSupabaseConfigured() || noteIds.length === 0) return [];
  const { data, error } = await supabase
    .from('project_note_filings')
    .select('id, note_id, action, target_id, room_id, summary, status, created_at')
    .in('note_id', noteIds)
    .order('created_at');
  if (notMigrated(error)) return [];
  if (error) throw new Error(`Failed to load what was filed: ${error.message}`);
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    noteId: String(r.note_id),
    action: r.action as FilingAction,
    targetId: String(r.target_id),
    roomId: r.room_id == null ? null : String(r.room_id),
    summary: String(r.summary ?? ''),
    status: r.status as 'applied' | 'undone',
    createdAt: String(r.created_at),
  }));
}

export async function undoFiling(id: string): Promise<void> {
  const { error } = await supabase.rpc('undo_note_filing', { p_filing_id: id });
  if (error) throw new Error(error.message);
}

/** "2 decisions · 1 answered · 3 action items" for a note's applied filings. */
export function filingCounts(filings: NoteFiling[]): string {
  const applied = filings.filter((f) => f.status === 'applied');
  const c = (a: FilingAction) => applied.filter((f) => f.action === a).length;
  const part = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : null);
  return [
    part(c('room_created'), 'new room', 'new rooms'),
    part(c('context_filled'), 'context field', 'context fields'),
    part(c('decision_added'), 'decision', 'decisions'),
    part(c('question_raised'), 'question', 'questions'),
    part(c('question_answered'), 'answered', 'answered'),
    part(c('action_item_added'), 'action item', 'action items'),
    part(c('room_appended'), 'room update', 'room updates'),
  ].filter(Boolean).join(' · ');
}

// ── Action items ─────────────────────────────────────────────────────────────
export async function fetchActionItems(projectId: string, includeDone = false): Promise<ActionItem[]> {
  if (!isSupabaseConfigured()) return [];
  let q = supabase
    .from('wiki_action_items')
    .select('id, project_id, room_id, note_id, text, owner_name, due_date, done, origin, created_at')
    .eq('project_id', projectId);
  if (!includeDone) q = q.eq('done', false);
  const { data, error } = await q.order('due_date', { ascending: true, nullsFirst: false }).order('created_at');
  if (notMigrated(error)) return [];
  if (error) throw new Error(`Failed to load action items: ${error.message}`);
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    projectId: String(r.project_id),
    roomId: r.room_id == null ? null : String(r.room_id),
    noteId: r.note_id == null ? null : String(r.note_id),
    text: String(r.text ?? ''),
    ownerName: r.owner_name == null ? null : String(r.owner_name),
    dueDate: r.due_date == null ? null : String(r.due_date),
    done: Boolean(r.done),
    origin: (r.origin as ActionItem['origin']) ?? 'human',
    createdAt: String(r.created_at),
  }));
}

export async function setActionItemDone(id: string, done: boolean, userId: string | null): Promise<void> {
  const { error } = await supabase
    .from('wiki_action_items')
    .update({ done, done_at: done ? new Date().toISOString() : null, done_by: done ? userId : null })
    .eq('id', id);
  if (error) throw new Error(`Couldn't update the action item: ${error.message}`);
}

export async function addActionItem(projectId: string, text: string, ownerName: string | null, dueDate: string | null): Promise<void> {
  const { error } = await supabase
    .from('wiki_action_items')
    .insert({ project_id: projectId, text: text.trim().slice(0, 500), owner_name: ownerName?.trim() || null, due_date: dueDate || null, origin: 'human' });
  if (error) throw new Error(`The action item didn't save: ${error.message}`);
}

/** "Nov 18" for a YYYY-MM-DD date (no timezone shift). */
export function dueLabel(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** "November 2026" style month heading, Eastern time. */
export function noteMonth(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'America/New_York' });
}

/** "Nov 18" style date, Eastern time. */
export function noteDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' });
}
