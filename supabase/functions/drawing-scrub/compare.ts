// Drawings + BoM Scrub: the comparison (spec §6.2). Pure: no I/O, no Deno APIs,
// so the edge function and a Node fixture script can both run it.
//
// Input: the live D-Tools project lines, the catalog rows they and the drawing
// items match (with `discontinued`), and the drawing log for one set.
// Output: one ScrubLine per product (and side), classified Changed / Pending /
// Validated / Not drawn kept (excluded), plus what the BoM lines modal needs
// (excluded lines, labor summary, misc allocations, D-Tools locations).
//
// Rules, in short:
//   * Products are joined by catalog product id, or by manufacturer + model when
//     a product isn't in the catalog. Matching follows Auto-Review's catalog
//     check (model, then part number, then description for the same manufacturer).
//   * Totals are compared at project level (D-4). A per-location breakdown is
//     added only when every placement maps to a D-Tools location.
//   * Drawing qty = Σ qty_per_instance × placement.count × (rooms of the typical, or 1).
//     A typical's room count is its D-Tools "Typical of N" count when set,
//     otherwise the rooms assigned to it.
//   * A D-Tools line missing from the drawings (supplied or OFE) stays Pending
//     while any sheet is not done, unless the engineer confirmed the removal.
//   * Excluded from the comparison: labor (summarized), S&H and Technical Services
//     (by rule, unless marked 'include'), and lines marked "keep, not drawn".
//   * A misc group pulled from a D-Tools room's misc line claims that allocation;
//     its itemized products are totalled against the allocation in $ instead of
//     being compared one by one.
//   * Every drawing item must be validated by the engineer before its line can be
//     Validated or Changed.
//   * Setup wizard (round 3): dw_location_map folds D-Tools locations into their
//     drawing location (Large Conference\Display → Large Conference, the
//     typical's dtools_location), and a location marked 'excluded' drops its
//     lines out (excluded reason 'location'). A mark with a location applies in
//     that location only (misc lines ✗'d in the wizard).

// ── Inputs ──────────────────────────────────────────────────────────────────

export interface DtLine {
  SIItemId?: string | null;
  TypeId?: number | string;
  Manufacturer?: string | null;
  Model?: string | null;
  PartNumber?: string | null;
  Description?: string | null;
  Quantity?: number | string | null;
  UnitPrice?: number | string | null;
  IsOfe?: boolean | null;
  LocationId?: string | null;
}

export interface CatalogRow {
  id: string;
  manufacturer: string;
  model_number: string;
  part_number?: string | null;
  aliases?: string | null;
  description?: string | null;
  discontinued?: boolean | null;
}

export interface DwSheet { id: string; number: string; work_status: 'not_started' | 'in_progress' | 'done' }
export interface DwTypical { id: string; code: string; name: string; room_count?: number | null; dtools_location?: string | null }
export interface DwRoom { id: string; room_number: string | null; room_name: string; typical_id: string | null; dtools_location: string | null }
export interface DwRef {
  id: string;
  kind: 'equipment' | 'premade_cable' | 'adapter' | 'misc';
  tag: string | null;
  description: string;
  target_count?: number | null;
  alloc_location?: string | null;
  alloc_key?: string | null;
  alloc_qty?: number | null;
  alloc_amount?: number | null;
}
export interface DwItem {
  id: string;
  ref_id: string;
  catalog_product_id: string | null;
  manufacturer: string;
  model: string;
  description: string;
  qty_per_instance: number;
  unit_cost?: number | null;
  is_ofe: boolean;
  by_others: boolean;
  scrub_code: Code | null;
  replaces_item_key: string | null;
  replaces_reason: string | null;
  keep_note: string | null;
  validated_at: string | null;
  notes: string | null;
}
export interface DwPlacement { id: string; ref_id: string; typical_id: string | null; room_id: string | null; count: number }
export interface DwPlacementSheet { placement_id: string; sheet_id: string }
export interface DwMark { manufacturer: string; model: string; mark: 'not_drawn_keep' | 'confirm_rem' | 'include'; note: string | null; location?: string | null }
/** Setup wizard: one D-Tools location's mapping (add_drawings_setup_wizard.sql). */
export interface DwLocationMap { dtools_location: string; status: 'pending' | 'verified' | 'excluded'; typical_id: string | null }
export interface DwDecision {
  line_key: string;
  decision: 'approved' | 'rejected' | 'needs_info';
  note: string | null;
  drawing_qty: number | null;
  dtools_qty: number | null;
  decided_by_name: string | null;
  decided_at: string;
}

export interface DrawingLog {
  sheets: DwSheet[];
  typicals: DwTypical[];
  rooms: DwRoom[];
  refs: DwRef[];
  items: DwItem[];
  placements: DwPlacement[];
  placementSheets: DwPlacementSheet[];
  marks: DwMark[];
  decisions: DwDecision[];
  /** Absent on sets made before the setup wizard. */
  locationMap?: DwLocationMap[];
  /** Snapshot mode (v0.2): a misc allocation no misc group claims is excluded ('misc'), not compared as a product. */
  unclaimedMiscExcluded?: boolean;
}

export interface ScrubMeta {
  projectId: string;
  projectNumber: string;
  projectName: string;
  setId: string;
  setName: string;
  dtoolsProjectName: string;
  /** D-Tools Project.Approved when the run read it; null = not in the payload.
   *  Change orders (Phase 2) need true; the Scrub tab warns otherwise. */
  dtoolsApproved: boolean | null;
  ranAt: string;
  ranBy: string;
  /** v0.2: the CAD snapshot compared (absent when the typed v0.1 log was used). */
  snapshot?: { id: string; takenAt: string; file: string | null; errors: number; warnings: number } | null;
  /** v0.2: the engineer marked the set complete (undrawn D-Tools lines become REM). */
  setComplete?: boolean;
}

// ── Output ──────────────────────────────────────────────────────────────────

