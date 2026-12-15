// Drawings + BoM Scrub: the comparison (spec §6.2). Pure: no I/O, no Deno APIs,
// so the edge function and a Node fixture script can both run it.
//
// Input: the live D-Tools product lines, the catalog rows they and the drawing
// items match (with `discontinued`), and the drawing log for one set.
// Output: one ScrubLine per product (and side), classified Changed / Pending /
// Validated / Not drawn kept.
//
// Rules, in short:
//   * Products are joined by catalog product id, or by manufacturer + model when
//     a product isn't in the catalog. Matching follows Auto-Review's catalog
//     check (model, then part number, then description for the same manufacturer).
//   * Totals are compared at project level (D-4). A per-location breakdown is
//     added only when every room in the set has a D-Tools location.
//   * Drawing qty = Σ qty_per_instance × placement.count × (rooms of the typical, or 1).
//   * A D-Tools line missing from the drawings stays Pending while any sheet is
//     not done, unless the engineer confirmed the removal (confirm_rem mark).
//   * Every drawing item must be validated by the engineer before its line can be
//     Validated or Changed.

// ── Inputs ──────────────────────────────────────────────────────────────────

export interface DtLine {
  SIItemId?: string | null;
  TypeId?: number | string;
  Manufacturer?: string | null;
  Model?: string | null;
  PartNumber?: string | null;
  Description?: string | null;
  Quantity?: number | string | null;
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
export interface DwTypical { id: string; code: string; name: string }
export interface DwRoom { id: string; room_number: string | null; room_name: string; typical_id: string | null; dtools_location: string | null }
export interface DwRef { id: string; kind: 'equipment' | 'premade_cable' | 'adapter' | 'misc'; tag: string | null; description: string }
export interface DwItem {
  id: string;
  ref_id: string;
  catalog_product_id: string | null;
  manufacturer: string;
  model: string;
  description: string;
  qty_per_instance: number;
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
export interface DwMark { manufacturer: string; model: string; mark: 'not_drawn_keep' | 'confirm_rem'; note: string | null }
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
}

// ── Output ──────────────────────────────────────────────────────────────────

export type Code = 'VAL' | 'ADD' | 'REP' | 'REM' | 'QTY' | 'OFE' | 'MISC' | 'BBO';
export type Category = 'changed' | 'pending' | 'validated' | 'not_drawn_keep';
export type PendingReason = 'not_validated' | 'sheets_not_done' | 'discontinued';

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
  refTags: string[];
  sheets: string[];
  placedIn: string[];
  drawingQty: number;
  dtoolsQty: number;
  dtoolsSiItemIds: string[];
  dtoolsLocations: string[];
  replaces?: { manufacturer: string; model: string; reason: string | null };
  replacedBy?: { manufacturer: string; model: string }[];
  engineerNote: string;
  pendingReason?: PendingReason;
  ofeMismatch?: string;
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
const sameQty = (a: number, b: number) => Math.abs(a - b) < 0.0005;
const uniq = <T,>(xs: T[]) => [...new Set(xs)];
const sortNat = (xs: string[]) => [...xs].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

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
  dtLoc: Map<string, number>;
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
  const perLocation = log.rooms.length > 0 && log.rooms.every((r) => (r.dtools_location ?? '').trim() !== '');
  const placementsByRef = new Map<string, DwPlacement[]>();
  for (const p of log.placements) placementsByRef.set(p.ref_id, [...(placementsByRef.get(p.ref_id) ?? []), p]);
  const sheetsByPlacement = new Map<string, string[]>();
  for (const ps of log.placementSheets) {
    const s = sheetsById.get(ps.sheet_id);
    if (s) sheetsByPlacement.set(ps.placement_id, [...(sheetsByPlacement.get(ps.placement_id) ?? []), s.number]);
  }
  const marksByKey = new Map(log.marks.map((m) => [itemKey(m.manufacturer, m.model), m]));
  const decisionsByKey = new Map(log.decisions.map((d) => [d.line_key, d]));

