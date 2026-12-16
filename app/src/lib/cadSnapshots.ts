// Drawings + BoM Scrub v0.2: CAD snapshots and line notes (dw_snapshots,
// dw_line_notes; supabase/migrations/add_drawing_snapshots.sql).
//
// A snapshot is read in the browser (lib/cadSnapshot, in a web worker) and only
// the compact result is stored. The drawing-scrub function compares the latest
// snapshot with live D-Tools. Line notes are keyed by product, never by tag.
import { supabase } from './supabase';
import type { DxfExtract } from './cadSnapshot/dxfReader';
import type { Snapshot } from './cadSnapshot/snapshot';

export interface SnapshotRow {
  id: string;
  setId: string;
  takenAt: string;
  takenByName: string | null;
  source: 'dxf_upload' | 'dwg_upload' | 'sharepoint';
  files: { name: string; size: number; lastModified: number }[];
  stats: Snapshot['stats'];
  /** Present when loaded with data (the latest snapshot). */
  data?: Snapshot;
}

export type NoteCode = 'REP' | 'OFE' | 'BBO' | 'KEEP' | 'NOTE';
export interface LineNoteRow {
  id: string;
  setId: string;
  lineKey: string;
  code: NoteCode;
  reason: 'discontinued' | 'wrong_item' | 'better_fit' | 'other' | null;
  replacesItemKey: string | null;
  note: string | null;
  updatedAt: string;
}

/** 'MANUFACTURER|MODEL', the same key the drawing-scrub function uses (snapshotLog.productKey). */
export const productKey = (manufacturer: string, model: string) =>
  `${manufacturer.trim().replace(/\s+/g, ' ').toUpperCase()}|${model.trim().replace(/\s+/g, ' ').toUpperCase()}`;

type Row = Record<string, unknown>;
const mapSnapshot = (r: Row, names: Map<string, string>): SnapshotRow => ({
  id: r.id as string, setId: r.set_id as string, takenAt: r.taken_at as string,
  takenByName: names.get(r.created_by as string) ?? null,
  source: r.source as SnapshotRow['source'], files: (r.files ?? []) as SnapshotRow['files'],
  stats: (r.stats ?? {}) as Snapshot['stats'], ...(r.data ? { data: r.data as Snapshot } : {}),
});

async function profileNames(ids: string[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  const { data } = await supabase.from('profiles').select('id, full_name, email').in('id', list);
  return new Map((data ?? []).map((p) => [p.id as string, ((p.full_name as string) || (p.email as string) || '').trim()]));
}

/** History (no data), newest first. */
export async function fetchSnapshots(setId: string): Promise<SnapshotRow[]> {
  const { data, error } = await supabase.from('dw_snapshots')
    .select('id, set_id, taken_at, source, files, stats, created_by').eq('set_id', setId).order('taken_at', { ascending: false });
  if (error) throw new Error(`Snapshots: ${error.message}`);
  const names = await profileNames((data ?? []).map((r) => r.created_by as string));
  return (data ?? []).map((r) => mapSnapshot(r as Row, names));
}

export async function fetchSnapshot(id: string): Promise<SnapshotRow> {
  const { data, error } = await supabase.from('dw_snapshots')
    .select('id, set_id, taken_at, source, files, stats, data, created_by').eq('id', id).single();
  if (error) throw new Error(`Snapshot: ${error.message}`);
  const names = await profileNames([data.created_by as string]);
  return mapSnapshot(data as Row, names);
}

export async function saveSnapshot(setId: string, snapshot: Snapshot, file: File): Promise<SnapshotRow> {
  const { data, error } = await supabase.from('dw_snapshots').insert({
    set_id: setId, source: 'dxf_upload',
    files: [{ name: file.name, size: file.size, lastModified: file.lastModified }],
    data: snapshot, stats: snapshot.stats,
  }).select('id, set_id, taken_at, source, files, stats, data, created_by').single();
  if (error) {
    if (error.code === '42501') throw new Error("Couldn't save the snapshot: you don't have edit access to this project's drawings.");
    throw new Error(`Couldn't save the snapshot: ${error.message}`);
  }
  const names = await profileNames([data.created_by as string]);
  return mapSnapshot(data as Row, names);
}

export async function deleteSnapshot(id: string): Promise<void> {
  const { error } = await supabase.from('dw_snapshots').delete().eq('id', id);
  if (error) throw new Error(`Couldn't delete the snapshot: ${error.message}`);
}

const mapNote = (r: Row): LineNoteRow => ({
  id: r.id as string, setId: r.set_id as string, lineKey: r.line_key as string, code: r.code as NoteCode,
  reason: (r.reason ?? null) as LineNoteRow['reason'], replacesItemKey: (r.replaces_item_key ?? null) as string | null,
  note: (r.note ?? null) as string | null, updatedAt: r.updated_at as string,
});

export async function fetchLineNotes(setId: string): Promise<LineNoteRow[]> {
  const { data, error } = await supabase.from('dw_line_notes').select('*').eq('set_id', setId);
  if (error) throw new Error(`Line notes: ${error.message}`);
  return (data ?? []).map((r) => mapNote(r as Row));
}

export async function saveLineNote(setId: string, n: Pick<LineNoteRow, 'lineKey' | 'code' | 'reason' | 'replacesItemKey' | 'note'>): Promise<LineNoteRow> {
  const { data, error } = await supabase.from('dw_line_notes').upsert({
    set_id: setId, line_key: n.lineKey, code: n.code, reason: n.reason, replaces_item_key: n.replacesItemKey,
    note: n.note?.trim() || null, source: 'app',
  }, { onConflict: 'set_id,line_key' }).select('*').single();
  if (error) throw new Error(`Couldn't save the note: ${error.message}`);
  return mapNote(data as Row);
}

export async function deleteLineNote(id: string): Promise<void> {
  const { error } = await supabase.from('dw_line_notes').delete().eq('id', id);
  if (error) throw new Error(`Couldn't delete the note: ${error.message}`);
}

// ── Reading a DXF in a web worker ────────────────────────────────────────────
export type ReadProgress = { bytes: number; total: number };

/** Reads the DXF off the main thread and builds the snapshot (with the diff against `previous`). */
export function readDxfSnapshot(
  file: File,
  previous: { takenAt: string; references: Snapshot['references'] } | null,
  onProgress: (p: ReadProgress) => void,
): Promise<Snapshot> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./cadSnapshot/snapshot.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ type: 'progress'; bytes: number } | { type: 'done'; snapshot: Snapshot } | { type: 'error'; message: string }>) => {
      const m = e.data;
      if (m.type === 'progress') onProgress({ bytes: m.bytes, total: file.size });
      else { worker.terminate(); if (m.type === 'done') resolve(m.snapshot); else reject(new Error(m.message)); }
    };
    worker.onerror = (e) => { worker.terminate(); reject(new Error(e.message || 'The DXF reader stopped unexpectedly.')); };
    worker.postMessage({ file, previous });
  });
}

export type { DxfExtract };
