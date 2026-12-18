// Phone composer for Field Notes (spec §9.2): kind, title, attendees, the rich-text
// editor, photos from the camera or library, Save & file. The draft (text and photos)
// autosaves to IndexedDB, so a phone that kills the page while the camera is open
// doesn't lose anything. Saving puts the note in the offline queue (fieldQueue.ts).
import { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, ImagePlus, Loader2, Sparkles, X } from 'lucide-react';
import { NoteEditor } from '../wiki/NoteEditor';
import { KIND_ICON } from '../wiki/noteKindIcons';
import { NOTE_KINDS, todayEastern, type FullNoteInput, type NoteKind } from '../../lib/projectNotes';
import { loadDraft, saveDraft, clearDraft, enqueueNote, toFieldPhoto, type FieldPhoto } from '../../lib/fieldQueue';
import { projectLabel, type FieldProject } from '../../lib/fieldProjects';

const MAX_PHOTOS = 10;

export function FieldComposer({ project, onDone }: { project: FieldProject; onDone: (saved: boolean) => void }) {
  const [ready, setReady] = useState(false);
  const [initialBody, setInitialBody] = useState('');
  const [kind, setKind] = useState<NoteKind>('site_visit');
  const [title, setTitle] = useState('');
  const [attendees, setAttendees] = useState('');
  const [date, setDate] = useState(todayEastern());
  const [body, setBody] = useState('');
  const [photos, setPhotos] = useState<FieldPhoto[]>([]);
  const [adding, setAdding] = useState(0);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const touched = useRef(false);
  const cameraRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);

  // Restore the draft for this project.
  useEffect(() => {
    let live = true;
    loadDraft(project.id)
      .then((d) => {
        if (!live || !d) return;
        setKind(d.input.kind); setTitle(d.input.title); setAttendees(d.input.attendees);
        setDate(d.input.date); setBody(d.input.bodyMd); setInitialBody(d.input.bodyMd); setPhotos(d.photos);
      })
      .catch(() => { /* no IndexedDB: start blank */ })
      .finally(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, [project.id]);

  const input: FullNoteInput = useMemo(() => ({ title, kind, date, attendees, bodyMd: body }), [title, kind, date, attendees, body]);
  const empty = !title.trim() && !body.trim() && photos.length === 0;

  // Autosave (debounced) once something changes.
  useEffect(() => {
    if (!ready || !touched.current) return;
    const t = setTimeout(() => {
      if (empty) void clearDraft(project.id).catch(() => {});
      else void saveDraft({ projectId: project.id, input, photos, savedAt: Date.now() }).catch(() => {});
    }, 500);
    return () => clearTimeout(t);
  }, [ready, input, photos, empty, project.id]);

  const touch = <T,>(set: (v: T) => void) => (v: T) => { touched.current = true; set(v); };

  const addFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files).slice(0, MAX_PHOTOS - photos.length);
    if (list.length < files.length) setErr(`Up to ${MAX_PHOTOS} photos per note.`);
    touched.current = true;
    setAdding((n) => n + list.length);
    for (const f of list) {
      try {
        const p = await toFieldPhoto(f);
        setPhotos((cur) => [...cur, p]);
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e));
      } finally {
        setAdding((n) => n - 1);
      }
    }
  };

  const save = async () => {
    if (empty || saving || adding) return;
    setSaving(true);
    try {
      const bodyMd = body.trim() ? body : photos.length ? '_Photos only._' : body;
      await enqueueNote(project.id, projectLabel(project), { ...input, bodyMd }, photos);
      await clearDraft(project.id).catch(() => {});
      onDone(true);
    } catch (e) {
      setErr(`Couldn't save on this phone: ${e instanceof Error ? e.message : String(e)}`);
      setSaving(false);
    }
  };

  const cancel = () => {
    if (!empty && !window.confirm('Discard this note? The text and photos will be deleted.')) return;
    void clearDraft(project.id).catch(() => {});
    onDone(false);
  };

  const thumbs = useMemo(() => photos.map((p) => ({ key: p.key, url: URL.createObjectURL(p.small) })), [photos]);
  useEffect(() => () => thumbs.forEach((t) => URL.revokeObjectURL(t.url)), [thumbs]);

  if (!ready) {
    return <div className="flex-1 flex items-center justify-center text-fg-3"><Loader2 className="animate-spin" size={20} /></div>;
  }

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="flex-1 overflow-y-auto px-4 pt-3 pb-28 space-y-3">
        <div className="flex items-center gap-2">
          <div className="flex-1 inline-flex rounded-lg border border-border bg-surface-2 p-1" role="radiogroup" aria-label="Kind of note">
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
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 text-sm font-medium py-2 rounded-lg ${on ? 'bg-navy text-white' : 'text-fg-2'}`}
                >
                  <Icon size={15} /> {k.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex gap-2">
          <input
            value={title}
            onChange={(e) => touch(setTitle)(e.target.value)}
            maxLength={200}
            placeholder="Title (optional)"
            aria-label="Title"
            className="flex-1 min-w-0 text-base font-semibold border border-border rounded-lg px-3 py-2.5 bg-surface-2 outline-none focus:border-navy focus:ring-[3px] focus:ring-orange/30 placeholder:font-normal placeholder:text-fg-3"
          />
          <input
            type="date"
            value={date}
            onChange={(e) => touch(setDate)(e.target.value || todayEastern())}
            aria-label="Date"
            className="w-[9.5rem] text-base border border-border rounded-lg px-2 py-2.5 bg-surface-2"
          />
        </div>

        {kind === 'meeting' && (
          <input
            value={attendees}
            onChange={(e) => touch(setAttendees)(e.target.value)}
            maxLength={1000}
            placeholder="Who was there"
            aria-label="Attendees"
            className="w-full text-base border border-border rounded-lg px-3 py-2.5 bg-surface-2 outline-none focus:border-navy focus:ring-[3px] focus:ring-orange/30 placeholder:text-fg-3"
          />
        )}

        <NoteEditor
          key={initialBody ? 'draft' : 'blank'}
          initialMarkdown={initialBody}
          onChange={touch(setBody)}
          compact
          placeholder={
            kind === 'site_visit'
              ? 'What you see, room by room. Tap the mic on your keyboard to dictate.'
              : kind === 'meeting'
                ? 'Decisions, open questions, who owes what. Tap the mic on your keyboard to dictate.'
                : 'Anything about the job. Tap the mic on your keyboard to dictate.'
          }
        />

        <div>
          <div className="grid grid-cols-4 gap-2">
            {thumbs.map((t) => (
              <div key={t.key} className="relative aspect-square rounded-lg overflow-hidden bg-surface border border-border">
                <img src={t.url} alt="" className="w-full h-full object-cover" />
                <button
                  type="button"
                  onClick={() => { touched.current = true; setPhotos((cur) => cur.filter((p) => p.key !== t.key)); }}
                  className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/60 text-white inline-flex items-center justify-center"
                  aria-label="Remove photo"
                >
                  <X size={14} />
                </button>
              </div>
            ))}
            {Array.from({ length: adding }).map((_, i) => (
              <div key={`a${i}`} className="aspect-square rounded-lg bg-surface border border-border flex items-center justify-center text-fg-3">
                <Loader2 size={18} className="animate-spin" />
              </div>
            ))}
          </div>
          {photos.length + adding < MAX_PHOTOS && (
            <div className="flex gap-2 mt-2">
              <button
                type="button"
                onClick={() => cameraRef.current?.click()}
                className="flex-1 inline-flex items-center justify-center gap-2 text-sm font-medium py-3 rounded-lg border border-border bg-surface-2 text-fg"
              >
                <Camera size={18} /> Take photo
              </button>
              <button
                type="button"
                onClick={() => libraryRef.current?.click()}
                className="flex-1 inline-flex items-center justify-center gap-2 text-sm font-medium py-3 rounded-lg border border-border bg-surface-2 text-fg"
              >
                <ImagePlus size={18} /> From library
              </button>
            </div>
          )}
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden"
            onChange={(e) => { void addFiles(e.target.files); e.target.value = ''; }} />
          <input ref={libraryRef} type="file" accept="image/*" multiple className="hidden"
            onChange={(e) => { void addFiles(e.target.files); e.target.value = ''; }} />
        </div>

        {err && <p className="text-sm text-status-danger-fg m-0">{err}</p>}
      </div>

      <div
        className="fixed inset-x-0 bottom-0 border-t border-border bg-surface-2/95 backdrop-blur px-4 pt-3 flex gap-2"
        style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
      >
        <button type="button" onClick={cancel} disabled={saving} className="px-4 py-3 rounded-lg text-base font-medium text-fg-2">
          Cancel
        </button>
        <button
          type="button"
          onClick={() => void save()}
          disabled={empty || saving || adding > 0}
          className="flex-1 inline-flex items-center justify-center gap-2 py-3 rounded-lg bg-navy text-white text-base font-semibold disabled:opacity-40"
        >
          {saving ? <Loader2 size={18} className="animate-spin" /> : <Sparkles size={18} />}
          Save & file
        </button>
      </div>
    </div>
  );
}
