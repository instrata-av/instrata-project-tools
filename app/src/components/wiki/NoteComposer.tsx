// The New note / Edit note panel (Wiki Notes, spec §5.1): title, kind, date,
// attendees and the rich-text editor. Drafts autosave to this browser's local
// storage per project (or per note when editing), so closing the tab mid-meeting
// doesn't lose the note.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { KIND_ICON } from './noteKindIcons';
import { NoteEditor } from './NoteEditor';
import { NOTE_KINDS, todayEastern, noteDateEastern, type FullNoteInput, type NoteKind, type ProjectNote } from '../../lib/projectNotes';

interface Draft extends FullNoteInput { savedAt: number }

const draftKey = (projectId: string, noteId: string | null) => `wiki-note-draft:${projectId}:${noteId ?? 'new'}`;

function readDraft(key: string): Draft | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch {
    return null;
  }
}

export function NoteComposer({
  projectId,
  note,
  canFile,
  refile,
  busy,
  onSave,
  onCancel,
}: {
  projectId: string;
  /** The note being edited; null for a new note. */
  note: ProjectNote | null;
  /** Project members can file into the wiki; anyone can save. */
  canFile: boolean;
  /** Editing a note that already filed changes: filing again replaces them. */
  refile: boolean;
  busy: boolean;
  onSave: (input: FullNoteInput, fileIt: boolean) => Promise<boolean>;
  onCancel: () => void;
}) {
  const key = draftKey(projectId, note?.id ?? null);
  const initial = useMemo<FullNoteInput>(() => {
    const d = readDraft(key);
    if (d) return { title: d.title, bodyMd: d.bodyMd, kind: d.kind, attendees: d.attendees, date: d.date };
    if (note) {
      return {
        title: note.title ?? '',
        bodyMd: note.bodyMd ?? note.text,
        kind: note.kind,
        attendees: note.attendees ?? '',
        date: noteDateEastern(note.notedAt),
      };
    }
    return { title: '', bodyMd: '', kind: 'meeting', attendees: '', date: todayEastern() };
  }, [key, note]);
  const restored = useMemo(() => readDraft(key) !== null, [key]);

  const [title, setTitle] = useState(initial.title);
  const [kind, setKind] = useState<NoteKind>(initial.kind);
  const [date, setDate] = useState(initial.date);
  const [attendees, setAttendees] = useState(initial.attendees);
  const [body, setBody] = useState(initial.bodyMd);
  const dirty = useRef(false);

  const input: FullNoteInput = { title, kind, date, attendees, bodyMd: body };
  const empty = !title.trim() && !body.trim();

  // Autosave the draft (debounced) once something has been typed.
  useEffect(() => {
    if (!dirty.current) return;
    const t = setTimeout(() => {
      if (empty) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify({ ...input, savedAt: Date.now() } satisfies Draft));
    }, 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, kind, date, attendees, body, key]);

  const touch = <T,>(set: (v: T) => void) => (v: T) => { dirty.current = true; set(v); };

  const save = async (fileIt: boolean) => {
    if (empty || busy) return;
    if (await onSave(input, fileIt)) localStorage.removeItem(key);
  };

  const cancel = () => {
    if (dirty.current && !empty && !window.confirm('Discard this draft?')) return;
    localStorage.removeItem(key);
    onCancel();
  };

  const KindIcon = KIND_ICON[kind];

  return (
    <div className="px-5 py-4 border-b border-border bg-surface/60">
      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <div className="inline-flex rounded-lg border border-border bg-surface-2 p-0.5" role="radiogroup" aria-label="Kind of note">
          {NOTE_KINDS.map((k) => {
            const Icon = KIND_ICON[k.key];
            const on = kind === k.key;
            return (
              <button
                key={k.key}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => touch(setKind)(k.key)}
                className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md transition-colors ${on ? 'bg-navy text-white' : 'text-fg-2 hover:text-fg'}`}
              >
                <Icon size={12} /> {k.label}
              </button>
            );
          })}
        </div>
        <input
          type="date"
          value={date}
          onChange={(e) => touch(setDate)(e.target.value || todayEastern())}
          aria-label="Date"
          className="text-xs border border-border rounded-lg px-2 py-1 bg-surface-2 text-fg"
        />
        {restored && <span className="text-[11px] text-fg-3 italic">Draft restored</span>}
      </div>

      <div className="flex items-center gap-2 mb-2">
        <KindIcon size={16} className="text-fg-3 flex-shrink-0" />
        <input
          value={title}
          onChange={(e) => touch(setTitle)(e.target.value)}
          maxLength={200}
          placeholder={kind === 'meeting' ? 'Meeting title (optional), e.g. OAC #12' : kind === 'site_visit' ? 'Site visit title (optional)' : 'Title (optional)'}
          aria-label="Title"
          className="flex-1 min-w-0 text-base font-semibold bg-transparent outline-none placeholder:text-fg-3 placeholder:font-normal text-fg"
        />
      </div>

      {kind !== 'thought' && (
        <input
          value={attendees}
          onChange={(e) => touch(setAttendees)(e.target.value)}
          maxLength={1000}
          placeholder="Who was there, e.g. GC: Mike R., Owner: Dana, Seth"
          aria-label="Attendees"
          className="w-full text-xs mb-3 border border-border rounded-lg px-2.5 py-1.5 bg-surface-2 outline-none focus:border-accent placeholder:text-fg-3"
        />
      )}

      <NoteEditor
        initialMarkdown={initial.bodyMd}
        onChange={touch(setBody)}
        autoFocus
        placeholder={
          kind === 'meeting'
            ? 'Type as the meeting goes. Decisions, open questions, who owes what… Claude sorts it out.'
            : kind === 'site_visit'
              ? 'What you saw on site: conditions, room by room, anything that changes the design or install.'
              : 'Anything about the job, stream of consciousness is fine.'
        }
      />

      <div className="flex items-center gap-2 mt-3 flex-wrap">
        <p className="text-[11px] text-fg-3 m-0 flex-1 min-w-[200px]">
          {canFile
            ? refile
              ? 'Re-filing undoes what Claude filed from this note before, then files it again.'
              : 'Claude files decisions, questions, action items and room updates into the wiki. You can undo each one.'
            : 'Only project members can file notes into the wiki; you can still save it.'}
        </p>
        <button type="button" onClick={cancel} disabled={busy} className="text-xs font-medium px-3 py-1.5 rounded-lg text-fg-2 hover:bg-surface">
          Cancel
        </button>
        <button
          type="button"
          onClick={() => void save(false)}
          disabled={empty || busy}
          className="text-xs font-medium px-3 py-1.5 rounded-lg border border-border bg-surface-2 text-fg hover:bg-surface disabled:opacity-40"
        >
          Save only
        </button>
        {canFile && (
          <button
            type="button"
            onClick={() => void save(true)}
            disabled={empty || busy}
            className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg bg-navy text-white hover:bg-navy-light disabled:opacity-40"
          >
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
            {refile ? 'Save & re-file' : 'Save & file'}
          </button>
        )}
      </div>
    </div>
  );
}
