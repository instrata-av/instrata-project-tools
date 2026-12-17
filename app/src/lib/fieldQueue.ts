// Field Notes offline queue (Wiki Notes phase 2, spec §9.3). Notes saved in the
// /field app go into IndexedDB first, with their photos, and a sender works through
// them whenever there's signal: create the note, upload each phone-sized photo, ask
// Claude to file it, then put the photo originals in SharePoint. Every step records
// its progress, so a dropped connection resumes where it stopped instead of
// duplicating anything. Drafts (text + photos not yet saved) live here too, so a
// phone killing the page while the camera is open doesn't lose them.
import { addFullNote, fileNote, fetchNote, type FullNoteInput } from './projectNotes';
import { shrinkImage, notePhotoPath, saveNotePhoto, saveOriginalToSharePoint, originalFilename } from './notePhotos';

// ── Tiny IndexedDB wrapper ──────────────────────────────────────────────────
const DB_NAME = 'field-notes';
const QUEUE = 'queue';
const DRAFTS = 'drafts';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(QUEUE)) db.createObjectStore(QUEUE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(DRAFTS)) db.createObjectStore(DRAFTS, { keyPath: 'projectId' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("This browser can't store notes offline."));
  });
}

async function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = run(t.objectStore(store));
    t.oncomplete = () => { db.close(); resolve(req.result); };
    t.onerror = () => { db.close(); reject(t.error ?? req.error); };
    t.onabort = () => { db.close(); reject(t.error ?? new Error('Storage was interrupted.')); };
  });
}

// ── Types ───────────────────────────────────────────────────────────────────
export interface FieldPhoto {
  key: string;
  name: string;
  original: Blob;
  small: Blob;
  width: number;
  height: number;
  /** Set once the phone-sized copy is saved on the note. */
  photoId?: string;
  /** Set once the original is in SharePoint. */
  sharepointDone?: boolean;
}

export type QueueStatus = 'waiting' | 'sending' | 'failed';

export interface QueuedNote {
  id: string;
  projectId: string;
  projectLabel: string;
  input: FullNoteInput;
  photos: FieldPhoto[];
  createdAt: number;
  status: QueueStatus;
  /** What it's doing or what went wrong, for the UI. */
  detail: string | null;
  noteId?: string;
  /** Claude filing was attempted and the server recorded the outcome. */
  filingDone?: boolean;
  sharepointFailures?: number;
}

export interface FieldDraft {
  projectId: string;
  input: FullNoteInput;
  photos: FieldPhoto[];
  savedAt: number;
}

// ── Change notifications (UI subscribes) ─────────────────────────────────────
type Listener = () => void;
const listeners = new Set<Listener>();
export function onQueueChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
const notify = () => listeners.forEach((fn) => fn());

// ── Queue ───────────────────────────────────────────────────────────────────
export async function listQueue(): Promise<QueuedNote[]> {
  const all = await tx<QueuedNote[]>(QUEUE, 'readonly', (s) => s.getAll() as IDBRequest<QueuedNote[]>);
  return all.sort((a, b) => a.createdAt - b.createdAt);
}

async function putQueued(q: QueuedNote): Promise<void> {
  await tx(QUEUE, 'readwrite', (s) => s.put(q));
  notify();
}

async function removeQueued(id: string): Promise<void> {
  await tx(QUEUE, 'readwrite', (s) => s.delete(id));
  notify();
}

/** Save a note to the phone and start sending it. */
export async function enqueueNote(projectId: string, projectLabel: string, input: FullNoteInput, photos: FieldPhoto[]): Promise<void> {
  await putQueued({
    id: crypto.randomUUID(),
    projectId,
    projectLabel,
    input,
    photos,
    createdAt: Date.now(),
    status: 'waiting',
    detail: null,
  });
  void processQueue({ retryFailed: true });
}

/** Throw away a queued note's SharePoint originals (the note and small copies stay). */
export async function skipOriginals(id: string): Promise<void> {
  const q = (await listQueue()).find((x) => x.id === id);
  if (!q) return;
  if (q.noteId && q.filingDone) await removeQueued(id);
  else await putQueued({ ...q, photos: q.photos.map((p) => ({ ...p, sharepointDone: true })) });
}

/** Delete a queued note that hasn't reached the server yet. */
export async function discardQueued(id: string): Promise<void> {
  await removeQueued(id);
}

// ── Drafts ──────────────────────────────────────────────────────────────────
export async function loadDraft(projectId: string): Promise<FieldDraft | null> {
  const d = await tx<FieldDraft | undefined>(DRAFTS, 'readonly', (s) => s.get(projectId) as IDBRequest<FieldDraft | undefined>);
  return d ?? null;
}

