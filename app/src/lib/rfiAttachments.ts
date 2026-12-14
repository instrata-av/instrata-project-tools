// RFI image attachments: private `rfi-attachments` bucket, path
// `{projectId}/{uuid}.{ext}`, listed in the rfis.attachments jsonb column.
//
// Images are normalized in the browser before upload: downscaled so the long
// side is at most MAX_SIDE px and re-encoded as JPEG (PNG stays PNG so
// screenshots keep crisp text). That keeps phone photos small (storage and
// egress) and guarantees a format pdf-lib can embed — it only takes PNG/JPEG,
// so WebP/GIF/BMP and friends are converted here once.

import { supabase, isSupabaseConfigured } from './supabase';
import type { RFIAttachment } from '../types';

export const RFI_BUCKET = 'rfi-attachments';
const MAX_SIDE = 2000;
const JPEG_QUALITY = 0.85;
export const MAX_RFI_IMAGES = 10;

export interface PreparedImage {
  blob: Blob;
  fileName: string;
  mimeType: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
}

function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This file could not be read as an image.')); };
    img.src = url;
  });
}

/** Downscale + re-encode one image file for upload. */
export async function prepareImage(file: File): Promise<PreparedImage> {
  const img = await loadImage(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));
  const keepPng = file.type === 'image/png';
  const mimeType = keepPng ? 'image/png' : 'image/jpeg';

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Image processing is not available in this browser.');
  if (!keepPng) {
    // JPEG has no alpha: flatten transparent areas onto white, not black.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(img, 0, 0, width, height);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, mimeType, JPEG_QUALITY));
  if (!blob) throw new Error('Image could not be encoded.');

  const base = file.name.replace(/\.[^.]+$/, '') || 'image';
  return { blob, fileName: `${base}.${keepPng ? 'png' : 'jpg'}`, mimeType, width, height };
}

/** Upload a prepared image; returns the attachment record (rfiId filled by caller). */
export async function uploadRfiImage(projectId: string, img: PreparedImage): Promise<Omit<RFIAttachment, 'rfiId'>> {
  if (!isSupabaseConfigured()) throw new Error('Supabase is not configured');
  const id = crypto.randomUUID();
  const filePath = `${projectId}/${id}.${img.mimeType === 'image/png' ? 'png' : 'jpg'}`;
  const { error } = await supabase.storage.from(RFI_BUCKET).upload(filePath, img.blob, {
    contentType: img.mimeType,
    cacheControl: '3600',
    upsert: false,
  });
  if (error) throw new Error(`Image upload failed: ${error.message}`);
  return { id, filePath, fileName: img.fileName, mimeType: img.mimeType, width: img.width, height: img.height };
}

export async function deleteRfiImages(paths: string[]): Promise<void> {
  if (!paths.length || !isSupabaseConfigured()) return;
  const { error } = await supabase.storage.from(RFI_BUCKET).remove(paths);
  if (error) console.error(`RFI image delete failed: ${error.message}`);
}

/** Short-lived URLs for showing thumbnails in the app (bucket is private). */
export async function signRfiImageUrls(paths: string[]): Promise<Record<string, string>> {
  if (!paths.length || !isSupabaseConfigured()) return {};
  const { data, error } = await supabase.storage.from(RFI_BUCKET).createSignedUrls(paths, 3600);
  if (error) {
    console.error(`RFI image URL signing failed: ${error.message}`);
    return {};
  }
  const out: Record<string, string> = {};
  for (const d of data ?? []) if (d.path && d.signedUrl) out[d.path] = d.signedUrl;
  return out;
}

export async function downloadRfiImage(path: string): Promise<Uint8Array> {
  const { data, error } = await supabase.storage.from(RFI_BUCKET).download(path);
  if (error) throw new Error(`Image download failed: ${error.message}`);
  return new Uint8Array(await data.arrayBuffer());
}
