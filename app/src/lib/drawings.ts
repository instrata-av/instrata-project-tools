// Drawings + BoM Scrub — client data layer for the drawing log (dw_ tables,
// supabase/migrations/add_drawings_log.sql). Spec: Product Spec/drawings-bom-scrub-spec.md.
//
// Reads and writes go straight to the RLS-protected tables: everyone signed in
// reads; project members and the project's post-sales engineer write
// (dw_can_edit). Scrub runs and decisions are written only by the drawing-scrub
// edge function (see drawingScrub.ts).
//
// Never links to project_bom_items: it's rebuilt on every D-Tools sync.
// Drawing items carry their catalog product and manufacturer/model instead.
import { supabase, isSupabaseConfigured } from './supabase';

// ── Vocabulary ────────────────────────────────────────────────────────────────
export type SetStatus = 'setup' | 'in_progress' | 'scrub_sent' | 'final';
export type LocationStatus = 'pending' | 'verified' | 'excluded';
/** Role of one level of a D-Tools location path in the setup wizard. */
export type SegmentRole = 'building' | 'room' | 'inside' | 'ignore';
export type SheetType = 'cover' | 'schedule' | 'plan' | 'rcp' | 'elevation' | 'rack' | 'schematic' | 'detail' | 'other';
export type WorkStatus = 'not_started' | 'in_progress' | 'done';
export type RefKind = 'equipment' | 'premade_cable' | 'adapter' | 'misc';
export type RoomSheetRole = 'plan' | 'rcp' | 'schematic' | 'elevation' | 'rack';
export type ScrubCode = 'VAL' | 'ADD' | 'REP' | 'REM' | 'QTY' | 'OFE' | 'MISC' | 'BBO';
export type ReplaceReason = 'discontinued' | 'wrong_item' | 'better_fit' | 'other';
export type CatalogStatus = 'current' | 'discontinued' | 'not_in_catalog';
export type LineMark = 'not_drawn_keep' | 'confirm_rem' | 'include';

export const SHEET_TYPES: { key: SheetType; label: string }[] = [
  { key: 'cover', label: 'Cover / legend' },
  { key: 'schedule', label: 'Schedule' },
  { key: 'plan', label: 'Plan' },
  { key: 'rcp', label: 'RCP' },
  { key: 'elevation', label: 'Elevation' },
  { key: 'rack', label: 'Rack' },
  { key: 'schematic', label: 'Schematic' },
  { key: 'detail', label: 'Detail' },
  { key: 'other', label: 'Other' },
];
export const WORK_STATUS: { key: WorkStatus; label: string; dot: string }[] = [
  { key: 'not_started', label: 'Not started', dot: 'bg-slate-300' },
  { key: 'in_progress', label: 'In progress', dot: 'bg-amber-400' },
  { key: 'done', label: 'Done', dot: 'bg-green-500' },
];
export const REF_KINDS: { key: RefKind; label: string }[] = [
  { key: 'equipment', label: 'Equipment' },
  { key: 'premade_cable', label: 'Pre-made cable' },
  { key: 'adapter', label: 'Adapter' },
  { key: 'misc', label: 'Misc material' },
];
export const ROOM_SHEET_ROLES: { key: RoomSheetRole; label: string }[] = [
  { key: 'plan', label: 'Plan' },
  { key: 'rcp', label: 'RCP' },
  { key: 'schematic', label: 'Schematic' },
  { key: 'elevation', label: 'Elevation' },
  { key: 'rack', label: 'Rack' },
];
export const REPLACE_REASONS: { key: ReplaceReason; label: string }[] = [
  { key: 'discontinued', label: 'Discontinued' },
  { key: 'wrong_item', label: 'Wrong item' },
  { key: 'better_fit', label: 'Better fit' },
  { key: 'other', label: 'Other' },
];

// ── Records (camelCase mirrors of the dw_ tables) ─────────────────────────────
interface Stamped { id: string; projectId: string; createdAt: string; createdBy: string | null; updatedAt: string; updatedBy: string | null }

