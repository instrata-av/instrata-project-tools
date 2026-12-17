// The project wiki's Notes section: a dated log of things worth knowing about the
// job. Two kinds of entry:
//   - one-line notes: lines logged in My Day under this project (filed overnight);
//   - full notes (Wiki Notes): meeting / site-visit / working notes written with
//     New note. On Save & file, Claude files them into the wiki (decisions,
//     questions, action items, room write-ups); the note shows a "Filed into"
//     receipt with Undo per change. Spec: Product Spec/wiki-notes-spec.md.
// Notes only ever add to the wiki: they never rewrite the summary, room
// headlines or existing decisions.
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ExternalLink, Loader2, Pencil, Trash2, Check, X, Sun, Plus, Sparkles, ChevronDown, ChevronRight, AlertTriangle, RotateCcw,
  Scale, HelpCircle, MessageSquareReply, ListTodo, DoorOpen, Image as ImageIcon, LayoutGrid, BookText,
} from 'lucide-react';
import {
  fetchProjectNotes, updateProjectNote, deleteProjectNote, noteMonth, noteDay,
  addFullNote, updateFullNote, fileNote, fetchNote, fetchFilings, undoFiling, filingCounts,
  type ProjectNote, type NoteFiling, type FilingAction, type FullNoteInput,
} from '../../lib/projectNotes';
import { isSupabaseConfigured } from '../../lib/supabase';
import { fetchNotePhotos, type NotePhoto } from '../../lib/notePhotos';
import { NoteComposer } from './NoteComposer';
import { KIND_ICON } from './noteKindIcons';
import { NoteBody } from './NoteEditor';

const FIRST = 8;

const ACTION_ICON: Record<FilingAction, typeof Scale> = {
  decision_added: Scale,
  question_raised: HelpCircle,
  question_answered: MessageSquareReply,
  action_item_added: ListTodo,
  room_appended: DoorOpen,
  room_created: LayoutGrid,
  context_filled: BookText,
};

/** Receipt order: everything in one filing shares a timestamp, so sort by kind. */
const ACTION_ORDER: FilingAction[] = [
  'room_created', 'context_filled', 'decision_added', 'question_raised', 'question_answered', 'action_item_added', 'room_appended',
];

type Composer = { mode: 'new' } | { mode: 'edit'; note: ProjectNote } | null;

