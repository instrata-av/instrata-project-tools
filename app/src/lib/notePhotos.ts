// Photos on project notes (Wiki Notes phase 2, spec §9.3–9.4). Each photo has two
// copies: a phone-sized JPEG (≤ 1568 px) in the private note-photos bucket, which
// Claude reads when filing and the wiki shows as a thumbnail, and the original in the
// project's SharePoint Photos folder (project_files), uploaded when there's signal.
// Table: project_note_photos (supabase/migrations/add_field_notes.sql).
import { supabase, isSupabaseConfigured } from './supabase';
import { uploadProjectFile } from './projectFiles';

export const PHOTO_BUCKET = 'note-photos';
const MAX_EDGE = 1568;

export interface NotePhoto {
  id: string;
  noteId: string;
  filename: string | null;
  storagePath: string;
  /** Signed URL of the phone-sized copy (valid ~1 h). */
  thumbUrl: string | null;
  /** SharePoint original, once uploaded. */
  sharepointUrl: string | null;
}

/** Shrink a photo to ≤ 1568 px on the long edge as JPEG (orientation applied). */
export async function shrinkImage(file: Blob): Promise<{ blob: Blob; width: number; height: number }> {
  let source: ImageBitmap | HTMLImageElement;
  try {
    source = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    source = await new Promise<HTMLImageElement>((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That file couldn't be read as a photo.")); };
      img.src = url;
    });
  }
  const w0 = 'naturalWidth' in source ? source.naturalWidth : source.width;
  const h0 = 'naturalHeight' in source ? source.naturalHeight : source.height;
  const scale = Math.min(1, MAX_EDGE / Math.max(w0, h0));
  const width = Math.max(1, Math.round(w0 * scale));
  const height = Math.max(1, Math.round(h0 * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot resize photos.');
  ctx.drawImage(source, 0, 0, width, height);
  if ('close' in source) source.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
  if (!blob) throw new Error('This browser cannot resize photos.');
  return { blob, width, height };
}

/** Where a note's phone-sized photo lives in the bucket. */
export function notePhotoPath(projectId: string, noteId: string, key: string): string {
  return `${projectId}/${noteId}/${key}.jpg`;
}

/**
 * Upload the phone-sized copy and record the photo on the note. Safe to repeat
 * (same storage path): an earlier half-finished attempt is picked up, not duplicated.
 */
export async function saveNotePhoto(args: {
  projectId: string;
  noteId: string;
  storagePath: string;
  small: Blob;
  filename: string;
  width: number;
  height: number;
  sortOrder: number;
}): Promise<string> {
  const { error: upErr } = await supabase.storage
    .from(PHOTO_BUCKET)
    .upload(args.storagePath, args.small, { contentType: 'image/jpeg', upsert: true, cacheControl: '3600' });
  if (upErr) throw new Error(`Photo upload failed: ${upErr.message}`);

  const existing = await supabase.from('project_note_photos').select('id').eq('storage_path', args.storagePath).maybeSingle();
  if (existing.data?.id) return String(existing.data.id);

  const { data, error } = await supabase
    .from('project_note_photos')
    .insert({
      note_id: args.noteId,
      project_id: args.projectId,
      storage_path: args.storagePath,
      filename: args.filename.slice(0, 300),
      width: args.width,
      height: args.height,
      sort_order: args.sortOrder,
    })
    .select('id')
    .single();
  if (error) throw new Error(`Photo didn't save: ${error.message}`);
  return String(data.id);
}

/** A SharePoint-safe, unique file name: "2026-12-16 OAC 12 photo 3 (a1b2c3).jpg". */
export function originalFilename(base: string, index: number, original: Blob & { name?: string }, date: string): string {
  const ext = (original.name?.match(/\.([A-Za-z0-9]{2,5})$/)?.[1] ?? (original.type.split('/')[1] || 'jpg')).toLowerCase();
  const clean = base.replace(/[^A-Za-z0-9 ._-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Field note';
  return `${date} ${clean} photo ${index + 1} (${crypto.randomUUID().slice(0, 6)}).${ext === 'jpeg' ? 'jpg' : ext}`;
}

/** Upload the original to the project's SharePoint Photos folder and link it to the photo row. */
export async function saveOriginalToSharePoint(projectId: string, photoId: string, original: Blob, filename: string): Promise<void> {
  const file = new File([original], filename, { type: original.type || 'image/jpeg' });
  const saved = await uploadProjectFile(projectId, 'photos', file, { docType: 'field_note_photo' });
  const { error } = await supabase.from('project_note_photos').update({ project_file_id: saved.id }).eq('id', photoId);
  if (error) throw new Error(`Photo link didn't save: ${error.message}`);
}

/** Photos for a set of notes, with signed thumbnail URLs and SharePoint links. */
export async function fetchNotePhotos(noteIds: string[]): Promise<NotePhoto[]> {
  if (!isSupabaseConfigured() || noteIds.length === 0) return [];
  const { data, error } = await supabase
    .from('project_note_photos')
    .select('id, note_id, filename, storage_path, sort_order, project_files(sharepoint_web_url)')
    .in('note_id', noteIds)
    .order('sort_order')
    .order('created_at');
  if (error) return []; // not migrated yet, or no access: no photos
  const rows = (data ?? []) as unknown as {
    id: string; note_id: string; filename: string | null; storage_path: string;
    project_files: { sharepoint_web_url: string | null } | null;
  }[];
  if (rows.length === 0) return [];
  const { data: signed } = await supabase.storage.from(PHOTO_BUCKET).createSignedUrls(rows.map((r) => r.storage_path), 3600);
  const urlByPath = new Map((signed ?? []).map((s) => [s.path, s.signedUrl]));
  return rows.map((r) => ({
    id: r.id,
    noteId: r.note_id,
    filename: r.filename,
    storagePath: r.storage_path,
    thumbUrl: urlByPath.get(r.storage_path) ?? null,
    sharepointUrl: r.project_files?.sharepoint_web_url ?? null,
  }));
}
