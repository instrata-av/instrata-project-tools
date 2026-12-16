// CAD snapshot (spec v0.2 §4–§6): from a DXF read to what Project Tools keeps.
//
//   buildSnapshot(extract, previous?) → {
//     tags, references, schedules, sheets, revisions,
//     drawingLines   the drawing BoM, one line per product string per source,
//     checks         CAD problems to fix in the drawing,
//     diff           what changed since the previous snapshot,
//     stats
//   }
//
// Pure (no I/O). Product strings stay as written in CAD ("Samusung QB55C");
// matching them to D-Tools and the catalog happens in the drawing-scrub
// function, which has the live D-Tools lines.
import type { DxfExtract, DxfInsert } from './dxfReader.ts';
import { CAD_CONFIG, type CadConfig } from './config.ts';

// ── Output ───────────────────────────────────────────────────────────────────
export interface TagInstance { ref: string; id: string; room: string; block: string; layout: string; extra?: Record<string, string> }

export type LineSource = 'equipment' | 'mount' | 'rack' | 'premade';
/** A reason written in the schedule's Remarks (spec §5 convention 6). */
export interface RemarkNote { code: 'REP' | 'OFE' | 'BBO' | 'KEEP' | 'NOTE'; replaces?: string; text: string }

export interface DrawingLine {
  source: LineSource;
  /** Schedule reference (TV3, C1, 05…). */
  ref: string;
  /** Product as written in CAD, e.g. "Samusung QB55C". */
  product: string;
  /** Per instance of the reference (from "(2) Model"); 1 otherwise. */
  qtyEach: number;
  /** Tagged instances (unique IDs) for equipment / mounts; the schedule QTY for rack and pre-made rows. */
  instances: number;
  qty: number;
  /** Instances per room, from tag IDs ("211.1" → room 211). */
  rooms: Record<string, number>;
  remark: RemarkNote | null;
  description: string;
}

export interface ScheduleRow { ref: string; cells: Record<string, string> }
export interface Schedule { kind: keyof CadConfig['schedules']; title: string; layout: string; columns: string[]; rows: ScheduleRow[] }

export type CheckKind =
  | 'no_equipment_schedule' | 'tag_without_schedule' | 'schedule_never_tagged' | 'product_without_model'
  | 'premade_unscheduled' | 'premade_count' | 'schedule_tbd' | 'not_compared';
export interface CadCheck { kind: CheckKind; severity: 'error' | 'warning' | 'info'; ref: string | null; message: string }

export interface SnapshotDiff {
  previousTakenAt: string | null;
  added: string[];
  removed: string[];
  renamed: { from: string; to: string }[];
  qtyChanged: { ref: string; from: number; to: number }[];
  productsChanged: { ref: string; from: string[]; to: string[] }[];
}

export interface Snapshot {
  version: string;
  sheets: { number: string; title: string; layout: boolean }[];
  revisions: { rev: string; description: string }[];
  schedules: Schedule[];
  tags: TagInstance[];
  /** Per reference: unique instance IDs and the schedule's products. */
  references: { ref: string; ids: string[]; products: string[]; description: string; scheduled: boolean }[];
  drawingLines: DrawingLine[];
  checks: CadCheck[];
  diff: SnapshotDiff | null;
  stats: { lines: number; tags: number; uniqueTags: number; references: number; drawingLines: number; errors: number; warnings: number };
}

// ── Helpers ──────────────────────────────────────────────────────────────────
const up = (s: string) => s.trim().toUpperCase();
const natSort = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
const num = (s: string | undefined) => {
  const m = /-?\d+(\.\d+)?/.exec(String(s ?? ''));
  return m ? parseFloat(m[0]) : null;
};
/** A product string names a real model when it has a digit somewhere ("QB55C", "LS-91-D"). */
export const looksLikeModel = (s: string) => /\d/.test(s) && !/^\*?tbd\*?$/i.test(s.trim());
/** A model column's value: any digit, or a single part-number token (QIO-RMK, LSTU); not a series or a generic name. */
export const looksLikePartNumber = (s: string) =>
  !/\bseries\b/i.test(s) && (looksLikeModel(s) || /^[A-Z0-9][A-Z0-9+\-/.]{2,}$/.test(s.trim()));

/** "(2) QSC unDX210+" → 2 × "QSC unDX210+". */
export function splitProducts(cell: string): { product: string; qtyEach: number }[] {
  return cell.split(',').map((p) => p.trim()).filter(Boolean).map((p) => {
    const m = /^\((\d+(?:\.\d+)?)\)\s*(.+)$/.exec(p);
    return m ? { product: m[2].trim(), qtyEach: parseFloat(m[1]) } : { product: p, qtyEach: 1 };
  });
}

/** A schedule remark saying the row ships with another product. */
const INCLUDED_IN = /^included\s+(?:in|with)\s+(.+)$/i;