export function ProjectNotesCard({
  projectId,
  userId,
  isAdmin,
  canEdit,
  onWikiChanged,
}: {
  projectId: string;
  userId: string | null;
  isAdmin: boolean;
  /** Project member (or admin): may file into the wiki and undo. */
  canEdit: boolean;
  /** Claude (or an undo) changed decisions / questions / rooms / action items. */
  onWikiChanged?: () => void;
}) {
  const [notes, setNotes] = useState<ProjectNote[] | null>(null);
  const [filings, setFilings] = useState<NoteFiling[]>([]);
  const [photos, setPhotos] = useState<NotePhoto[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [composer, setComposer] = useState<Composer>(null);
  const [saving, setSaving] = useState(false);
  const [filingNow, setFilingNow] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [undoing, setUndoing] = useState<string | null>(null);
  const live = isSupabaseConfigured();

  const loadFilings = useCallback(async (list: ProjectNote[]) => {
    const ids = list.filter((n) => n.bodyMd !== null).map((n) => n.id);
    const [f, p] = await Promise.all([fetchFilings(ids).catch(() => []), fetchNotePhotos(ids).catch(() => [])]);
    setFilings(f);
    setPhotos(p);
  }, []);

  const load = useCallback(() => {
    fetchProjectNotes(projectId)
      .then((n) => { setNotes(n); setErr(null); void loadFilings(n); })
      .catch((e: unknown) => { setNotes([]); setErr(e instanceof Error ? e.message : String(e)); });
  }, [projectId, loadFilings]);
  useEffect(() => { load(); }, [load]);

  const filingsByNote = useMemo(() => {
    const m = new Map<string, NoteFiling[]>();
    const sorted = [...filings].sort((a, b) => ACTION_ORDER.indexOf(a.action) - ACTION_ORDER.indexOf(b.action) || a.summary.localeCompare(b.summary));
    for (const f of sorted) m.set(f.noteId, [...(m.get(f.noteId) ?? []), f]);
    return m;
  }, [filings]);

  const shown = useMemo(() => (all ? notes ?? [] : (notes ?? []).slice(0, FIRST)), [notes, all]);
  const months = useMemo(() => {
    const out: { month: string; notes: ProjectNote[] }[] = [];
    for (const n of shown) {
      const m = noteMonth(n.notedAt);
      if (out.length && out[out.length - 1].month === m) out[out.length - 1].notes.push(n);
      else out.push({ month: m, notes: [n] });
    }
    return out;
  }, [shown]);

  const replaceNote = (n: ProjectNote) =>
    setNotes((cur) => {
      const rest = (cur ?? []).filter((x) => x.id !== n.id);
      return [...rest, n].sort((a, b) => b.notedAt.localeCompare(a.notedAt));
    });
  const toggle = (id: string, on?: boolean) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (on ?? !next.has(id)) next.add(id); else next.delete(id);
      return next;
    });
  const hasApplied = (id: string) => (filingsByNote.get(id) ?? []).some((f) => f.status === 'applied');

  /** Run Claude's filing for a saved note, then refresh the note and its receipt. */
  const runFiling = async (noteId: string, replace: boolean) => {
    setFilingNow((s) => new Set(s).add(noteId));
    setNotes((cur) => (cur ?? []).map((n) => (n.id === noteId ? { ...n, filingStatus: 'pending', filingError: null } : n)));
    const res = await fileNote(noteId, replace);
    try {
      const fresh = await fetchNote(noteId);
      if (fresh) replaceNote(fresh);
      const fs = await fetchFilings([noteId]);
      setFilings((cur) => [...cur.filter((f) => f.noteId !== noteId), ...fs]);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
    if (!res.ok) {
      setNotes((cur) => (cur ?? []).map((n) => (n.id === noteId && n.filingStatus !== 'filed' ? { ...n, filingStatus: 'failed', filingError: res.error } : n)));
    }
    setFilingNow((s) => { const next = new Set(s); next.delete(noteId); return next; });
    if (res.ok || replace) onWikiChanged?.();
  };

  const saveComposer = async (input: FullNoteInput, fileIt: boolean): Promise<boolean> => {
    if (!composer) return false;
    setSaving(true);
    try {
      let saved: ProjectNote;
      let replace = false;
      if (composer.mode === 'new') {
        saved = await addFullNote(projectId, input, fileIt);
      } else {
        replace = hasApplied(composer.note.id);
        const keep = !fileIt && composer.note.filingStatus === 'filed' ? composer.note.text : null;
        saved = await updateFullNote(composer.note.id, input, fileIt, keep);
      }
      replaceNote(saved);
      setComposer(null);
      setErr(null);
      toggle(saved.id, true);
      if (fileIt) void runFiling(saved.id, replace);
      return true;
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveEdit = async () => {
    if (!editing || !editing.text.trim()) return;
    const { id, text } = editing;
    try {
      await updateProjectNote(id, text);
      setNotes((cur) => (cur ?? []).map((n) => (n.id === id ? { ...n, text: text.trim() } : n)));
      setEditing(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const remove = async (n: ProjectNote) => {
    const filed = hasApplied(n.id);
    const msg = filed
      ? 'Delete this note? What Claude filed from it stays in the wiki. Undo those first if you want them gone too.'
      : 'Delete this note? It comes off the project wiki for everyone.';
    if (!window.confirm(msg)) return;
    try {
      await deleteProjectNote(n.id);
      setNotes((cur) => (cur ?? []).filter((x) => x.id !== n.id));
      setFilings((cur) => cur.filter((f) => f.noteId !== n.id));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const undo = async (f: NoteFiling) => {
    if (f.action === 'room_created'
      && !window.confirm('Undo this room? It deletes the room and everything this note filed into it.')) return;
    setUndoing(f.id);
    try {
      await undoFiling(f.id);
      // Undoing a room also undoes what the note filed into it: reload the receipt.
      const fresh = await fetchFilings([f.noteId]).catch(() => null);
      setFilings((cur) => (fresh
        ? [...cur.filter((x) => x.noteId !== f.noteId), ...fresh]
        : cur.map((x) => (x.id === f.id ? { ...x, status: 'undone' } : x))));
      onWikiChanged?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setUndoing(null);
    }
  };

  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm">
      <div className="px-5 py-3.5 border-b border-border flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-accent m-0">Notes</h3>
          <p className="text-[11px] text-fg-3 m-0 mt-0.5">Meeting notes, site visits and thoughts. Claude files them into the wiki; My Day lines land here overnight.</p>
        </div>
        <div className="flex items-center gap-3 flex-shrink-0">
          {notes && notes.length > 0 && <span className="text-xs text-fg-3">{notes.length}</span>}
          {live && !composer && (
            <button
              type="button"
              onClick={() => setComposer({ mode: 'new' })}
              className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg bg-navy text-white hover:bg-navy-light"
            >
              <Plus size={13} /> New note
            </button>
          )}
        </div>
      </div>

      {composer && (
        <NoteComposer
          key={composer.mode === 'edit' ? composer.note.id : 'new'}
          projectId={projectId}
          note={composer.mode === 'edit' ? composer.note : null}
          canFile={canEdit}
          refile={composer.mode === 'edit' && hasApplied(composer.note.id)}
          busy={saving}
          onSave={saveComposer}
          onCancel={() => setComposer(null)}
        />
      )}

      {err && <div className="px-5 py-2 text-xs text-red-700">{err}</div>}

      {notes === null ? (
        <div className="px-5 py-4 text-sm text-fg-2 inline-flex items-center gap-1.5"><Loader2 size={14} className="animate-spin" /> Loading…</div>
      ) : notes.length === 0 ? (
        <p className="px-5 py-4 text-sm text-fg-3 italic m-0">No notes yet.{live ? ' Use New note to log a meeting or a site visit.' : ''}</p>
      ) : (
        <div className="px-5 py-2">
          {months.map((g) => (
            <div key={g.month} className="py-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-fg-3 mb-1">{g.month}</div>
              <ul className="m-0 p-0 list-none">
                {g.notes.map((n) => {
                  const mine = !!userId && n.notedBy === userId;
                  const canChange = (mine || isAdmin) && live;
                  if (n.bodyMd !== null) {
                    return (
                      <FullNoteRow
                        key={n.id}
                        note={n}
                        filings={filingsByNote.get(n.id) ?? []}
                        photos={photos.filter((p) => p.noteId === n.id)}
                        expanded={open.has(n.id)}
                        filing={filingNow.has(n.id)}
                        canChange={canChange}
                        canFile={canChange && canEdit}
                        canUndo={canEdit && live}
                        undoing={undoing}
                        onToggle={() => toggle(n.id)}
                        onEdit={() => setComposer({ mode: 'edit', note: n })}
                        onDelete={() => void remove(n)}
                        onFile={() => void runFiling(n.id, hasApplied(n.id))}
                        onUndo={(f) => void undo(f)}
                      />
                    );
                  }
                  const isEditing = editing?.id === n.id;
                  return (
                    <li key={n.id} className="group flex gap-3 py-1.5">
                      <span className="w-12 flex-shrink-0 text-xs font-mono text-fg-2 pt-px">{noteDay(n.notedAt)}</span>
                      <div className="flex-1 min-w-0">
                        {isEditing ? (
                          <div className="flex items-start gap-1.5">
                            <textarea
                              value={editing.text}
                              onChange={(e) => setEditing({ id: n.id, text: e.target.value })}
                              maxLength={2000}
                              rows={2}
                              className="flex-1 text-sm border border-border rounded-md px-2 py-1 outline-none focus:border-accent"
                              aria-label="Edit note"
                            />
                            <button type="button" onClick={() => void saveEdit()} className="p-1 text-accent hover:bg-surface rounded" aria-label="Save"><Check size={14} /></button>
                            <button type="button" onClick={() => setEditing(null)} className="p-1 text-fg-3 hover:bg-surface rounded" aria-label="Cancel"><X size={14} /></button>
                          </div>
                        ) : (
                          <div className="text-sm text-fg leading-snug">
                            {n.text}
                            {n.link && /^https?:\/\//i.test(n.link) && (
                              <a href={n.link} target="_blank" rel="noreferrer" className="ml-1 inline-flex align-middle text-fg-3 hover:text-accent" aria-label="Open source">
                                <ExternalLink size={12} />
                              </a>
                            )}
                          </div>
                        )}
                        <div className="text-[11px] text-fg-3 mt-0.5 flex items-center gap-1.5">
                          <span>{n.notedByName}</span>
                          {n.source === 'my_day' && (
                            <span className="inline-flex items-center gap-0.5" title="Logged in My Day and filed overnight">
                              · <Sun size={10} /> My Day
                            </span>
                          )}
                          {canChange && !isEditing && (
                            <span className="ml-1 inline-flex gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                              <button type="button" onClick={() => setEditing({ id: n.id, text: n.text })} className="hover:text-accent" aria-label="Edit note"><Pencil size={11} /></button>
                              <button type="button" onClick={() => void remove(n)} className="hover:text-status-danger-fg" aria-label="Delete note"><Trash2 size={11} /></button>
                            </span>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {notes.length > FIRST && (
            <button type="button" onClick={() => setAll((a) => !a)} className="text-xs font-medium text-accent hover:underline py-1.5">
              {all ? 'Show fewer' : `Show all ${notes.length}`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function FullNoteRow({
  note: n, filings, photos, expanded, filing, canChange, canFile, canUndo, undoing, onToggle, onEdit, onDelete, onFile, onUndo,
}: {
  note: ProjectNote;
  filings: NoteFiling[];
  photos: NotePhoto[];
  expanded: boolean;
  filing: boolean;
  canChange: boolean;
  canFile: boolean;
  canUndo: boolean;
  undoing: string | null;
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onFile: () => void;
  onUndo: (f: NoteFiling) => void;
}) {
  const KindIcon = KIND_ICON[n.kind];
  const counts = filingCounts(filings);
  const pending = filing || n.filingStatus === 'pending';
  const title = n.title?.trim() || (n.filingStatus === 'filed' ? null : n.text);
  const Chevron = expanded ? ChevronDown : ChevronRight;

  return (
    <li className="group py-2 border-b border-border-soft last:border-b-0">
      <div className="flex gap-3">
        <span className="w-12 flex-shrink-0 text-xs font-mono text-fg-2 pt-0.5">{noteDay(n.notedAt)}</span>
        <div className="flex-1 min-w-0">
          <button type="button" onClick={onToggle} className="text-left w-full group/t" aria-expanded={expanded}>
            <div className="flex items-start gap-1.5">
              <KindIcon size={14} className="text-fg-3 mt-0.5 flex-shrink-0" />
              <div className="min-w-0 flex-1">
                {title && <div className="text-sm font-semibold text-fg leading-snug group-hover/t:text-accent">{title}</div>}
                {n.filingStatus === 'filed' && (
                  <div className={`text-sm leading-snug ${title ? 'text-fg-2' : 'text-fg group-hover/t:text-accent'}`}>{n.text}</div>
                )}
              </div>
              <Chevron size={14} className="text-fg-3 mt-0.5 flex-shrink-0" />
            </div>
          </button>

          <div className="text-[11px] text-fg-3 mt-1 flex items-center gap-1.5 flex-wrap">
            <span>{n.notedByName}</span>
            {photos.length > 0 && (
              <span className="inline-flex items-center gap-0.5" title="Photos on this note">· <ImageIcon size={10} /> {photos.length}</span>
            )}
            {pending ? (
              <span className="inline-flex items-center gap-1 text-accent font-medium">
                · <Loader2 size={11} className="animate-spin" /> {filing ? 'Claude is filing…' : 'Filing…'}
                {!filing && canFile && (
                  <button type="button" onClick={onFile} className="ml-1 underline hover:no-underline" title="If this has been stuck for a while, file it again">Retry</button>
                )}
              </span>
            ) : n.filingStatus === 'filed' ? (
              <span className="inline-flex items-center gap-1" title="Filed into the wiki by Claude">
                · <Sparkles size={10} className="text-accent" /> {counts || 'Filed, nothing to add to the wiki'}
              </span>
            ) : n.filingStatus === 'failed' ? (
              <span className="inline-flex items-center gap-1 text-red-700">
                · <AlertTriangle size={11} /> Filing failed
                {canFile && <button type="button" onClick={onFile} className="ml-1 font-medium underline hover:no-underline">Retry</button>}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1">
                · Not filed
                {canFile && (
                  <button type="button" onClick={onFile} className="ml-1 inline-flex items-center gap-0.5 font-medium text-accent hover:underline">
                    <Sparkles size={10} /> File now
                  </button>
                )}
              </span>
            )}
            {canChange && (
              <span className="ml-1 inline-flex gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                <button type="button" onClick={onEdit} disabled={pending} className="hover:text-accent disabled:opacity-40" aria-label="Edit note"><Pencil size={11} /></button>
                <button type="button" onClick={onDelete} disabled={pending} className="hover:text-status-danger-fg disabled:opacity-40" aria-label="Delete note"><Trash2 size={11} /></button>
              </span>
            )}
          </div>
          {n.filingStatus === 'failed' && n.filingError && !pending && (
            <div className="text-[11px] text-red-700 mt-0.5">{n.filingError}</div>
          )}

          {expanded && (
            <div className="mt-2 space-y-3">
              {n.attendees && <div className="text-xs text-fg-2"><span className="font-semibold">Attendees:</span> {n.attendees}</div>}
              {photos.length > 0 && (
                <div className="flex gap-2 flex-wrap">
                  {photos.map((p) => (
                    <a
                      key={p.id}
                      href={p.sharepointUrl ?? p.thumbUrl ?? '#'}
                      target="_blank"
                      rel="noreferrer"
                      title={p.sharepointUrl ? 'Open the original in SharePoint' : 'Open the photo'}
                      className="w-24 h-24 rounded-lg overflow-hidden border border-border bg-surface block hover:border-accent"
                    >
                      {p.thumbUrl && <img src={p.thumbUrl} alt={p.filename ?? 'Photo'} className="w-full h-full object-cover" loading="lazy" />}
                    </a>
                  ))}
                </div>
              )}
              <div className="rounded-lg border border-border-soft bg-surface/50 px-3 py-2.5">
                <NoteBody markdown={n.bodyMd ?? ''} />
              </div>
              {filings.length > 0 && (
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-fg-3 mb-1 inline-flex items-center gap-1">
                    <Sparkles size={10} /> Filed into the wiki
                  </div>
                  <ul className="m-0 p-0 list-none space-y-1">
                    {filings.map((f) => {
                      const Icon = ACTION_ICON[f.action];
                      const undone = f.status === 'undone';
                      return (
                        <li key={f.id} className={`flex items-start gap-2 text-xs ${undone ? 'text-fg-3' : 'text-fg'}`}>
                          <Icon size={13} className="text-fg-3 mt-px flex-shrink-0" />
                          <span className={`flex-1 min-w-0 leading-snug ${undone ? 'line-through' : ''}`}>{f.summary}</span>
                          {undone ? (
                            <span className="text-[10px] text-fg-3 flex-shrink-0">Undone</span>
                          ) : canUndo ? (
                            <button
                              type="button"
                              onClick={() => onUndo(f)}
                              disabled={undoing !== null || pending}
                              className="inline-flex items-center gap-0.5 text-[11px] text-fg-3 hover:text-accent disabled:opacity-40 flex-shrink-0"
                            >
                              {undoing === f.id ? <Loader2 size={11} className="animate-spin" /> : <RotateCcw size={11} />} Undo
                            </button>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}