/** Setup wizard state kept on the set (dw_sets.setup). */
export interface SetupState {
  step?: number;
  /** Misc allocations by `${location}||${key}`: ✓ into a typical, or ✗. */
  misc?: Record<string, { status: 'verified' | 'excluded'; typicalId: string | null }>;
}
export interface DrawingSet extends Stamped {
  name: string; status: SetStatus; notes: string | null; setup: SetupState | null; generatedAt: string | null;
  /** v0.2: the engineer marked the set complete (undrawn D-Tools lines become REM). */
  completeAt: string | null; completeBy: string | null;
}
export interface Sheet extends Stamped {
  setId: string; number: string; title: string; sheetType: SheetType; sortOrder: number;
  workStatus: WorkStatus; doneBy: string | null; doneAt: string | null;
}
export interface Revision extends Stamped {
  setId: string; revLabel: string; revDate: string | null; description: string; issuedFor: string | null; sortOrder: number;
}
export interface RevisionSheet extends Stamped { revisionId: string; sheetId: string }
export interface Typical extends Stamped {
  setId: string; code: string; name: string; isSingle: boolean; notes: string | null; sortOrder: number;
  /** D-Tools "Typical of N"; when set it is the typical's room count. */
  roomCount: number | null; dtoolsLocation: string | null; building: string | null;
  /** The D-Tools location is a new path (not in D-Tools yet), for the Phase 2 push. */
  dtoolsIsNew: boolean;
}
export interface Room extends Stamped {
  setId: string; building: string | null; roomNumber: string | null; roomName: string; typicalId: string | null;
  dtoolsLocation: string | null; wikiRoomId: string | null; remarks: string | null; sortOrder: number;
}
export interface RoomSheet extends Stamped { roomId: string; sheetId: string; role: RoomSheetRole; detailNumber: string | null }
export interface Ref extends Stamped {
  setId: string; kind: RefKind; tag: string | null; description: string; deviceLabel: string | null;
  locationNote: string | null; remarks: string | null; sortOrder: number;
  /** Instances to place, from the BoM line it was generated from. */
  targetCount: number | null;
  /** Misc group pulled from a D-Tools room's misc line (its allocation). */
  allocLocation: string | null; allocKey: string | null; allocQty: number | null; allocAmount: number | null;
}
export interface RefItem extends Stamped {
  refId: string; catalogProductId: string | null; manufacturer: string; model: string; description: string; role: string | null;
  qtyPerInstance: number; unitCost: number | null; length: string | null; isOfe: boolean; byOthers: boolean;
  scrubCode: ScrubCode | null; replacesItemKey: string | null; replacesReason: ReplaceReason | null; keepNote: string | null;
  validatedBy: string | null; validatedAt: string | null; catalogStatus: CatalogStatus | null; notes: string | null; sortOrder: number;
}
export interface Placement extends Stamped { refId: string; typicalId: string | null; roomId: string | null; count: number; notes: string | null }
export interface PlacementSheet extends Stamped { placementId: string; sheetId: string }
export interface LineMarkRow extends Stamped { setId: string; manufacturer: string; model: string; mark: LineMark; note: string | null; location: string | null }
/** Setup wizard: one D-Tools location and the drawing location (typical) it maps to. */
export interface LocationMapRow extends Stamped {
  setId: string; dtoolsLocation: string; segmentRoles: SegmentRole[]; status: LocationStatus; typicalId: string | null; note: string | null;
}

export interface DrawingSetData {
  sheets: Sheet[];
  revisions: Revision[];
  revisionSheets: RevisionSheet[];
  typicals: Typical[];
  rooms: Room[];
  roomSheets: RoomSheet[];
  refs: Ref[];
  items: RefItem[];
  placements: Placement[];
  placementSheets: PlacementSheet[];
  marks: LineMarkRow[];
  locationMap: LocationMapRow[];
}

export const emptySetData = (): DrawingSetData => ({
  sheets: [], revisions: [], revisionSheets: [], typicals: [], rooms: [], roomSheets: [],
  refs: [], items: [], placements: [], placementSheets: [], marks: [], locationMap: [],
});