/** "REP: replaces Biamp ENT-LF-CTO (discontinued)", "OFE", "BBO", "KEEP: spares" → a note. */
export function parseRemark(text: string): RemarkNote | null {
  const t = text.trim();
  if (!t) return null;
  const m = /^(REP|OFE|BBO|KEEP)\b\s*[:-]?\s*(.*)$/i.exec(t);
  if (!m) return { code: 'NOTE', text: t };
  const code = m[1].toUpperCase() as RemarkNote['code'];
  const rest = m[2].trim();
  if (code === 'REP') {
    const r = /^(?:replaces\s+)?(.+?)(?:\s*\((.*)\))?$/i.exec(rest);
    return { code, replaces: r?.[1]?.trim() || undefined, text: r?.[2]?.trim() || rest };
  }
  return { code, text: rest };
}

/** The tables a snapshot uses, by title, with their header row turned into column names. */
function readSchedules(extract: DxfExtract, cfg: CadConfig): Schedule[] {
  const out: Schedule[] = [];
  for (const t of extract.tables) {
    const title = (t.rows[0] ?? []).find((c) => c.trim()) ?? '';
    const kind = (Object.keys(cfg.schedules) as (keyof CadConfig['schedules'])[]).find((k) => cfg.schedules[k].test(title));
    if (!kind) continue;
    // Header row: the first row (after the title) with two or more non-empty cells.
    const hi = t.rows.findIndex((r, i) => i > 0 && r.filter((c) => c.trim()).length >= 2);
    if (hi < 0) continue;
    const columns = t.rows[hi].map((c) => up(c));
    const rows: ScheduleRow[] = [];
    for (const r of t.rows.slice(hi + 1)) {
      if (!r.some((c) => c.trim())) continue;
      const cells: Record<string, string> = {};
      columns.forEach((c, i) => { if (c) cells[c] = (r[i] ?? '').trim(); });
      rows.push({ ref: (r[0] ?? '').trim(), cells });
    }
    out.push({ kind, title, layout: t.layout, columns, rows });
  }
  return out;
}

const col = (row: ScheduleRow, ...names: string[]) => {
  for (const n of names) for (const [k, v] of Object.entries(row.cells)) if (k === n || k.startsWith(n)) return v;
  return '';
};