export type Code = 'VAL' | 'ADD' | 'REP' | 'REM' | 'QTY' | 'OFE' | 'MISC' | 'BBO';
export type Category = 'changed' | 'pending' | 'validated' | 'not_drawn_keep';
export type PendingReason = 'not_validated' | 'sheets_not_done' | 'discontinued' | 'not_placed';
/** Why a line is left out of the comparison. */
export type ExcludedReason = 'shipping' | 'services' | 'keep' | 'location' | 'misc' | 'discount';

export interface ScrubDecision {
  decision: DwDecision['decision'];
  note: string | null;
  decidedBy: string | null;
  decidedAt: string;
  /** Given at other quantities: shown, but the line is asked again. */
  lapsed: boolean;
}

export interface ScrubLine {
  lineKey: string;
  category: Category;
  code: Code | null;
  /** REP only: the new product (add) or the D-Tools product it replaces (remove). */
  side?: 'add' | 'remove';
  manufacturer: string;
  model: string;
  description: string;
  catalogProductId: string | null;
  discontinued: boolean;
  /** Owner furnished (D-Tools IsOfe, or drawn as OFE). */
  isOfe: boolean;
  refTags: string[];
  sheets: string[];
  placedIn: string[];
  drawingQty: number;
  dtoolsQty: number;
  dtoolsSiItemIds: string[];
  dtoolsLocations: string[];
  /** D-Tools quantity per location (for placing by location). */
  dtoolsByLocation: { location: string; qty: number }[];
  replaces?: { manufacturer: string; model: string; reason: string | null };
  replacedBy?: { manufacturer: string; model: string }[];
  engineerNote: string;
  pendingReason?: PendingReason;
  ofeMismatch?: string;
  /** not_drawn_keep lines: why they're left out. */
  excluded?: ExcludedReason;
  /** Misc group with a D-Tools allocation. */
  misc?: { location: string; allocated: number; itemized: number; items: { manufacturer: string; model: string; qty: number; unitCost: number | null }[] };
  /** Drawing items behind this line (for links back to the log). */
  itemIds: string[];
  decision?: ScrubDecision;
  perLocation?: { location: string; drawingQty: number; dtoolsQty: number }[];
}

export interface DiscontinuedEntry {
  manufacturer: string;
  model: string;
  catalogProductId: string;
  onDrawings: boolean;
  inDtools: boolean;
  resolved: boolean;
  /** How it was resolved: 'replaced' | 'keep' | null. */
  resolution: 'replaced' | 'keep' | null;
  keepNote: string | null;
}

export interface MiscAllocation {
  location: string;
  key: string;            // 'MANUFACTURER|MODEL'
  manufacturer: string;
  model: string;
  description: string;
  qty: number;
  amount: number;         // Σ qty × unit price
  claimedByRefId: string | null;
}

export interface ScrubResult {
  meta: ScrubMeta & { sheetsDone: number; sheetsTotal: number; perLocation: boolean };
  counts: {
    changed: number; pending: number; validated: number; not_drawn_keep: number;
    byCode: Partial<Record<Code, number>>;
    discontinuedOpen: number;
  };
  discontinued: DiscontinuedEntry[];
  lines: ScrubLine[];
  warnings: string[];
  /** Labor lines (TypeId 2): never drawn, summarized. */
  laborSummary: { lines: number; hours: number };
  /** Misc allocations per D-Tools location (for pulling into a misc group). */
  miscAllocations: MiscAllocation[];
  /** Every D-Tools location FullName (for seeding typicals). */
  dtoolsLocations: string[];
  /** Raw D-Tools locations that hold lines, with what they hold (setup wizard step 1). */
  locationSummary: { location: string; products: number; labor: number; misc: number; excluded: boolean }[];
  /** References from the BoM with instances still to place. */
  unplaced: { refId: string; tag: string | null; target: number; placed: number }[];
}

// ── Helpers ─────────────────────────────────────────────────────────────────

/** Lowercase, letters/digits only (same as catalogCheck.normalizeVendor). */
export function normalizeVendor(s: string): string {
  return s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
}
/** Trim, collapse spaces, lowercase (same as catalogCheck.matchKey). */
export const matchKey = (s: string | null | undefined) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const upperKey = (s: string | null | undefined) => String(s ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
/** 'MANUFACTURER|MODEL', the key stored in replaces_item_key and used by marks. */
export const itemKey = (manufacturer: string | null | undefined, model: string | null | undefined) =>
  `${upperKey(manufacturer)}|${upperKey(model)}`;
export const lineKeyFor = (manufacturer: string, model: string, code: Code | null) =>
  `${itemKey(manufacturer, model)}|${code ?? 'PENDING'}`;

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : 0;
};
const round = (n: number) => Math.round(n * 1000) / 1000;
const money = (n: number) => Math.round(n * 100) / 100;
const sameQty = (a: number, b: number) => Math.abs(a - b) < 0.0005;
const uniq = <T,>(xs: T[]) => [...new Set(xs)];
const sortNat = (xs: string[]) => [...xs].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

// ── Exclusion rules (S&H, Technical Services). Edit here. ──────────────────
export const EXCLUDE_RULES: { reason: Exclude<ExcludedReason, 'keep' | 'location' | 'misc'>; test: (model: string, description: string) => boolean }[] = [
  { reason: 'shipping', test: (m, d) => /^s\s*&\s*h\b/i.test(m) || /shipping\s*(and|&)\s*handling/i.test(`${m} ${d}`) },
  { reason: 'services', test: (m, d) => /technical\s+services/i.test(`${m} ${d}`) },
  { reason: 'discount', test: (m, d) => /^discount$/i.test(m.trim()) || /^project discount$/i.test(d.trim()) },
];
/** Misc allocation lines (same detection as catalogCheck's misc skip). */
export const isMiscLine = (model: string, description: string) =>
  /\bmisc(ellaneous)?\b.*\b(hardware|cables?|connectors?)\b/i.test(`${model} ${description}`);