// ── snake ↔ camel ─────────────────────────────────────────────────────────────
type Row = Record<string, unknown>;
const toCamelKey = (k: string) => k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const toSnakeKey = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const NUMERIC = new Set(['qtyPerInstance', 'count', 'unitCost', 'targetCount', 'allocQty', 'allocAmount', 'roomCount']);
function camel<T>(row: Row): T {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    const ck = toCamelKey(k);
    out[ck] = NUMERIC.has(ck) && v !== null ? Number(v) : v;
  }
  return out as T;
}
function snake(patch: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (['id', 'projectId', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'].includes(k)) continue; // server-owned
    out[toSnakeKey(k)] = v;
  }
  return out;
}

export type DwTable =
  | 'dw_sets' | 'dw_sheets' | 'dw_revisions' | 'dw_revision_sheets' | 'dw_typicals' | 'dw_rooms'
  | 'dw_room_sheets' | 'dw_refs' | 'dw_ref_items' | 'dw_placements' | 'dw_placement_sheets' | 'dw_dtools_line_marks'
  | 'dw_location_map';

function fail(what: string, error: { message: string; code?: string }): never {
  if (error.code === '23505') throw new Error(`${what}: that already exists in this set.`);
  if (error.code === '42501') throw new Error(`${what}: you don't have edit access to this project's drawing log.`);
  throw new Error(`${what}: ${error.message}`);
}

export async function dwInsert<T>(table: DwTable, rows: Row | Row[]): Promise<T[]> {
  const list = (Array.isArray(rows) ? rows : [rows]).map(snake);
  if (list.length === 0) return [];
  const { data, error } = await supabase.from(table).insert(list).select('*');
  if (error) fail('Save failed', error);
  return (data ?? []).map((r) => camel<T>(r as Row));
}

export async function dwUpdate<T>(table: DwTable, id: string, patch: Row): Promise<T> {
  const { data, error } = await supabase.from(table).update(snake(patch)).eq('id', id).select('*').single();
  if (error) fail('Save failed', error);
  return camel<T>(data as Row);
}

export async function dwDelete(table: DwTable, ids: string | string[]): Promise<void> {
  const list = Array.isArray(ids) ? ids : [ids];
  if (list.length === 0) return;
  const { error } = await supabase.from(table).delete().in('id', list);
  if (error) fail('Delete failed', error);
}

// ── Sets ──────────────────────────────────────────────────────────────────────
export async function fetchSets(projectId: string): Promise<DrawingSet[]> {
  if (!isSupabaseConfigured()) return [];
  const { data, error } = await supabase.from('dw_sets').select('*').eq('project_id', projectId).order('created_at');
  if (error) throw new Error(`Failed to load drawing sets: ${error.message}`);
  return (data ?? []).map((r) => camel<DrawingSet>(r as Row));
}

/** A new set (v0.2): its drawing comes from CAD snapshots, so there's no setup wizard. */
export async function createSet(projectId: string, name: string): Promise<DrawingSet> {
  const { data, error } = await supabase.from('dw_sets').insert({ project_id: projectId, name: name.trim(), status: 'in_progress' }).select('*').single();
  if (error) fail('Could not create the drawing set', error);
  return camel<DrawingSet>(data as Row);
}

/** Everything in one set, in parallel queries (link tables by parent id). */
export async function loadDrawingSet(setId: string): Promise<DrawingSetData> {
  const bySet = async <T,>(table: DwTable, order = 'sort_order') => {
    const { data, error } = await supabase.from(table).select('*').eq('set_id', setId).order(order);
    if (error) throw new Error(`${table}: ${error.message}`);
    return (data ?? []).map((r) => camel<T>(r as Row));
  };
  const byParent = async <T,>(table: DwTable, col: string, ids: string[]) => {
    if (ids.length === 0) return [] as T[];
    const out: T[] = [];
    for (let i = 0; i < ids.length; i += 150) {
      const { data, error } = await supabase.from(table).select('*').in(col, ids.slice(i, i + 150));
      if (error) throw new Error(`${table}: ${error.message}`);
      out.push(...(data ?? []).map((r) => camel<T>(r as Row)));
    }
    return out;
  };
  const [sheets, revisions, typicals, rooms, refs, marks, locationMap] = await Promise.all([
    bySet<Sheet>('dw_sheets'),
    bySet<Revision>('dw_revisions'),
    bySet<Typical>('dw_typicals'),
    bySet<Room>('dw_rooms'),
    bySet<Ref>('dw_refs'),
    bySet<LineMarkRow>('dw_dtools_line_marks', 'created_at'),
    bySet<LocationMapRow>('dw_location_map', 'dtools_location'),
  ]);
  const [revisionSheets, roomSheets, items, placements] = await Promise.all([
    byParent<RevisionSheet>('dw_revision_sheets', 'revision_id', revisions.map((r) => r.id)),
    byParent<RoomSheet>('dw_room_sheets', 'room_id', rooms.map((r) => r.id)),
    byParent<RefItem>('dw_ref_items', 'ref_id', refs.map((r) => r.id)),
    byParent<Placement>('dw_placements', 'ref_id', refs.map((r) => r.id)),
  ]);
  const placementSheets = await byParent<PlacementSheet>('dw_placement_sheets', 'placement_id', placements.map((p) => p.id));
  items.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
  return { sheets, revisions, revisionSheets, typicals, rooms, roomSheets, refs, items, placements, placementSheets, marks, locationMap };
}

// ── Permissions (the same SQL helpers RLS and the function use) ──────────────
export interface DrawingPermissions { canEdit: boolean; canSend: boolean; canReview: boolean }

export async function fetchPermissions(projectId: string): Promise<DrawingPermissions> {
  if (!isSupabaseConfigured()) return { canEdit: true, canSend: true, canReview: true };
  const call = async (fn: string) => {
    const { data, error } = await supabase.rpc(fn, { _project_id: projectId });
    if (error) { console.warn(`[drawings] ${fn}:`, error.message); return false; }
    return data === true;
  };
  const [canEdit, canSend, canReview] = await Promise.all([call('dw_can_edit'), call('dw_can_send'), call('dw_can_review')]);
  return { canEdit, canSend, canReview };
}

// ── Catalog search (search_catalog RPC + the discontinued flag by id) ────────
export interface CatalogHit {
  id: string;
  manufacturer: string;
  modelNumber: string;
  partNumber: string | null;
  description: string;
  discontinued: boolean;
  cost: number | null;
}

export async function searchCatalogProducts(term: string, limit = 20): Promise<CatalogHit[]> {
  const t = term.trim();
  if (!t || !isSupabaseConfigured()) return [];
  const { data, error } = await supabase.rpc('search_catalog', { search_term: t, page_from: 0, page_to: limit - 1 });
  if (error) throw new Error(`Catalog search failed: ${error.message}`);
  const rows = (data ?? []) as { id: string; manufacturer: string; model_number: string; part_number: string | null; description: string; cost: number | null }[];
  const disc = await discontinuedIds(rows.map((r) => r.id));
  return rows.map((r) => ({
    id: r.id, manufacturer: r.manufacturer, modelNumber: r.model_number, partNumber: r.part_number,
    description: r.description ?? '', discontinued: disc.has(r.id), cost: r.cost === null ? null : Number(r.cost),
  }));
}

const normVendor = (s: string) => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Catalog products for typed or pasted manufacturer/model pairs, through the
 * catalog_match RPC (model, part number or short description, any case). A
 * same-manufacturer match wins; returns one hit (or null) per input pair.
 */
export async function matchCatalog(pairs: { manufacturer: string; model: string }[]): Promise<(CatalogHit | null)[]> {
  const keys = [...new Set(pairs.map((p) => p.model.trim().toUpperCase()).filter(Boolean))];
  if (keys.length === 0 || !isSupabaseConfigured()) return pairs.map(() => null);
  type M = { id: string; manufacturer: string; model_number: string; part_number: string | null; aliases: string | null; description: string | null; cost: number | null };
  const found: M[] = [];
  for (let i = 0; i < keys.length; i += 200) {
    const { data, error } = await supabase.rpc('catalog_match', { keys: keys.slice(i, i + 200) });
    if (error) throw new Error(`Catalog match failed: ${error.message}`);
    found.push(...((data ?? []) as M[]));
  }
  const disc = await discontinuedIds([...new Set(found.map((f) => f.id))]);
  const up = (s: string | null | undefined) => String(s ?? '').trim().toUpperCase();
  return pairs.map(({ manufacturer, model }) => {
    const k = up(model);
    if (!k) return null;
    let c = found.filter((f) => up(f.model_number) === k);
    if (c.length === 0) c = found.filter((f) => up(f.part_number) === k);
    const sameMfr = (f: M) => normVendor(f.manufacturer) === normVendor(manufacturer) ||
      (f.aliases ?? '').split(';').some((a) => normVendor(a) === normVendor(manufacturer));
    if (c.length === 0) c = found.filter((f) => up(f.description) === k && sameMfr(f));
    const pick = c.find(sameMfr) ?? (manufacturer.trim() ? undefined : c[0]) ?? (c.length === 1 ? c[0] : undefined);
    return pick ? {
      id: pick.id, manufacturer: pick.manufacturer, modelNumber: pick.model_number, partNumber: pick.part_number,
      description: pick.description ?? '', discontinued: disc.has(pick.id), cost: pick.cost === null ? null : Number(pick.cost),
    } : null;
  });
}

/** The ids among these that the catalog marks discontinued. */
export async function discontinuedIds(ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await supabase.from('product_catalog').select('id').in('id', ids.slice(i, i + 150)).eq('discontinued', true);
    if (error) throw new Error(`Catalog lookup failed: ${error.message}`);
    for (const r of data ?? []) out.add((r as { id: string }).id);
  }
  return out;
}