// ── Build ────────────────────────────────────────────────────────────────────
export function buildSnapshot(extract: DxfExtract, previous?: { takenAt: string; references: Snapshot['references'] } | null, cfg: CadConfig = CAD_CONFIG): Snapshot {
  const schedules = readSchedules(extract, cfg);
  const checks: CadCheck[] = [];
  const isPlaceholder = (v: string) => cfg.placeholders.test(v.trim());

  // Tags.
  const tags: TagInstance[] = [];
  for (const ins of extract.inserts) {
    const def = cfg.tagBlocks.find((d) => d.block.test(ins.block));
    if (!def) continue;
    const ref = pick(ins, def.refAttribs);
    const id = pick(ins, def.idAttribs);
    if (!ref || !id || isPlaceholder(ref) || isPlaceholder(id)) continue;
    const extra: Record<string, string> = {};
    for (const a of def.extraAttribs ?? []) if (ins.attribs[a]) extra[a] = ins.attribs[a];
    tags.push({ ref: up(ref), id: up(id), room: up(id).split('.')[0], block: ins.block, layout: ins.layout, ...(Object.keys(extra).length ? { extra } : {}) });
  }

  // References: unique IDs per reference (the same device on plan + RCP counts once).
  const equipment = schedules.find((s) => s.kind === 'equipment');
  if (!equipment) checks.push({ kind: 'no_equipment_schedule', severity: 'error', ref: null, message: 'No equipment schedule table was found, so tags can\'t be turned into products.' });
  const schedByRef = new Map((equipment?.rows ?? []).filter((r) => r.ref).map((r) => [up(r.ref), r]));
  const idsByRef = new Map<string, Set<string>>();
  for (const t of tags) {
    if (!idsByRef.has(t.ref)) idsByRef.set(t.ref, new Set());
    idsByRef.get(t.ref)!.add(t.id);   // IDs are numbered per reference within a room
  }
  const references: Snapshot['references'] = [];
  const allRefs = [...new Set([...idsByRef.keys(), ...schedByRef.keys()])].sort(natSort);
  for (const ref of allRefs) {
    const row = schedByRef.get(ref);
    references.push({
      ref,
      ids: [...(idsByRef.get(ref) ?? [])].sort(natSort),
      products: row ? splitProducts(col(row, 'EQUIPMENT')).map((p) => `${p.qtyEach !== 1 ? `(${p.qtyEach}) ` : ''}${p.product}`) : [],
      description: row ? col(row, 'DESCRIPTION') : '',
      scheduled: !!row,
    });
  }

  // Drawing lines: equipment and mounts.
  const drawingLines: DrawingLine[] = [];
  for (const r of references) {
    const row = schedByRef.get(r.ref);
    if (!row) {
      if (r.ids.length) checks.push({ kind: 'tag_without_schedule', severity: 'error', ref: r.ref, message: `${r.ref} is tagged ${r.ids.length} time${r.ids.length === 1 ? '' : 's'} (${roomsLabel(r.ids)}) but has no row in the equipment schedule.` });
      continue;
    }
    if (r.ids.length === 0) {
      checks.push({ kind: 'schedule_never_tagged', severity: 'warning', ref: r.ref, message: `${r.ref} is in the equipment schedule but no tag uses it.` });
      continue;
    }
    const rooms: Record<string, number> = {};
    for (const id of r.ids) { const room = id.split('.')[0]; rooms[room] = (rooms[room] ?? 0) + 1; }
    const remark = parseRemark(col(row, 'REMARKS'));
    const n = r.ids.length;
    for (const p of splitProducts(col(row, 'EQUIPMENT'))) {
      if (!looksLikeModel(p.product)) {
        checks.push({ kind: 'product_without_model', severity: 'warning', ref: r.ref, message: `${r.ref}: "${p.product}" has no model number, so it can't be matched to D-Tools or the catalog.` });
        continue;
      }
      drawingLines.push({ source: 'equipment', ref: r.ref, product: p.product, qtyEach: p.qtyEach, instances: n, qty: p.qtyEach * n, rooms, remark, description: r.description });
    }
    // Mount: the explicit mount-model column, else Mounting when it names a product.
    const mountCol = col(row, 'MOUNT MODEL');
    const mounting = mountCol || col(row, 'MOUNTING').split(',')[0].trim();
    if (mounting && !cfg.mountDescription.test(mounting)) {
      for (const p of splitProducts(mounting)) {
        drawingLines.push({ source: 'mount', ref: r.ref, product: p.product, qtyEach: p.qtyEach, instances: n, qty: p.qtyEach * n, rooms, remark: null, description: `Mount for ${r.ref}` });
      }
    }
  }

  // Rack / accessory schedules and pre-made schedule: quantities from the table.
  for (const s of schedules.filter((x) => x.kind === 'rack' || x.kind === 'premade')) {
    for (const row of s.rows) {
      const mfr = col(row, 'MANUFACTURER');
      const model = col(row, 'MODEL');
      const qty = num(col(row, 'QTY'));
      const tbd = /tbd/i.test(`${mfr} ${model}`);
      const na = /^n\/?a$/i.test(model.trim()) || !model.trim();
      if (tbd) { checks.push({ kind: 'schedule_tbd', severity: 'warning', ref: row.ref, message: `${s.title}: ${row.ref} is still *TBD* (qty ${qty ?? '?'}).` }); continue; }
      if (na || qty === null) continue;
      // "Included in Listen Technologies LS-91-D package": ships with another
      // product, so D-Tools has no line of its own for it.
      const notes = col(row, 'NOTES', 'REMARKS');
      const inc = INCLUDED_IN.exec(notes.trim());
      if (inc) {
        checks.push({ kind: 'not_compared', severity: 'info', ref: row.ref, message: `${s.title}: ${row.ref} (${`${mfr} ${model}`.trim()}, qty ${qty}) is included with ${inc[1].trim()}, so it isn't compared with D-Tools.` });
        continue;
      }
      // A series or a generic name can't be matched to a D-Tools line; those are
      // usually bought out of the misc allocation, so they're listed, not compared.
      if (!looksLikePartNumber(model)) {
        checks.push({ kind: 'not_compared', severity: 'info', ref: row.ref, message: `${s.title}: ${row.ref} (${`${mfr} ${model}`.trim()}, qty ${qty}) names no model, so it isn't compared with D-Tools.` });
        continue;
      }
      const product = `${/^n\/?a$/i.test(mfr.trim()) ? '' : mfr} ${model}`.trim();
      drawingLines.push({
        source: s.kind === 'rack' ? 'rack' : 'premade', ref: row.ref, product, qtyEach: 1, instances: qty, qty,
        rooms: {}, remark: parseRemark(notes), description: col(row, 'TYPE') || s.title,
      });
    }
  }

  // Pre-made symbols vs the pre-made schedule.
  const premade = schedules.find((s) => s.kind === 'premade');
  const symbolCounts = new Map<string, number>();
  for (const ins of extract.inserts) {
    const def = cfg.premadeBlocks.find((d) => d.block.test(ins.block));
    if (!def) continue;
    const t = up(ins.attribs[def.typeAttrib] ?? '');
    if (t && !isPlaceholder(t)) symbolCounts.set(t, (symbolCounts.get(t) ?? 0) + 1);
  }
  for (const [type, count] of [...symbolCounts].sort((a, b) => natSort(a[0], b[0]))) {
    const row = premade?.rows.find((r) => up(r.ref) === type);
    if (!row) { checks.push({ kind: 'premade_unscheduled', severity: 'warning', ref: type, message: `Pre-made ${type} is drawn ${count} time${count === 1 ? '' : 's'} but isn't in the pre-made cable schedule.` }); continue; }
    const q = num(col(row, 'QTY'));
    if (q !== null && q !== count) checks.push({ kind: 'premade_count', severity: 'info', ref: type, message: `Pre-made ${type}: ${count} drawn, schedule says ${q}${/as.?needed/i.test(col(row, 'LENGTH')) ? ' (as-needed)' : ''}.` });
  }

  // Sheets and revisions.
  const index = schedules.find((s) => s.kind === 'index');
  const layoutNames = new Set(extract.layouts.map((l) => up(l.name)));
  const sheets = (index?.rows ?? []).filter((r) => r.ref).map((r) => ({ number: r.ref, title: col(r, 'SHEET TITLE', 'TITLE'), layout: layoutNames.has(up(r.ref)) }));
  if (!index) for (const l of extract.layouts) if (l.name !== 'Model') sheets.push({ number: l.name, title: '', layout: true });
  const rev = schedules.find((s) => s.kind === 'revisions');
  const revisions = (rev?.rows ?? []).filter((r) => r.ref).map((r) => ({ rev: r.ref, description: col(r, 'DESCRIPTION') }));

  const diff = previous ? diffReferences(previous.references, references, previous.takenAt) : null;
  return {
    version: extract.version,
    sheets, revisions, schedules, tags, references, drawingLines, checks: sortChecks(checks), diff,
    stats: {
      lines: extract.lines, tags: tags.length, uniqueTags: [...idsByRef.values()].reduce((s, x) => s + x.size, 0),
      references: references.length, drawingLines: drawingLines.length,
      errors: checks.filter((c) => c.severity === 'error').length, warnings: checks.filter((c) => c.severity === 'warning').length,
    },
  };
}

