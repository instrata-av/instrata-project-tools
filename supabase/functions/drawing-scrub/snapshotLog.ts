// Drawings + BoM Scrub v0.2: a CAD snapshot as the comparison's drawing log.
// Pure (no I/O), so the function and the Node fixture scripts share it.
//
// The snapshot (app/src/lib/cadSnapshot/snapshot.ts) gives drawing lines with
// products as written in CAD ("Samusung QB55C", "Extron MLC Plus 200"). Each
// product is matched to a live D-Tools line first, so the comparison sees the
// same manufacturer + model on both sides:
//   1. a D-Tools model or part number inside the CAD text ("QB55C" in
//      "Samusung QB55C"), longest first;
//   2. the CAD model as the start of a D-Tools model ("AD-P6T" → "AD-P6T-BK");
//   3. the CAD text, less its first word, inside a same-manufacturer D-Tools
//      description ("MLC Plus 200" in "MLC Plus 200 …" of Extron 60-1470-02).
// Otherwise the first word is taken as the manufacturer and the rest as the
// model; the comparison then tries the catalog, and an unmatched product is an
// addition (ADD).
//
// Line notes (dw_line_notes) and Remarks prefixes give REP / OFE / BBO / KEEP
// and the note text; a note typed in Project Tools wins over a remark.
import type { DrawingLog, DtLine, DwItem, DwPlacement, DwRef, DwRoom, DwSheet } from './compare.ts';

export interface SnapshotDrawingLine {
  source: 'equipment' | 'mount' | 'rack' | 'premade';
  ref: string;
  product: string;
  qtyEach: number;
  instances: number;
  qty: number;
  rooms: Record<string, number>;
  remark: { code: 'REP' | 'OFE' | 'BBO' | 'KEEP' | 'NOTE'; replaces?: string; text: string } | null;
  description: string;
}
export interface LineNote {
  line_key: string;
  code: 'REP' | 'OFE' | 'BBO' | 'KEEP' | 'NOTE';
  reason: string | null;
  replaces_item_key: string | null;
  note: string | null;
}
export interface Resolved { manufacturer: string; model: string; how: 'dtools_model' | 'dtools_prefix' | 'dtools_description' | 'dtools_lookalike' | 'guess' }