// ── Keys and quantities ───────────────────────────────────────────────────────
const upperKey = (s: string | null | undefined) => String(s ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
/** 'MANUFACTURER|MODEL', as stored in replaces_item_key and used by line marks. */
export const itemKey = (manufacturer: string | null | undefined, model: string | null | undefined) =>
  `${upperKey(manufacturer)}|${upperKey(model)}`;
export const splitItemKey = (key: string) => {
  const [manufacturer, ...rest] = key.split('|');
  return { manufacturer, model: rest.join('|') };
};

/** Rooms per typical id. */
export function roomsByTypical(rooms: Room[]): Map<string, Room[]> {
  const m = new Map<string, Room[]>();
  for (const r of rooms) if (r.typicalId) m.set(r.typicalId, [...(m.get(r.typicalId) ?? []), r]);
  return m;
}

/** Room count of each typical: its D-Tools "Typical of N" when set, else its assigned rooms (same as compare.ts). */
export function typicalCounter(data: Pick<DrawingSetData, 'typicals' | 'rooms'>): (typicalId: string | null) => number {
  const byTypical = roomsByTypical(data.rooms);
  const byId = new Map(data.typicals.map((t) => [t.id, t]));
  return (id) => {
    const t = id ? byId.get(id) : undefined;
    if (t?.roomCount && t.roomCount > 0) return t.roomCount;
    return byTypical.get(id ?? '')?.length ?? 0;
  };
}

/** Instances a placement stands for: count × (typical's rooms, or 1 for a room). */
export const placementInstances = (p: Placement, count: (id: string | null) => number) =>
  p.count * (p.roomId ? 1 : count(p.typicalId));

/** Drawing quantity of one item: Σ qty_per_instance × placement instances. Same as compare.ts. */
export function drawingQty(item: RefItem, placements: Placement[], count: (id: string | null) => number): number {
  let q = 0;
  for (const p of placements) if (p.refId === item.refId) q += item.qtyPerInstance * placementInstances(p, count);
  return Math.round(q * 1000) / 1000;
}

/** Placed instances of a reference, and how many of its target are still unplaced. */
export function refProgress(ref: Ref, placements: Placement[], count: (id: string | null) => number) {
  const placed = placements.filter((p) => p.refId === ref.id).reduce((s, p) => s + placementInstances(p, count), 0);
  const target = ref.targetCount ?? 0;
  return { placed: Math.round(placed * 1000) / 1000, target, unplaced: Math.max(0, Math.round((target - placed) * 1000) / 1000) };
}

/** Label for where a placement is: "FPMMR · Medium Meeting Room ×5" or the room. */
export function placementLabel(p: Placement, data: DrawingSetData, count: (id: string | null) => number): string {
  if (p.typicalId) {
    const t = data.typicals.find((x) => x.id === p.typicalId);
    return `${t?.code ?? '?'}${t?.name ? ` · ${t.name}` : ''} ×${count(p.typicalId)}`;
  }
  const r = data.rooms.find((x) => x.id === p.roomId);
  return `${r?.roomNumber ? `${r.roomNumber} ` : ''}${r?.roomName ?? '?'}`.trim();
}

/** "MR1 ×12" / "1-1.601" summaries of a reference's placements. */
export function placementSummary(refId: string, data: DrawingSetData, count: (id: string | null) => number): string[] {
  const out: string[] = [];
  for (const p of data.placements) {
    if (p.refId !== refId) continue;
    if (p.typicalId) {
      const t = data.typicals.find((x) => x.id === p.typicalId);
      out.push(`${t?.code ?? '?'} ×${count(p.typicalId)}${p.count !== 1 ? ` (${p.count} each)` : ''}`);
    } else {
      const r = data.rooms.find((x) => x.id === p.roomId);
      out.push(`${r?.roomNumber || r?.roomName || '?'}${p.count !== 1 ? ` ×${p.count}` : ''}`);
    }
  }
  return out;
}

/**
 * A D-Tools location FullName, e.g. "Final Pack\Medium Meeting Room (Typical of 5)"
 * or "Building > Floor > Room": building = first segment, name = last segment
 * without the "(Typical of N)" suffix, count = N (null when absent).
 */
export function parseDtoolsLocation(full: string): { building: string | null; name: string; count: number | null } {
  const parts = full.split(/\\|>/).map((p) => p.trim()).filter(Boolean);
  const last = parts.at(-1) ?? full.trim();
  const m = /^(.*?)\s*\(typical\s+of\s+(\d+)\)\s*$/i.exec(last);
  return {
    building: parts.length > 1 ? parts[0] : null,
    name: (m ? m[1] : last).trim() || last,
    count: m ? parseInt(m[2], 10) : null,
  };
}

/** Short code from building + name: "Final Pack" + "Medium Meeting Room" → "FP-MMR"; unique within `taken`. */
export function typicalCode(building: string | null, name: string, taken: Set<string>): string {
  const initials = (s: string) => (s.match(/[A-Za-z0-9]+/g) ?? []).map((w) => (/^\d+$/.test(w) ? w : w[0])).join('').toUpperCase();
  const base = [building ? initials(building) : '', initials(name)].filter(Boolean).join('-').slice(0, 16) || 'T';
  let code = base;
  for (let i = 2; taken.has(code.toUpperCase()); i++) code = `${base}${i}`;
  taken.add(code.toUpperCase());
  return code;
}

/** Suggested reference tag prefix from a product description (editable in the BoM modal). */
export function suggestTagPrefix(manufacturer: string, model: string, description: string): string {
  const t = `${manufacturer} ${model} ${description}`.toLowerCase();
  const rules: [RegExp, string][] = [
    // Products whose description mentions their accessories go first ("Room Bar … Screen Mount").
    [/room bar|video bar|room kit|\bcodec\b|webex (room|board|desk)/, 'VB'],
    [/\bmount|bracket\b/, 'MNT'],
    [/display|monitor|\btv\b|flat panel|signage|\bqm\d|\bpanel\b.*\binch|\d{2}"/, 'TV'],
    [/speaker|loudspeaker|subwoofer|\bac-c\d/, 'SP'],
    [/micro?phone|\bmic\b|mxa/, 'CM'],
    [/camera|\bptz\b/, 'CC'],
    [/amplifier|\bamp\b/, 'AMP'],
    [/projector/, 'PJ'],
    [/projection screen|\bscreen\b/, 'PS'],
    [/touch ?panel|touchscreen|controller/, 'TP'],
    [/\brack\b|enclosure/, 'RK'],
    [/receiver|\brx\b/, 'RX'],
    [/transmitter|wall ?plate|\btx\b/, 'TX'],
    [/switch|router|\bpoe\b/, 'NS'],
    [/\bdsp\b|processor|tesira|core\b/, 'DSP'],
    [/media player|brightsign|player/, 'MP'],
    [/cable|adapter|hdmi|usb/, 'C'],
  ];
  for (const [re, prefix] of rules) if (re.test(t)) return prefix;
  return (manufacturer.match(/[A-Za-z]/g) ?? ['R']).slice(0, 2).join('').toUpperCase() || 'REF';
}

/** Next free tag for a prefix (SP1, SP2… after the highest SPn in use). */
export function nextTag(prefix: string, taken: Set<string>): string {
  const p = prefix.trim().toUpperCase() || 'REF';
  let max = 0;
  for (const t of taken) {
    const m = new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)$`, 'i').exec(t);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  const tag = `${p}${max + 1}`;
  taken.add(tag.toUpperCase());
  return tag;
}

/** Sheet numbers a reference appears on (through its placements). */
export function refSheets(refId: string, data: DrawingSetData): string[] {
  const placementIds = new Set(data.placements.filter((p) => p.refId === refId).map((p) => p.id));
  const sheetIds = new Set(data.placementSheets.filter((ps) => placementIds.has(ps.placementId)).map((ps) => ps.sheetId));
  return data.sheets.filter((s) => sheetIds.has(s.id)).map((s) => s.number);
}

export const natSort = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

// ── Paste from Excel ──────────────────────────────────────────────────────────
/** Tab-separated rows from a clipboard paste; drops empty rows. Handles quoted cells with newlines. */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/\r\n?/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === '\t') { row.push(cell.trim()); cell = ''; }
    else if (c === '\n') { row.push(cell.trim()); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  row.push(cell.trim());
  rows.push(row);
  return rows.filter((r) => r.some((c) => c !== ''));
}

/** Drop a header row when its first cells look like column titles. */
export function dropHeader(rows: string[][], words: RegExp): string[][] {
  return rows.length && words.test(rows[0].join(' ')) ? rows.slice(1) : rows;
}

/** Guess a sheet type from its title (LEGO naming: "Equipment Plan, Reflected Ceiling…"). */
export function guessSheetType(number: string, title: string): SheetType {
  const t = `${title}`.toLowerCase();
  if (/reflected ceiling|\brcp\b/.test(t)) return 'rcp';
  if (/elevation/.test(t)) return 'elevation';
  if (/\brack/.test(t)) return 'rack';
  if (/schematic|riser|signal flow|block diagram|one.?line/.test(t)) return 'schematic';
  if (/schedule|index/.test(t)) return 'schedule';
  if (/cover|legend|symbol|general notes|abbreviation/.test(t)) return 'cover';
  if (/detail/.test(t)) return 'detail';
  if (/plan/.test(t)) return 'plan';
  if (/00\d$/i.test(number.trim())) return 'cover';
  return 'other';
}

/** "01 - AV115" → { detailNumber: '01', sheetNumber: 'AV115' }; "AV115" → no detail. */
export function parseSheetRef(ref: string): { detailNumber: string | null; sheetNumber: string } | null {
  const s = ref.trim();
  if (!s) return null;
  const m = /^(\S+)\s*-\s*(\S+)$/.exec(s);
  return m ? { detailNumber: m[1], sheetNumber: m[2] } : { detailNumber: null, sheetNumber: s };
}

export const formatSheetRef = (detailNumber: string | null, sheetNumber: string) =>
  detailNumber ? `${detailNumber} - ${sheetNumber}` : sheetNumber;