function pick(ins: DxfInsert, names: string[]): string {
  for (const n of names) { const v = ins.attribs[n]; if (v && v.trim()) return v.trim(); }
  return '';
}

function roomsLabel(ids: string[]): string {
  const rooms = [...new Set(ids.map((i) => i.split('.')[0]))].sort(natSort);
  return rooms.length > 6 ? `${rooms.slice(0, 6).join(', ')}…` : rooms.join(', ');
}

const SEVERITY = { error: 0, warning: 1, info: 2 } as const;
function sortChecks(c: CadCheck[]) {
  return c.sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity] || natSort(a.ref ?? '', b.ref ?? ''));
}

/**
 * What changed since the previous snapshot. A reference that disappeared and one
 * that appeared with the same products and the same IDs is a renumber.
 */
export function diffReferences(before: Snapshot['references'], after: Snapshot['references'], previousTakenAt: string | null): SnapshotDiff {
  const tagged = (rs: Snapshot['references']) => new Map(rs.filter((r) => r.ids.length || r.scheduled).map((r) => [r.ref, r]));
  const a = tagged(before);
  const b = tagged(after);
  const removed = [...a.keys()].filter((k) => !b.has(k));
  const added = [...b.keys()].filter((k) => !a.has(k));
  const sig = (r: Snapshot['references'][number]) => `${[...r.products].map(up).sort().join('|')}#${r.ids.join(',')}`;
  const loose = (r: Snapshot['references'][number]) => [...r.products].map(up).sort().join('|');
  const renamed: SnapshotDiff['renamed'] = [];
  for (const from of [...removed]) {
    const ra = a.get(from)!;
    const to = added.find((k) => sig(b.get(k)!) === sig(ra)) ??
      added.find((k) => loose(b.get(k)!) === loose(ra) && b.get(k)!.ids.length === ra.ids.length && ra.products.length > 0);
    if (to) {
      renamed.push({ from, to });
      removed.splice(removed.indexOf(from), 1);
      added.splice(added.indexOf(to), 1);
    }
  }
  const qtyChanged: SnapshotDiff['qtyChanged'] = [];
  const productsChanged: SnapshotDiff['productsChanged'] = [];
  for (const [ref, rb] of b) {
    const ra = a.get(ref);
    if (!ra) continue;
    if (ra.ids.length !== rb.ids.length) qtyChanged.push({ ref, from: ra.ids.length, to: rb.ids.length });
    if (loose(ra) !== loose(rb)) productsChanged.push({ ref, from: ra.products, to: rb.products });
  }
  return { previousTakenAt, added: added.sort(natSort), removed: removed.sort(natSort), renamed, qtyChanged, productsChanged };
}
