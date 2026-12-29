/**
 * Auto-Review labor check: device classes on the client.
 *
 * What each product IS for labor quoting (labor_device_classes). The review
 * function classifies new products with Claude; people correct them here
 * (Auto-Review page class picker, Settings → Labor Classes). A correction is
 * saved as source 'human' and Claude never overwrites it.
 *
 * The class list and keys mirror supabase/functions/dtools-review-notes/
 * laborRules.ts and classifyDevices.ts; scripts/verify-labor-check.mts checks
 * that they match.
 */
import { supabase } from '../supabase';

export const LABOR_CLASSES = [
  'display', 'display_mount', 'projector', 'projector_mount', 'projector_screen',
  'speaker_ceiling', 'speaker_pendant', 'speaker_surface',
  'microphone', 'ptz_camera', 'camera',
  'touch_panel', 'tablet_control', 'small_box', 'large_box', 'rack',
  'vc_bar', 'vc_room_kit', 'conferencing_bundle', 'tx_rx_kit',
  'als_transmitter', 'als_antenna', 'als_receiver',
  'accessory', 'cable', 'software', 'no_labor', 'unknown',
] as const;
export type LaborClass = typeof LABOR_CLASSES[number];

/** Short name + the install hours the check expects (per unit), for the picker. */
export const CLASS_INFO: Record<LaborClass, { label: string; hours: string }> = {
  display:             { label: 'Display',             hours: '4 (≤43"), 6 (<85"), 8 (≥85")' },
  display_mount:       { label: 'Display mount',       hours: '2' },
  projector:           { label: 'Projector',           hours: '8 incl. mount' },
  projector_mount:     { label: 'Projector mount',     hours: 'with the projector' },
  projector_screen:    { label: 'Projector screen',    hours: '12+' },
  speaker_ceiling:     { label: 'Ceiling speaker',     hours: '1 each' },
  speaker_pendant:     { label: 'Pendant speaker',     hours: '2 each' },
  speaker_surface:     { label: 'Surface speaker',     hours: '1–2 each' },
  microphone:          { label: 'Microphone',          hours: '1–2' },
  ptz_camera:          { label: 'PTZ camera',          hours: '1–2.5' },
  camera:              { label: 'Camera',              hours: '0.5–1' },
  touch_panel:         { label: 'Touch panel',         hours: '2' },
  tablet_control:      { label: 'Control tablet',      hours: '1' },
  small_box:           { label: 'Small box',           hours: '1' },
  large_box:           { label: 'Large box',           hours: '2' },
  rack:                { label: 'Rack',                hours: '4 (<24RU), 8' },
  vc_bar:              { label: 'VC bar',              hours: '4' },
  vc_room_kit:         { label: 'VC room kit',         hours: '4–8' },
  conferencing_bundle: { label: 'Conferencing bundle', hours: '6+' },
  tx_rx_kit:           { label: 'Tx/Rx kit',           hours: '2 per kit' },
  als_transmitter:     { label: 'ALS transmitter',     hours: '1' },
  als_antenna:         { label: 'ALS antenna',         hours: '0.5–1' },
  als_receiver:        { label: 'ALS receiver',        hours: '0.1–0.25' },
  accessory:           { label: 'Accessory',           hours: 'none' },
  cable:               { label: 'Cable',               hours: 'none' },
  software:            { label: 'Software',            hours: 'none' },
  no_labor:            { label: 'No labor',            hours: 'none' },
  unknown:             { label: 'Unknown',             hours: 'not checked' },
};

/** Same keys as the function: normalizeVendor(manufacturer) | matchKey(model). */
export const manufacturerKey = (s: string) => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
export const modelKey = (s: string) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

export interface LaborClassRow {
  manufacturer_key: string;
  model_key: string;
  manufacturer: string;
  model: string;
  description: string | null;
  labor_class: LaborClass;
  display_size_in: number | null;
  rack_ru: number | null;
  units_per_item: number;
  smart: boolean;
  signals: string[];
  source: 'rule' | 'ai' | 'human';
  reason: string | null;
  model_used: string | null;
  classified_at: string;
  corrected_by_name: string | null;
  corrected_at: string | null;
}

export interface LaborClassPatch {
  labor_class: LaborClass;
  display_size_in?: number | null;
  rack_ru?: number | null;
  units_per_item?: number;
}

/** Save a person's class for a product (admins; RLS enforces it). The next review uses it. */
export async function saveLaborClass(manufacturer: string, model: string, patch: LaborClassPatch): Promise<void> {
  const { error } = await supabase.from('labor_device_classes').upsert({
    manufacturer_key: manufacturerKey(manufacturer),
    model_key: modelKey(model),
    manufacturer,
    model,
    labor_class: patch.labor_class,
    display_size_in: patch.labor_class === 'display' ? patch.display_size_in ?? null : null,
    rack_ru: patch.labor_class === 'rack' ? patch.rack_ru ?? null : null,
    units_per_item: Math.max(1, Math.round(patch.units_per_item ?? 1)),
    source: 'human',
    reason: 'Set by a reviewer',
  }, { onConflict: 'manufacturer_key,model_key' });
  if (error) throw new Error(error.message);
}

/** Classes for Settings → Labor Classes, newest first. */
export async function fetchLaborClasses(opts: { source?: 'rule' | 'ai' | 'human' | 'all'; search?: string; limit?: number } = {}): Promise<LaborClassRow[]> {
  let q = supabase.from('labor_device_classes')
    .select('manufacturer_key, model_key, manufacturer, model, description, labor_class, display_size_in, rack_ru, units_per_item, smart, signals, source, reason, model_used, classified_at, corrected_by_name, corrected_at')
    .order('updated_at', { ascending: false })
    .limit(opts.limit ?? 300);
  if (opts.source && opts.source !== 'all') q = q.eq('source', opts.source);
  const s = (opts.search ?? '').trim();
  if (s) q = q.or(`manufacturer.ilike.%${s.replace(/[%,()]/g, ' ')}%,model.ilike.%${s.replace(/[%,()]/g, ' ')}%`);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return ((data ?? []) as LaborClassRow[]).map((r) => ({ ...r, display_size_in: r.display_size_in === null ? null : Number(r.display_size_in) }));
}