  // Placement warnings (once per typical / ref).
  for (const t of log.typicals) {
    const placed = log.placements.some((p) => p.typical_id === t.id);
    if (placed && !(roomsByTypical.get(t.id)?.length)) warnings.push(`Typical ${t.code} has placements but no rooms, so it counts as 0.`);
  }
  for (const r of log.refs) {
    const hasItems = log.items.some((i) => i.ref_id === r.id);
    if (hasItems && !(placementsByRef.get(r.id)?.length)) warnings.push(`${r.tag ?? r.description ?? 'A misc reference'} isn't placed in any typical or room, so it counts as 0.`);
  }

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
        replacedOld: [], drawLoc: new Map(), dtSupplied: 0, dtOfe: 0, dtLines: [], dtLoc: new Map(),
      };
      products.set(key, p);
    }
    return p;
  };

  // REP: products being replaced (by 'MANUFACTURER|MODEL' of the old item).
  const replacedBy = new Map<string, DwItem[]>();   // product key of the old item → new items
  for (const it of log.items) {
    if (!it.replaces_item_key) continue;
    const [mfr, ...rest] = it.replaces_item_key.split('|');
    const model = rest.join('|');
    const oldKey = keyFor(cat.resolve(mfr, model), mfr, model);
    replacedBy.set(oldKey, [...(replacedBy.get(oldKey) ?? []), it]);
  }

  // ── D-Tools side ──
  const dtLines = productLines(dtAll);
  const notDrawnKept: { line: DtLine; mark: DwMark }[] = [];
  const drawnKeys = new Set<string>();
  for (const it of log.items) {
    const row = cat.get(it.catalog_product_id) ?? cat.resolve(it.manufacturer, it.model);
    drawnKeys.add(keyFor(row, it.manufacturer, it.model));
  }
  for (const line of dtLines) {
    const manufacturer = String(line.Manufacturer ?? '').trim();
    const model = String(line.Model ?? '').trim();
    const row = cat.resolve(manufacturer, model, line.PartNumber);
    const key = keyFor(row, manufacturer, model);
    const mark = marksByKey.get(itemKey(manufacturer, model));
    if (mark?.mark === 'not_drawn_keep' && !drawnKeys.has(key)) { notDrawnKept.push({ line, mark }); continue; }
    const p = productFor(row, manufacturer, model, String(line.Description ?? '').trim());
    const qty = num(line.Quantity);
    if (line.IsOfe) p.dtOfe += qty; else p.dtSupplied += qty;
    p.dtLines.push(line);
    if (!line.IsOfe) {
      const loc = locationNames.get(String(line.LocationId ?? '')) ?? '';
      p.dtLoc.set(loc, (p.dtLoc.get(loc) ?? 0) + qty);
    }
  }

  // ── Drawing side ──
  const itemPlacements = (it: DwItem) => placementsByRef.get(it.ref_id) ?? [];
  const placementQty = (pl: DwPlacement) => {
    if (pl.room_id) return num(pl.count);
    return num(pl.count) * (roomsByTypical.get(pl.typical_id ?? '')?.length ?? 0);
  };
  for (const it of log.items) {
    const row = cat.get(it.catalog_product_id) ?? cat.resolve(it.manufacturer, it.model);
    const p = productFor(row, it.manufacturer, it.model, it.description);
    // The old side of a replacement: shown on the REP-remove line, not counted.
    if (!it.replaces_item_key && replacedBy.has(p.key)) { p.replacedOld.push(it); continue; }
    let qty = 0;
    for (const pl of itemPlacements(it)) {
      const q = num(it.qty_per_instance) * placementQty(pl);
      qty += q;
      if (perLocation && !it.is_ofe && !it.by_others && it.scrub_code !== 'OFE' && it.scrub_code !== 'BBO') {
        const rooms = pl.room_id ? [roomsById.get(pl.room_id)].filter(Boolean) as DwRoom[] : roomsByTypical.get(pl.typical_id ?? '') ?? [];
        for (const r of rooms) {
          const loc = (r.dtools_location ?? '').trim();
          p.drawLoc.set(loc, (p.drawLoc.get(loc) ?? 0) + num(it.qty_per_instance) * num(pl.count));
        }
      }
    }
    if (it.by_others || it.scrub_code === 'BBO') { p.bbo.qty += qty; p.bbo.items.push(it); }
    else if (it.is_ofe || it.scrub_code === 'OFE') { p.ofe.qty += qty; p.ofe.items.push(it); }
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
          const rooms = roomsByTypical.get(pl.typical_id)?.length ?? 0;
          placedIn.add(`${t?.code ?? '?'} ×${rooms}${num(pl.count) !== 1 ? ` (${num(pl.count)} each)` : ''}`);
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
  const dtDescribe = (lines: DtLine[]) => ({
    dtoolsSiItemIds: lines.map((l) => String(l.SIItemId)),
    dtoolsLocations: sortNat(uniq(lines.map((l) => locationNames.get(String(l.LocationId ?? '')) ?? '').filter(Boolean))),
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
    const key = (code: Code | null) => lineKeyFor(dispMfr, dispModel, code);
    const keepNote = [...p.supplied.items, ...p.ofe.items, ...p.bbo.items]
      .map((i) => (i.keep_note ?? '').trim()).find(Boolean) ?? null;
    const isReplaced = replacedBy.has(p.key);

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
        ...base, ...d, ...dtDescribe(p.dtLines.filter((l) => !l.IsOfe)),
        lineKey: key('BBO'), code: 'BBO',
        category: !allValidated(p.bbo.items) ? 'pending' : changed ? 'changed' : 'validated',
        pendingReason: !allValidated(p.bbo.items) ? 'not_validated' : undefined,
        drawingQty: round(p.bbo.qty), dtoolsQty: round(covered),
      }));
    }

    // OFE: owner furnished. Changed only when D-Tools disagrees.
    if (p.ofe.qty > 0 || p.dtOfe > 0) {
      const d = describe(p.ofe.items);
      // Drawing OFE beyond D-Tools OFE that D-Tools carries as supplied.
      const asSupplied = Math.min(Math.max(0, p.ofe.qty - p.dtOfe), Math.max(0, tS - p.supplied.qty));
      tS -= asSupplied;
      const agrees = sameQty(p.ofe.qty, p.dtOfe);
      let ofeMismatch: string | undefined;
      if (!agrees) {
        ofeMismatch = asSupplied > 0
          ? `Owner furnished on the drawings; D-Tools carries ${round(asSupplied)} as supplied.`
          : `Drawings show ${round(p.ofe.qty)} owner furnished; D-Tools has ${round(p.dtOfe)} marked OFE.`;
      }
      const notValidated = p.ofe.items.length > 0 && !allValidated(p.ofe.items);
      lines.push(attachDecision({
        ...base, ...d, ...dtDescribe(p.dtLines.filter((l) => l.IsOfe)),
        lineKey: key('OFE'), code: 'OFE',
        category: notValidated ? 'pending' : agrees ? 'validated' : 'changed',
        pendingReason: notValidated ? 'not_validated' : undefined,
        ofeMismatch,
        drawingQty: round(p.ofe.qty), dtoolsQty: round(p.dtOfe + asSupplied),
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
          ...base, ...d, ...dtDescribe(p.dtLines.filter((l) => !l.IsOfe)),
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
    const dt = dtDescribe(p.dtLines.filter((l) => !l.IsOfe));
    const loc = perLocation ? locationBreakdown(p.drawLoc, p.dtLoc) : undefined;
    const rep = items.find((i) => i.replaces_item_key);
    const replaces = rep
      ? (() => {
          const [m, ...rest] = rep.replaces_item_key!.split('|');
          return { manufacturer: m, model: rest.join('|'), reason: rep.replaces_reason };
        })()
      : undefined;
    const confirmRem = marksByKey.get(itemKey(p.manufacturer, p.model))?.mark === 'confirm_rem' ||
      marksByKey.get(itemKey(dispMfr, dispModel))?.mark === 'confirm_rem';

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
      ...base, ...d, ...dt,
      lineKey: key(code), code, category, pendingReason,
      side: code === 'REP' ? 'add' : undefined,
      replaces,
      drawingQty: round(dS), dtoolsQty: round(tS),
      perLocation: loc,
    }));
  }

  // Not drawn, kept.
  for (const { line, mark } of notDrawnKept) {
    const manufacturer = String(line.Manufacturer ?? '').trim();
    const model = String(line.Model ?? '').trim();
    const existing = lines.find((l) => l.category === 'not_drawn_keep' && itemKey(l.manufacturer, l.model) === itemKey(manufacturer, model));
    if (existing) {
      existing.dtoolsQty = round(existing.dtoolsQty + num(line.Quantity));
      existing.dtoolsSiItemIds.push(String(line.SIItemId));
      continue;
    }
    const row = cat.resolve(manufacturer, model, line.PartNumber);
    if (row?.discontinued) {
      const note = (mark.note ?? '').trim();
      discontinued.push({
        manufacturer, model, catalogProductId: row.id, onDrawings: false, inDtools: true,
        resolved: note !== '', resolution: note ? 'keep' : null, keepNote: note || null,
      });
    }
    lines.push({
      lineKey: lineKeyFor(manufacturer, model, null).replace(/PENDING$/, 'KEEP'),
      category: 'not_drawn_keep', code: null,
      manufacturer, model, description: String(line.Description ?? '').trim(),
      catalogProductId: row?.id ?? null, discontinued: !!row?.discontinued,
      refTags: [], sheets: [], placedIn: [], itemIds: [],
      drawingQty: 0, dtoolsQty: round(num(line.Quantity)),
      ...dtDescribe([line]),
      engineerNote: (mark.note ?? '').trim(),
    });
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