/** Catalog lookup with Auto-Review's matching order. */
export class CatalogIndex {
  private byId = new Map<string, CatalogRow>();
  private byModel = new Map<string, CatalogRow[]>();
  private byPart = new Map<string, CatalogRow[]>();
  private byDesc = new Map<string, CatalogRow[]>();

  constructor(rows: CatalogRow[]) {
    const add = (map: Map<string, CatalogRow[]>, key: string, p: CatalogRow) => {
      if (key) map.set(key, [...(map.get(key) ?? []), p]);
    };
    for (const p of rows) {
      this.byId.set(p.id, p);
      add(this.byModel, matchKey(p.model_number), p);
      add(this.byPart, matchKey(p.part_number), p);
      if ((p.description ?? '').length <= 120) add(this.byDesc, matchKey(p.description), p);
    }
  }

  get(id: string | null | undefined): CatalogRow | null {
    return id ? this.byId.get(id) ?? null : null;
  }

  private sameMfr(c: CatalogRow, manufacturer: string) {
    const mfr = normalizeVendor(manufacturer);
    return normalizeVendor(c.manufacturer) === mfr ||
      (c.aliases ?? '').split(';').some((a) => normalizeVendor(a) === mfr);
  }

  resolve(manufacturer: string, model: string, part?: string | null): CatalogRow | null {
    const mk = matchKey(model);
    const pk = matchKey(part);
    let candidates = this.byModel.get(mk) ?? [];
    if (candidates.length === 0 && pk) candidates = this.byPart.get(pk) ?? this.byModel.get(pk) ?? [];
    if (candidates.length === 0 && mk) candidates = this.byPart.get(mk) ?? [];
    if (candidates.length === 0 && mk) candidates = (this.byDesc.get(mk) ?? []).filter((c) => this.sameMfr(c, manufacturer));
    if (candidates.length > 1) {
      const narrowed = candidates.filter((c) => this.sameMfr(c, manufacturer));
      if (narrowed.length > 0) candidates = narrowed;
    }
    return candidates[0] ?? null;
  }
}

/** The keys to send to catalog_match for this run (upper-cased, trimmed). */
export function catalogKeys(dt: DtLine[], log: Pick<DrawingLog, 'items'>): string[] {
  const keys = new Set<string>();
  const add = (v: unknown) => { const s = upperKey(v as string); if (s) keys.add(s); };
  for (const it of productLines(dt)) { add(it.Model); add(it.PartNumber); }
  for (const it of log.items) {
    if (!it.catalog_product_id) add(it.model);
    if (it.replaces_item_key) add(it.replaces_item_key.split('|')[1]);
  }
  return [...keys];
}

/** Product lines only (TypeId 1, with an SIItemId), as Auto-Review does. */
export function productLines(dt: DtLine[]): DtLine[] {
  return dt.filter((it) => Number(it.TypeId) === 1 && String(it.SIItemId ?? '').trim() !== '');
}

const isBlank = (it: DwItem) => !String(it.manufacturer ?? '').trim() && !String(it.model ?? '').trim();

// ── The comparison ──────────────────────────────────────────────────────────

interface Product {
  key: string;
  catalog: CatalogRow | null;
  manufacturer: string;      // display
  model: string;
  description: string;
  // drawing side, by kind of supply
  supplied: { qty: number; items: DwItem[] };
  ofe: { qty: number; items: DwItem[] };
  bbo: { qty: number; items: DwItem[] };
  replacedOld: DwItem[];     // discontinued / wrong rows being replaced (not counted)
  drawLoc: Map<string, number>;
  // D-Tools side
  dtSupplied: number;
  dtOfe: number;
  dtLines: DtLine[];
  dtLoc: Map<string, number>;      // supplied, per location
  dtLocOfe: Map<string, number>;   // OFE, per location
}