const norm = (s: unknown) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const upperKey = (s: string | null | undefined) => String(s ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
export const productKey = (manufacturer: string, model: string) => `${upperKey(manufacturer)}|${upperKey(model)}`;
const natSort = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** Match one CAD product string to a D-Tools line (see the header for the order). */
export function resolveProduct(product: string, dtLines: DtLine[]): Resolved {
  const n = norm(product);
  const words = product.trim().split(/\s+/);
  const lines = dtLines.filter((l) => Number(l.TypeId) === 1);

  let best: { line: DtLine; len: number } | null = null;
  for (const l of lines) {
    for (const k of [norm(l.Model), norm(l.PartNumber)]) {
      if (k.length >= 3 && n.includes(k) && (!best || k.length > best.len)) best = { line: l, len: k.length };
    }
  }
  if (best) return { manufacturer: String(best.line.Manufacturer ?? '').trim(), model: String(best.line.Model ?? '').trim(), how: 'dtools_model' };

  // The CAD model starts a D-Tools model ("AD-C6T" → "AD-C6T-LP"), or, when long
  // enough to be safe, sits inside one ("ADP-DAO-AU-0X2" → "AUD-ADPDAOAU0X2").
  const last = norm(words.at(-1));
  if (last.length >= 4) {
    const hit = lines.find((l) => norm(l.Model).startsWith(last))
      ?? (last.length >= 6 ? lines.find((l) => norm(l.Model).includes(last) || norm(l.PartNumber).includes(last)) : undefined);
    if (hit) return { manufacturer: String(hit.Manufacturer ?? '').trim(), model: String(hit.Model ?? '').trim(), how: 'dtools_prefix' };
  }

  const first = norm(words[0]);
  const rest = norm(words.slice(1).join(' '));
  if (first.length >= 2 && rest.length >= 4) {
    const hit = lines.find((l) => norm(l.Manufacturer).startsWith(first) && norm(l.Description).includes(rest));
    if (hit) return { manufacturer: String(hit.Manufacturer ?? '').trim(), model: String(hit.Model ?? '').trim(), how: 'dtools_description' };
  }

  // Digit/letter look-alikes typed into CAD: "unDX210+" for "unDX2IO+".
  const fold = (s: unknown) => norm(s).replace(/0/g, 'O').replace(/1/g, 'I');
  const nf = fold(product);
  let lookalike: { line: DtLine; len: number } | null = null;
  for (const l of lines) {
    const k = fold(l.Model);
    if (k.length >= 5 && /\d/.test(norm(l.Model) + norm(product)) && nf.includes(k) && (!lookalike || k.length > lookalike.len)) lookalike = { line: l, len: k.length };
  }
  if (lookalike) return { manufacturer: String(lookalike.line.Manufacturer ?? '').trim(), model: String(lookalike.line.Model ?? '').trim(), how: 'dtools_lookalike' };

  // No D-Tools match: split at a manufacturer D-Tools knows ("Middle Atlantic U1V"),
  // else at the first word.
  const mfrs = [...new Set(lines.map((l) => String(l.Manufacturer ?? '').trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  const known = mfrs.find((m) => product.trim().toUpperCase().startsWith(`${m.toUpperCase()} `));
  if (known) return { manufacturer: known, model: product.trim().slice(known.length).trim(), how: 'guess' };
  return { manufacturer: words.length > 1 ? words[0] : '', model: words.length > 1 ? words.slice(1).join(' ') : product.trim(), how: 'guess' };
}

/** D-Tools marks every line of this product owner furnished. */
function dtoolsAllOfe(r: Resolved, dtLines: DtLine[]): boolean {
  if (r.how === 'guess') return false;
  const same = dtLines.filter((l) => Number(l.TypeId) === 1 && norm(l.Manufacturer) === norm(r.manufacturer) && norm(l.Model) === norm(r.model));
  return same.length > 0 && same.every((l) => !!l.IsOfe);
}

/**
 * The drawing log compare.ts expects, built from a snapshot:
 *   one reference per schedule reference, one item per drawing line, one
 *   placement per reference (count = instances) in a stand-in room whose
 *   number lists the real rooms ("113, 114, 116"), and one stand-in sheet that
 *   is "done" once the set is marked complete.
 */
export function snapshotToLog(args: {
  lines: SnapshotDrawingLine[];
  takenAt: string;
  setComplete: boolean;
  notes: LineNote[];
  dtLines: DtLine[];
  base: Pick<DrawingLog, 'marks' | 'decisions' | 'locationMap'>;
}): { log: DrawingLog; resolved: Map<string, Resolved> } {
  const { lines, takenAt, setComplete, notes, dtLines, base } = args;
  const notesByKey = new Map(notes.map((n) => [n.line_key, n]));
  const resolved = new Map<string, Resolved>();
  const refs: DwRef[] = [];
  const items: DwItem[] = [];
  const placements: DwPlacement[] = [];
  const rooms: DwRoom[] = [];
  const sheets: DwSheet[] = [{ id: 'snapshot', number: 'SNAPSHOT', work_status: setComplete ? 'done' : 'in_progress' }];

  const refIds = new Map<string, string>();
  const refFor = (l: SnapshotDrawingLine) => {
    const key = `${l.source === 'premade' ? 'P' : l.source === 'rack' ? 'R' : 'E'}:${l.ref}`;
    let id = refIds.get(key);
    if (!id) {
      id = `ref:${key}`;
      refIds.set(key, id);
      refs.push({ id, kind: l.source === 'premade' ? 'premade_cable' : 'equipment', tag: l.ref, description: l.description });
    }
    return id;
  };

  lines.forEach((l, i) => {
    if (!(l.qty > 0)) return;
    const r = resolved.get(l.product) ?? resolveProduct(l.product, dtLines);
    resolved.set(l.product, r);
    const refId = refFor(l);
    const note = notesByKey.get(productKey(r.manufacturer, r.model));
    const remark = l.remark;
    // A note typed in Project Tools wins; otherwise the Remarks prefix.
    const code = note?.code ?? (remark && remark.code !== 'NOTE' ? remark.code : null);
    const replaces = code === 'REP'
      ? (note?.replaces_item_key ?? (remark?.replaces ? replacesKey(remark.replaces, dtLines) : null))
      : null;
    const text = [note?.note?.trim(), !note && remark?.text ? remark.text : ''].filter(Boolean).join(' · ') || null;

    // One placement per reference (all lines of a reference share its tag count),
    // in a stand-in room listing the real rooms.
    const placementId = `pl:${refId}`;
    if (!placements.some((p) => p.id === placementId)) {
      const roomId = `room:${placementId}`;
      const roomList = Object.keys(l.rooms).sort(natSort);
      rooms.push({
        id: roomId,
        room_number: roomList.length ? (roomList.length > 6 ? `${roomList.slice(0, 6).join(', ')}…` : roomList.join(', ')) : l.ref,
        room_name: l.ref, typical_id: null, dtools_location: null,
      });
      placements.push({ id: placementId, ref_id: refId, typical_id: null, room_id: roomId, count: l.instances });
    }

    items.push({
      id: `line:${i}`,
      ref_id: refId,
      catalog_product_id: null,
      manufacturer: r.manufacturer,
      model: r.model,
      description: l.description,
      // Per placement instance: qty = qtyEach × instances.
      qty_per_instance: l.qtyEach,
      unit_cost: null,
      // OFE: a note or remark says so, or (with no note) the schedule description
      // or D-Tools does.
      is_ofe: code === 'OFE' || (!code && (/\bOFE\b/i.test(l.description) || dtoolsAllOfe(r, dtLines))),
      by_others: code === 'BBO',
      scrub_code: code === 'REP' ? 'REP' : null,
      replaces_item_key: replaces,
      replaces_reason: code === 'REP' ? (note?.reason ?? 'other') : null,
      keep_note: code === 'KEEP' ? (text ?? 'keep') : null,
      // The snapshot is the engineer's statement of what's drawn.
      validated_at: takenAt,
      notes: text,
    });
  });

  // KEEP on a product that isn't drawn (spares, licenses, head-end gear): "keep, not drawn".
  const drawnKeys = new Set(items.map((i) => productKey(i.manufacturer, i.model)));
  const marks = [...base.marks];
  for (const n of notes) {
    if (n.code !== 'KEEP' || drawnKeys.has(n.line_key)) continue;
    const [manufacturer, ...rest] = n.line_key.split('|');
    marks.push({ manufacturer, model: rest.join('|'), mark: 'not_drawn_keep', note: n.note ?? 'Kept, not drawn' });
  }

  return {
    log: {
      sheets, typicals: [], rooms, refs, items, placements, placementSheets: [], marks, decisions: base.decisions, locationMap: base.locationMap,
      // Nothing in CAD itemizes a D-Tools misc allocation, so in snapshot mode it's set aside.
      unclaimedMiscExcluded: true,
    },
    resolved,
  };
}

/** "Biamp ENT-LF-CTO" from a REP remark → the D-Tools line's 'MANUFACTURER|MODEL' when it matches one. */
function replacesKey(text: string, dtLines: DtLine[]): string {
  const r = resolveProduct(text, dtLines);
  return productKey(r.manufacturer, r.model);
}