export async function saveDraft(d: FieldDraft): Promise<void> {
  await tx(DRAFTS, 'readwrite', (s) => s.put(d));
}

export async function clearDraft(projectId: string): Promise<void> {
  await tx(DRAFTS, 'readwrite', (s) => s.delete(projectId));
}

/** Read a picked or captured image into a FieldPhoto (shrinks it now, while the file is at hand). */
export async function toFieldPhoto(file: File): Promise<FieldPhoto> {
  const { blob, width, height } = await shrinkImage(file);
  return { key: crypto.randomUUID(), name: file.name || 'photo.jpg', original: file, small: blob, width, height };
}

// ── Sender ──────────────────────────────────────────────────────────────────
let running: Promise<void> | null = null;

const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Work through the queue (one run at a time). Safe to call as often as you like.
 * retryFailed: also retry items that failed (app open, Retry); the background timer
 * and the online event only push items that are waiting.
 */
export function processQueue(opts?: { retryFailed?: boolean }): Promise<void> {
  if (!running) running = runQueue(opts?.retryFailed ?? false).finally(() => { running = null; });
  return running;
}

async function runQueue(retryFailed: boolean): Promise<void> {
  for (const q of await listQueue()) {
    if (q.status === 'failed' && !retryFailed) continue;
    if (isOffline()) {
      if (q.status !== 'waiting' || q.detail !== 'Waiting for signal') await putQueued({ ...q, status: 'waiting', detail: 'Waiting for signal' });
      continue;
    }
    await sendOne(q);
  }
}

async function sendOne(start: QueuedNote): Promise<void> {
  let q: QueuedNote = { ...start, status: 'sending', detail: 'Saving the note…' };
  const save = async (patch: Partial<QueuedNote>) => { q = { ...q, ...patch }; await putQueued(q); };
  try {
    await save({});

    // 1. The note itself (not filed yet: Claude runs once the photos are up).
    // The queue id doubles as the note id: if a save landed but its reply was lost,
    // the retry finds the note instead of creating a second one.
    if (!q.noteId) {
      try {
        await addFullNote(q.projectId, q.input, false, q.id);
      } catch (e) {
        if (!(await fetchNote(q.id).catch(() => null))) throw e;
      }
      await save({ noteId: q.id });
    }
    const noteId = q.noteId!;

    // 2. Phone-sized photos, so Claude can read them.
    for (let i = 0; i < q.photos.length; i++) {
      const p = q.photos[i];
      if (p.photoId) continue;
      await save({ detail: `Uploading photo ${i + 1} of ${q.photos.length}…` });
      const photoId = await saveNotePhoto({
        projectId: q.projectId,
        noteId,
        storagePath: notePhotoPath(q.projectId, noteId, p.key),
        small: p.small,
        filename: p.name,
        width: p.width,
        height: p.height,
        sortOrder: i,
      });
      await save({ photos: q.photos.map((x, j) => (j === i ? { ...x, photoId } : x)) });
    }

    // 3. Claude files it. A filing error the server recorded (shown on the note with
    //    Retry) counts as done here; a dropped connection is retried.
    if (!q.filingDone) {
      await save({ detail: 'Claude is filing…' });
      const res = await fileNote(noteId, false);
      if (!res.ok) {
        const server = await fetchNote(noteId).catch(() => null);
        if (!server || (server.filingStatus !== 'failed' && server.filingStatus !== 'filed')) throw new Error(res.error ?? 'Filing failed.');
      }
      await save({ filingDone: true });
    }

    // 4. Originals to SharePoint. Doesn't hold up filing; kept for later if it fails.
    const date = q.input.date;
    const base = q.input.title.trim() || q.projectLabel;
    for (let i = 0; i < q.photos.length; i++) {
      const p = q.photos[i];
      if (p.sharepointDone || !p.photoId) continue;
      await save({ detail: `Saving photo ${i + 1} of ${q.photos.length} to SharePoint…` });
      try {
        await saveOriginalToSharePoint(q.projectId, p.photoId, p.original, originalFilename(base, i, p.original, date));
        await save({ photos: q.photos.map((x, j) => (j === i ? { ...x, sharepointDone: true } : x)) });
      } catch (e) {
        if (isOffline()) throw e;
        const failures = (q.sharepointFailures ?? 0) + 1;
        await save({ status: 'failed', sharepointFailures: failures, detail: `Filed, but photos didn't reach SharePoint: ${msg(e)}` });
        return;
      }
    }

    await removeQueued(q.id);
  } catch (e) {
    await save({
      status: isOffline() ? 'waiting' : 'failed',
      detail: isOffline() ? 'Waiting for signal' : msg(e),
    });
  }
}