export function runScrub(
  dtAll: DtLine[],
  locationNames: Map<string, string>,
  catalogRows: CatalogRow[],
  log: DrawingLog,
  meta: ScrubMeta,
): ScrubResult {
  const cat = new CatalogIndex(catalogRows);
  const warnings: string[] = [];
  const rawLocOf = (l: DtLine) => locationNames.get(String(l.LocationId ?? '')) ?? '';
  // Setup wizard map: fold a D-Tools location into its drawing location (the
  // typical's dtools_location) and spot excluded ones.
  const typicalLoc = new Map(log.typicals.map((t) => [t.id, (t.dtools_location ?? '').trim()]));
  const mapByLoc = new Map((log.locationMap ?? []).map((m) => [m.dtools_location.trim().toUpperCase(), m]));
  const mapOf = (raw: string) => mapByLoc.get(raw.trim().toUpperCase());
  const locOf = (l: DtLine) => {
    const raw = rawLocOf(l);
    const m = mapOf(raw);
    return (m && m.status !== 'excluded' && m.typical_id && typicalLoc.get(m.typical_id)) || raw;
  };
  const isExcludedLoc = (l: DtLine) => mapOf(rawLocOf(l))?.status === 'excluded';

  const sheetsById = new Map(log.sheets.map((s) => [s.id, s]));
  const sheetsDone = log.sheets.filter((s) => s.work_status === 'done').length;
  const allSheetsDone = log.sheets.length > 0 && sheetsDone === log.sheets.length;
  const typicalsById = new Map(log.typicals.map((t) => [t.id, t]));
  const roomsById = new Map(log.rooms.map((r) => [r.id, r]));
  const refsById = new Map(log.refs.map((r) => [r.id, r]));
  const roomsByTypical = new Map<string, DwRoom[]>();
  for (const r of log.rooms) {
    if (r.typical_id) roomsByTypical.set(r.typical_id, [...(roomsByTypical.get(r.typical_id) ?? []), r]);
  }
  /** A typical's room count: its D-Tools "Typical of N" when set, else its assigned rooms. */
  const typicalCount = (id: string | null) => {
    const t = id ? typicalsById.get(id) : undefined;
    if (t?.room_count && t.room_count > 0) return t.room_count;
    return roomsByTypical.get(id ?? '')?.length ?? 0;
  };
  const placementsByRef = new Map<string, DwPlacement[]>();
  for (const p of log.placements) placementsByRef.set(p.ref_id, [...(placementsByRef.get(p.ref_id) ?? []), p]);
  const sheetsByPlacement = new Map<string, string[]>();
  for (const ps of log.placementSheets) {
    const s = sheetsById.get(ps.sheet_id);
    if (s) sheetsByPlacement.set(ps.placement_id, [...(sheetsByPlacement.get(ps.placement_id) ?? []), s.number]);
  }
  const marksByKey = new Map(log.marks.filter((m) => !(m.location ?? '').trim()).map((m) => [itemKey(m.manufacturer, m.model), m]));
  const marksByLocKey = new Map(log.marks.filter((m) => (m.location ?? '').trim())
    .map((m) => [`${m.location!.trim().toUpperCase()}||${itemKey(m.manufacturer, m.model)}`, m]));
  const decisionsByKey = new Map(log.decisions.map((d) => [d.line_key, d]));

  /** D-Tools locations a placement stands for (null when it can't be mapped). */
  const placementLocations = (pl: DwPlacement): { location: string; rooms: number }[] | null => {
    if (pl.room_id) {
      const r = roomsById.get(pl.room_id);
      const loc = (r?.dtools_location ?? '').trim();
      return loc ? [{ location: loc, rooms: 1 }] : null;
    }
    const t = typicalsById.get(pl.typical_id ?? '');
    if ((t?.dtools_location ?? '').trim()) return [{ location: t!.dtools_location!.trim(), rooms: typicalCount(t!.id) }];
    const rooms = roomsByTypical.get(pl.typical_id ?? '') ?? [];
    if (rooms.length === 0 || rooms.some((r) => !(r.dtools_location ?? '').trim())) return null;
    const byLoc = new Map<string, number>();
    for (const r of rooms) byLoc.set(r.dtools_location!.trim(), (byLoc.get(r.dtools_location!.trim()) ?? 0) + 1);
    return [...byLoc].map(([location, n]) => ({ location, rooms: n }));
  };
  const perLocation = log.placements.length > 0 && log.placements.every((pl) => placementLocations(pl) !== null);

  // Placement warnings (once per typical / ref) and unplaced instances.
  for (const t of log.typicals) {
    const placed = log.placements.some((p) => p.typical_id === t.id);
    if (placed && typicalCount(t.id) === 0) warnings.push(`Typical ${t.code} has placements but no rooms and no count, so it counts as 0.`);
  }
  const unplaced: ScrubResult['unplaced'] = [];
  for (const r of log.refs) {
    const hasItems = log.items.some((i) => i.ref_id === r.id && !isBlank(i));
    const pls = placementsByRef.get(r.id) ?? [];
    if (hasItems && pls.length === 0 && r.kind !== 'misc') warnings.push(`${r.tag ?? r.description ?? 'A reference'} isn't placed in any typical or room, so it counts as 0.`);
    const target = num(r.target_count);
    if (target > 0) {
      const placed = pls.reduce((s, p) => s + num(p.count) * (p.room_id ? 1 : typicalCount(p.typical_id)), 0);
      if (placed < target) unplaced.push({ refId: r.id, tag: r.tag, target: round(target), placed: round(placed) });
    }
  }
  const blanks = log.items.filter(isBlank).length;
  if (blanks > 0) warnings.push(`${blanks} product row${blanks === 1 ? ' has' : 's have'} no manufacturer or model and ${blanks === 1 ? 'was' : 'were'} skipped.`);

  // ── Product registry ──
  const products = new Map<string, Product>();
  const keyFor = (row: CatalogRow | null, manufacturer: string, model: string) =>
    row ? `cat:${row.id}` : `mm:${normalizeVendor(manufacturer)}|${matchKey(model)}`;
  const productFor = (row: CatalogRow | null, manufacturer: string, model: string, description: string): Product => {
    const key = keyFor(row, manufacturer, model);
    let p = products.get(key);
    if (!p) {
      p = {
        key, catalog: row,
        manufacturer: manufacturer || row?.manufacturer || '',
        model: model || row?.model_number || '',
        description: description || row?.description || '',
        supplied: { qty: 0, items: [] }, ofe: { qty: 0, items: [] }, bbo: { qty: 0, items: [] },
        replacedOld: [], drawLoc: new Map(), dtSupplied: 0, dtOfe: 0, dtLines: [], dtLoc: new Map(), dtLocOfe: new Map(),
      };
      products.set(key, p);
    }
    return p;
  };

  // REP: products being replaced (by 'MANUFACTURER|MODEL' of the old item).
  const replacedBy = new Map<string, DwItem[]>();
  for (const it of log.items) {
    if (!it.replaces_item_key) continue;
    const [mfr, ...rest] = it.replaces_item_key.split('|');
    const model = rest.join('|');
    const oldKey = keyFor(cat.resolve(mfr, model), mfr, model);
    replacedBy.set(oldKey, [...(replacedBy.get(oldKey) ?? []), it]);
  }

  // ── Misc groups with a D-Tools allocation ──
  const allocRefs = log.refs.filter((r) => r.kind === 'misc' && r.alloc_location && r.alloc_key);
  const allocClaim = new Map(allocRefs.map((r) => [`${r.alloc_location!.trim()}||${r.alloc_key}`, r]));
  const allocItems = new Set(log.items.filter((i) => allocRefs.some((r) => r.id === i.ref_id)).map((i) => i.id));

  // ── D-Tools side ──
  const dtLines = productLines(dtAll);
  const laborLines = dtAll.filter((it) => Number(it.TypeId) === 2);
  const laborSummary = { lines: laborLines.length, hours: round(laborLines.reduce((s, l) => s + num(l.Quantity), 0)) };
  const excludedLines: { line: DtLine; reason: ExcludedReason; note: string | null }[] = [];
  const miscAllocMap = new Map<string, MiscAllocation>();
  const drawnKeys = new Set<string>();
  for (const it of log.items) {
    if (isBlank(it) || allocItems.has(it.id)) continue;
    const row = cat.get(it.catalog_product_id) ?? cat.resolve(it.manufacturer, it.model);
    drawnKeys.add(keyFor(row, it.manufacturer, it.model));
  }
  // What each raw D-Tools location holds (setup wizard step 1).
  const locSummary = new Map<string, ScrubResult['locationSummary'][number]>();
  const summaryOf = (l: DtLine) => {
    const raw = rawLocOf(l);
    let e = locSummary.get(raw);
    if (!e) { e = { location: raw, products: 0, labor: 0, misc: 0, excluded: isExcludedLoc(l) }; locSummary.set(raw, e); }
    return e;
  };
  for (const l of laborLines) summaryOf(l).labor++;
  for (const line of dtLines) {
    const manufacturer = String(line.Manufacturer ?? '').trim();
    const model = String(line.Model ?? '').trim();
    const description = String(line.Description ?? '').trim();
    const ik = itemKey(manufacturer, model);
    const mark = marksByKey.get(ik);
    const row = cat.resolve(manufacturer, model, line.PartNumber);
    const key = keyFor(row, manufacturer, model);

    const misc = isMiscLine(model, description);
    summaryOf(line)[misc ? 'misc' : 'products']++;
    // A location ✗'d in the setup wizard: out of the comparison.
    if (isExcludedLoc(line)) { excludedLines.push({ line, reason: 'location', note: rawLocOf(line) }); continue; }

    // Misc allocations: one per location + misc product.
    if (misc) {
      const loc = locOf(line);
      const locMark = marksByLocKey.get(`${loc.trim().toUpperCase()}||${ik}`);
      if (locMark?.mark === 'not_drawn_keep') { excludedLines.push({ line, reason: 'keep', note: locMark.note }); continue; }
      const k = `${loc}||${ik}`;
      const a = miscAllocMap.get(k) ?? {
        location: loc, key: ik, manufacturer, model, description, qty: 0, amount: 0, claimedByRefId: allocClaim.get(k)?.id ?? null,
      };
      a.qty += num(line.Quantity);
      a.amount += num(line.Quantity) * num(line.UnitPrice);
      miscAllocMap.set(k, a);
      if (a.claimedByRefId) continue;   // claimed by a misc group: compared as an allocation below
      if (log.unclaimedMiscExcluded) { excludedLines.push({ line, reason: 'misc', note: null }); continue; }
    }

    // Excluded by rule (S&H, Technical Services) unless put back, or kept by the engineer.
    if (mark?.mark !== 'include') {
      const rule = EXCLUDE_RULES.find((r) => r.test(model, description));
      if (rule) { excludedLines.push({ line, reason: rule.reason, note: null }); continue; }
    }
    if (mark?.mark === 'not_drawn_keep' && !drawnKeys.has(key)) { excludedLines.push({ line, reason: 'keep', note: mark.note }); continue; }

    const p = productFor(row, manufacturer, model, description);
    const qty = num(line.Quantity);
    const loc = locOf(line);
    if (line.IsOfe) { p.dtOfe += qty; p.dtLocOfe.set(loc, (p.dtLocOfe.get(loc) ?? 0) + qty); }
    else { p.dtSupplied += qty; p.dtLoc.set(loc, (p.dtLoc.get(loc) ?? 0) + qty); }
    p.dtLines.push(line);
  }

  // ── Drawing side ──
  const itemPlacements = (it: DwItem) => placementsByRef.get(it.ref_id) ?? [];
  const placementQty = (pl: DwPlacement) => num(pl.count) * (pl.room_id ? 1 : typicalCount(pl.typical_id));
  for (const it of log.items) {
    if (isBlank(it) || allocItems.has(it.id)) continue;
    const row = cat.get(it.catalog_product_id) ?? cat.resolve(it.manufacturer, it.model);
    const p = productFor(row, it.manufacturer, it.model, it.description);
    // The old side of a replacement: shown on the REP-remove line, not counted.
    if (!it.replaces_item_key && replacedBy.has(p.key)) { p.replacedOld.push(it); continue; }
    const ofe = it.is_ofe || it.scrub_code === 'OFE';
    let qty = 0;
    for (const pl of itemPlacements(it)) {
      qty += num(it.qty_per_instance) * placementQty(pl);
      if (perLocation && !it.by_others && it.scrub_code !== 'BBO') {
        for (const { location, rooms } of placementLocations(pl) ?? []) {
          const k = ofe ? `ofe:${location}` : location;
          p.drawLoc.set(k, (p.drawLoc.get(k) ?? 0) + num(it.qty_per_instance) * num(pl.count) * rooms);
        }
      }
    }
    if (it.by_others || it.scrub_code === 'BBO') { p.bbo.qty += qty; p.bbo.items.push(it); }
    else if (ofe) { p.ofe.qty += qty; p.ofe.items.push(it); }
    else { p.supplied.qty += qty; p.supplied.items.push(it); }
  }

  // ── Describe a set of items ──
  const describe = (items: DwItem[]) => {
    const refTags = new Set<string>();
    const sheets = new Set<string>();
    const placedIn = new Set<string>();
    for (const it of items) {
      const ref = refsById.get(it.ref_id);
      refTags.add(ref?.tag ?? 'Misc');
      for (const pl of itemPlacements(it)) {
        for (const s of sheetsByPlacement.get(pl.id) ?? []) sheets.add(s);
        if (pl.typical_id) {
          const t = typicalsById.get(pl.typical_id);
          placedIn.add(`${t?.code ?? '?'} ×${typicalCount(pl.typical_id)}${num(pl.count) !== 1 ? ` (${num(pl.count)} each)` : ''}`);
        } else if (pl.room_id) {
          const r = roomsById.get(pl.room_id);
          placedIn.add(`${r?.room_number || r?.room_name || '?'}${num(pl.count) !== 1 ? ` ×${num(pl.count)}` : ''}`);
        }
      }
    }
    return {
      refTags: sortNat([...refTags]),
      sheets: sortNat([...sheets]),
      placedIn: sortNat([...placedIn]),
      engineerNote: uniq(items.map((i) => (i.notes ?? '').trim()).filter(Boolean)).join(' · '),
      itemIds: items.map((i) => i.id),
    };
  };
  const byLoc = (m: Map<string, number>) =>
    sortNat([...m.keys()]).filter(Boolean).map((location) => ({ location, qty: round(m.get(location) ?? 0) }));
  const dtDescribe = (lines: DtLine[], locMap: Map<string, number>) => ({
    dtoolsSiItemIds: lines.map((l) => String(l.SIItemId)),
    dtoolsLocations: sortNat(uniq(lines.map(locOf).filter(Boolean))),
    dtoolsByLocation: byLoc(locMap),
  });
  const allValidated = (items: DwItem[]) => items.every((i) => !!i.validated_at);

  // ── Classify ──
  const lines: ScrubLine[] = [];
  const discontinued: DiscontinuedEntry[] = [];

  const attachDecision = (line: ScrubLine) => {
    if (line.category !== 'changed') return line;
    const d = decisionsByKey.get(line.lineKey);
    if (!d) return line;
    const lapsed = !sameQty(num(d.drawing_qty), line.drawingQty) || !sameQty(num(d.dtools_qty), line.dtoolsQty);
    line.decision = { decision: d.decision, note: d.note, decidedBy: d.decided_by_name, decidedAt: d.decided_at, lapsed };
    return line;
  };

  for (const p of products.values()) {
    const disc = !!p.catalog?.discontinued;
    const dispMfr = p.catalog?.manufacturer || p.manufacturer;
    const dispModel = p.catalog?.model_number || p.model;
    const base = {
      manufacturer: p.manufacturer || dispMfr,
      model: p.model || dispModel,
      description: p.description,
      catalogProductId: p.catalog?.id ?? null,
      discontinued: disc,
    };
    const key = (code: Code | null, suffix = '') => `${lineKeyFor(dispMfr, dispModel, code)}${suffix}`;
    const keepNote = [...p.supplied.items, ...p.ofe.items, ...p.bbo.items]
      .map((i) => (i.keep_note ?? '').trim()).find(Boolean) ?? null;
    const isReplaced = replacedBy.has(p.key);
    const confirmRem = marksByKey.get(itemKey(p.manufacturer, p.model))?.mark === 'confirm_rem' ||
      marksByKey.get(itemKey(dispMfr, dispModel))?.mark === 'confirm_rem';

    // Discontinued anywhere: listed at the top, must be replaced or kept.
    const onDrawings = p.supplied.items.length + p.ofe.items.length + p.bbo.items.length + p.replacedOld.length > 0;
    if (disc && (onDrawings || p.dtLines.length > 0)) {
      const resolution = isReplaced ? 'replaced' : keepNote ? 'keep' : null;
      discontinued.push({
        manufacturer: dispMfr, model: dispModel, catalogProductId: p.catalog!.id,
        onDrawings, inDtools: p.dtLines.length > 0, resolved: resolution !== null, resolution, keepNote,
      });
    }
    const discOpen = disc && !isReplaced && !keepNote;

    let tS = p.dtSupplied;

    // BBO: by others. Changed only where D-Tools carries more than we supply.
    if (p.bbo.qty > 0) {
      const covered = Math.min(p.bbo.qty, Math.max(0, tS - p.supplied.qty));
      tS -= covered;
      const d = describe(p.bbo.items);
      const changed = covered > 0;
      lines.push(attachDecision({
        ...base, ...d, ...dtDescribe(p.dtLines.filter((l) => !l.IsOfe), p.dtLoc), isOfe: false,
        lineKey: key('BBO'), code: 'BBO',
        category: !allValidated(p.bbo.items) ? 'pending' : changed ? 'changed' : 'validated',
        pendingReason: !allValidated(p.bbo.items) ? 'not_validated' : undefined,
        drawingQty: round(p.bbo.qty), dtoolsQty: round(covered),
      }));
    }

    // OFE: owner furnished. Compared like supplied lines: an undrawn D-Tools OFE
    // line waits (Pending) until the sheets are done; a disagreement is Changed.
    if (p.ofe.qty > 0 || p.dtOfe > 0) {
      const d = describe(p.ofe.items);
      // Drawn OFE beyond D-Tools OFE that D-Tools carries as supplied.
      const asSupplied = Math.min(Math.max(0, p.ofe.qty - p.dtOfe), Math.max(0, tS - p.supplied.qty));
      tS -= asSupplied;
      const dO = p.ofe.qty;
      const tO = p.dtOfe + asSupplied;
      let category: Category;
      let pendingReason: PendingReason | undefined;
      let ofeMismatch: string | undefined;
      if (dO > 0 && !allValidated(p.ofe.items)) { category = 'pending'; pendingReason = 'not_validated'; }
      else if (sameQty(dO, tO) && asSupplied === 0) category = 'validated';
      else if (dO < tO && !allSheetsDone && !confirmRem) { category = 'pending'; pendingReason = 'sheets_not_done'; }
      else {
        category = 'changed';
        ofeMismatch = asSupplied > 0
          ? `Owner furnished on the drawings; D-Tools carries ${round(asSupplied)} as supplied.`
          : dO < tO
            ? `D-Tools has ${round(tO)} owner furnished; the drawings show ${round(dO)}.`
            : `Drawings show ${round(dO)} owner furnished; D-Tools has ${round(tO)} marked OFE.`;
      }
      const ofeLoc = new Map([...p.drawLoc].filter(([k]) => k.startsWith('ofe:')).map(([k, v]) => [k.slice(4), v]));
      lines.push(attachDecision({
        ...base, ...d, ...dtDescribe(p.dtLines.filter((l) => l.IsOfe), p.dtLocOfe), isOfe: true,
        lineKey: key('OFE'), code: 'OFE', category, pendingReason, ofeMismatch,
        drawingQty: round(dO), dtoolsQty: round(tO),
        perLocation: perLocation ? locationBreakdown(ofeLoc, p.dtLocOfe) : undefined,
      }));
    }

    // REP, remove side: a D-Tools product the drawings replace.
    if (isReplaced) {
      const news = replacedBy.get(p.key)!;
      const d = describe(p.replacedOld);
      // Rare: the replaced product is still drawn elsewhere. Only the D-Tools
      // quantity beyond what's still drawn is removed; the rest is compared below.
      const removed = Math.max(0, tS - p.supplied.qty);
      if (removed > 0) {
        lines.push(attachDecision({
          ...base, ...d, ...dtDescribe(p.dtLines.filter((l) => !l.IsOfe), p.dtLoc), isOfe: false,
          lineKey: key('REP'), code: 'REP', side: 'remove', category: 'changed',
          replacedBy: news.map((n) => ({ manufacturer: n.manufacturer, model: n.model })),
          engineerNote: d.engineerNote || uniq(news.map((n) => (n.notes ?? '').trim()).filter(Boolean)).join(' · '),
          drawingQty: 0, dtoolsQty: round(removed),
        }));
      }
      if (p.supplied.qty === 0) continue;
      tS -= removed;
    }

    // Supplied: drawings vs D-Tools.
    const dS = p.supplied.qty;
    if (dS === 0 && tS === 0) continue;
    const items = p.supplied.items;
    const d = describe(items);
    const dt = dtDescribe(p.dtLines.filter((l) => !l.IsOfe), p.dtLoc);
    const suppliedLoc = new Map([...p.drawLoc].filter(([k]) => !k.startsWith('ofe:')));
    const loc = perLocation ? locationBreakdown(suppliedLoc, p.dtLoc) : undefined;
    const rep = items.find((i) => i.replaces_item_key);
    const replaces = rep
      ? (() => {
          const [m, ...rest] = rep.replaces_item_key!.split('|');
          const model = rest.join('|');
          // The key is upper-cased; show the product as D-Tools / the catalog spell it.
          const old = products.get(keyFor(cat.resolve(m, model), m, model));
          return { manufacturer: old?.manufacturer || m, model: old?.model || model, reason: rep.replaces_reason };
        })()
      : undefined;

    let code: Code | null;
    let category: Category;
    let pendingReason: PendingReason | undefined;

    if (dS > 0 && !allValidated(items)) {
      code = tS === 0 ? engineerAddCode(items, refsById) : sameQty(dS, tS) ? 'VAL' : 'QTY';
      category = 'pending'; pendingReason = 'not_validated';
    } else if (tS === 0) {
      code = engineerAddCode(items, refsById);
      category = 'changed';
    } else if (dS === 0) {
      code = 'REM';
      if (allSheetsDone || confirmRem) category = 'changed';
      else { category = 'pending'; pendingReason = 'sheets_not_done'; code = null; }
    } else if (sameQty(dS, tS)) {
      code = 'VAL';
      category = 'validated';
    } else {
      code = 'QTY';
      if (dS < tS && !allSheetsDone && !confirmRem) { category = 'pending'; pendingReason = 'sheets_not_done'; }
      else category = 'changed';
    }
    // An open discontinued product can't be Validated.
    if (discOpen && category === 'validated') { category = 'pending'; pendingReason = 'discontinued'; }
    // REP without a replaced item recorded is just an addition.
    if (code === 'REP' && !replaces) code = 'ADD';

    lines.push(attachDecision({
      ...base, ...d, ...dt, isOfe: false,
      lineKey: key(code), code, category, pendingReason,
      side: code === 'REP' ? 'add' : undefined,
      replaces,
      drawingQty: round(dS), dtoolsQty: round(tS),
      perLocation: loc,
    }));
  }

  // ── Misc groups with an allocation: itemized $ vs the D-Tools allocation ──
  for (const r of allocRefs) {
    const k = `${r.alloc_location!.trim()}||${r.alloc_key}`;
    const alloc = miscAllocMap.get(k);
    const items = log.items.filter((i) => i.ref_id === r.id && !isBlank(i));
    const pls = placementsByRef.get(r.id) ?? [];
    const mult = pls.reduce((s, pl) => s + placementQty(pl), 0);
    const itemized = money(items.reduce((s, i) => s + num(i.qty_per_instance) * mult * num(i.unit_cost), 0));
    const allocated = money(alloc?.amount ?? num(r.alloc_amount));
    const allocQty = round(alloc?.qty ?? num(r.alloc_qty));
    const [mfr, ...rest] = String(r.alloc_key).split('|');
    const d = describe(items);
    let category: Category; let pendingReason: PendingReason | undefined; let code: Code = 'MISC';
    if (pls.length === 0) { category = 'pending'; pendingReason = 'not_placed'; }
    else if (items.length > 0 && !allValidated(items)) { category = 'pending'; pendingReason = 'not_validated'; }
    else if (itemized <= allocated + 0.005) { category = 'validated'; code = 'VAL'; }
    else category = 'changed';
    if (!alloc) warnings.push(`Misc group for ${r.alloc_location} no longer matches a D-Tools misc line there.`);
    lines.push(attachDecision({
      lineKey: `MISC|${r.alloc_location}|${r.alloc_key}`, category, code, pendingReason,
      manufacturer: mfr, model: rest.join('|'), description: alloc?.description || r.description || 'Misc allocation',
      catalogProductId: null, discontinued: false, isOfe: false,
      refTags: [r.tag ?? 'Misc'], sheets: d.sheets, placedIn: d.placedIn.length ? d.placedIn : placedInOf(pls),
      drawingQty: allocQty, dtoolsQty: allocQty,
      dtoolsSiItemIds: [], dtoolsLocations: [r.alloc_location!], dtoolsByLocation: [{ location: r.alloc_location!, qty: allocQty }],
      engineerNote: d.engineerNote, itemIds: d.itemIds,
      misc: {
        location: r.alloc_location!, allocated, itemized,
        items: items.map((i) => ({ manufacturer: i.manufacturer, model: i.model, qty: round(num(i.qty_per_instance) * mult), unitCost: i.unit_cost ?? null })),
      },
    }));
  }
  function placedInOf(pls: DwPlacement[]) {
    return pls.map((pl) => pl.typical_id
      ? `${typicalsById.get(pl.typical_id)?.code ?? '?'} ×${typicalCount(pl.typical_id)}`
      : (roomsById.get(pl.room_id ?? '')?.room_number || roomsById.get(pl.room_id ?? '')?.room_name || '?'));
  }

  // ── Excluded from the comparison (S&H, Technical Services, keep) ──
  const excludedByKey = new Map<string, ScrubLine>();
  for (const { line, reason, note } of excludedLines) {
    const manufacturer = String(line.Manufacturer ?? '').trim();
    const model = String(line.Model ?? '').trim();
    const loc = reason === 'location' ? rawLocOf(line) : locOf(line);
    const k = `${itemKey(manufacturer, model)}|${reason}${reason === 'location' ? `|${loc}` : ''}`;
    const existing = excludedByKey.get(k);
    if (existing) {
      existing.dtoolsQty = round(existing.dtoolsQty + num(line.Quantity));
      existing.dtoolsSiItemIds.push(String(line.SIItemId));
      if (loc && !existing.dtoolsLocations.includes(loc)) existing.dtoolsLocations.push(loc);
      continue;
    }
    const row = cat.resolve(manufacturer, model, line.PartNumber);
    if (row?.discontinued && reason === 'keep') {
      const n = (note ?? '').trim();
      discontinued.push({
        manufacturer, model, catalogProductId: row.id, onDrawings: false, inDtools: true,
        resolved: n !== '', resolution: n ? 'keep' : null, keepNote: n || null,
      });
    }
    const l: ScrubLine = {
      lineKey: `${itemKey(manufacturer, model)}|EXCLUDED${reason === 'location' ? `|${loc}` : ''}`,
      category: 'not_drawn_keep', code: null, excluded: reason,
      manufacturer, model, description: String(line.Description ?? '').trim(),
      catalogProductId: row?.id ?? null, discontinued: !!row?.discontinued, isOfe: !!line.IsOfe,
      refTags: [], sheets: [], placedIn: [], itemIds: [],
      drawingQty: 0, dtoolsQty: round(num(line.Quantity)),
      dtoolsSiItemIds: [String(line.SIItemId)], dtoolsLocations: loc ? [loc] : [], dtoolsByLocation: [],
      engineerNote: (note ?? '').trim(),
    };
    excludedByKey.set(k, l);
    lines.push(l);
  }

  lines.sort(lineOrder);
  const counts: ScrubResult['counts'] = {
    changed: 0, pending: 0, validated: 0, not_drawn_keep: 0, byCode: {},
    discontinuedOpen: discontinued.filter((d) => !d.resolved).length,
  };
  for (const l of lines) {
    counts[l.category]++;
    if (l.code && l.category !== 'pending') counts.byCode[l.code] = (counts.byCode[l.code] ?? 0) + 1;
  }

  return {
    meta: { ...meta, sheetsDone, sheetsTotal: log.sheets.length, perLocation },
    counts,
    discontinued: discontinued.sort((a, b) => Number(a.resolved) - Number(b.resolved) || a.manufacturer.localeCompare(b.manufacturer)),
    lines,
    warnings,
    laborSummary,
    miscAllocations: [...miscAllocMap.values()]
      .map((a) => ({ ...a, qty: round(a.qty), amount: money(a.amount) }))
      .sort((a, b) => a.location.localeCompare(b.location, undefined, { numeric: true })),
    dtoolsLocations: sortNat(uniq([...locationNames.values()].filter(Boolean))),
    locationSummary: [...locSummary.values()].filter((e) => e.location)
      .sort((a, b) => a.location.localeCompare(b.location, undefined, { numeric: true })),
    unplaced,
  };
}

/** Code for a drawing-only product: REP / MISC when the engineer said so, else ADD. */
function engineerAddCode(items: DwItem[], refsById: Map<string, DwRef>): Code {
  if (items.some((i) => i.replaces_item_key || i.scrub_code === 'REP')) return 'REP';
  if (items.some((i) => i.scrub_code === 'MISC' || refsById.get(i.ref_id)?.kind === 'misc')) return 'MISC';
  return 'ADD';
}

function locationBreakdown(draw: Map<string, number>, dt: Map<string, number>) {
  const locs = sortNat(uniq([...draw.keys(), ...dt.keys()]));
  return locs.map((location) => ({
    location: location || '(no location)',
    drawingQty: round(draw.get(location) ?? 0),
    dtoolsQty: round(dt.get(location) ?? 0),
  }));
}

const CODE_ORDER: (Code | null)[] = ['REP', 'ADD', 'REM', 'QTY', 'MISC', 'OFE', 'BBO', 'VAL', null];
const CATEGORY_ORDER: Category[] = ['changed', 'pending', 'validated', 'not_drawn_keep'];
function lineOrder(a: ScrubLine, b: ScrubLine): number {
  return CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) ||
    CODE_ORDER.indexOf(a.code) - CODE_ORDER.indexOf(b.code) ||
    (a.refTags[0] ?? '~').localeCompare(b.refTags[0] ?? '~', undefined, { numeric: true }) ||
    a.manufacturer.localeCompare(b.manufacturer) || a.model.localeCompare(b.model);
}
