// Include in package: put a change order's lines into the open Draft
// revision, and take exactly those changes back out again.
//
// Works for pending and approved COs alike. Each touched line records a
// SubmittalCoMark (what the CO did to it), which is how the builder and PDF
// tag the line and how unticking undoes it. Pure: returns a plan the store
// applies, so it can be tested on its own.
//
// Rules (agreed Dec 23):
//   * Added: raise the matching line's quantity and room counts, or add a
//     new line when the Draft doesn't have the product.
//   * Removed: lower the quantity and room counts; if nothing is left, the
//     line moves to Excluded items tagged with the CO (easy to restore).
//   * Matching is by manufacturer + model; CO lines don't say which copy, so
//     the Instrata-supplied line is used before an owner-furnished one.

import type {
  ChangeOrderItem, ItemCategory, ProjectChangeOrder, Submittal, SubmittalCoMark, SubmittalItem,
  SubmittalItemLocation,
} from '../types';
import { EXCLUDED_MANUFACTURERS } from './submittalExclusions';
import { productKey } from './submittalChanges';

const EXCLUDED_MFRS = new Set(EXCLUDED_MANUFACTURERS.map((m) => m.toLowerCase()));

/** CO lines that belong in a submittal: products, not house manufacturers. */
export function coProductLines(co: ProjectChangeOrder): ChangeOrderItem[] {
  return (co.items ?? []).filter((i) =>
    i.itemType === 'Product' && !!i.model.trim() && !EXCLUDED_MFRS.has(i.manufacturer.trim().toLowerCase())
    && (i.changeType === 'Added' || i.changeType === 'Removed') && i.qty > 0);
}

/** True when any line of the revision (active or excluded) carries this CO. */
export function isCoInRevision(rev: Submittal | undefined, coNumber: string): boolean {
  if (!rev) return false;
  return [...rev.items, ...(rev.removedItems ?? [])].some((l) => l.coMarks?.some((m) => m.co === coNumber));
}

export interface CoPlan {
  /** Changed fields per existing line. */
  updates: { id: string; patch: Partial<SubmittalItem> }[];
  /** New lines (ids assigned by the caller). */
  inserts: Omit<SubmittalItem, 'id'>[];
  /** Existing lines to delete (lines the CO created, on undo). */
  deletes: string[];
  /** Readable notes on what couldn't be applied. */
  notes: string[];
}

function addRooms(base: SubmittalItemLocation[], delta: SubmittalItemLocation[]): SubmittalItemLocation[] {
  const map = new Map(base.map((l) => [l.room, l.qty]));
  for (const d of delta) map.set(d.room, (map.get(d.room) ?? 0) + d.qty);
  return [...map].filter(([, q]) => q > 0).map(([room, qty]) => ({ room, qty }));
}

const negate = (rooms: SubmittalItemLocation[]) => rooms.map((r) => ({ room: r.room, qty: -r.qty }));

/**
 * Plan putting a CO's lines into a Draft. `categoryFor` picks a category for
 * new lines (from the BoM when it knows the product).
 */
export function planApplyCo(
  draft: Submittal,
  co: ProjectChangeOrder,
  categoryFor: (manufacturer: string, model: string) => ItemCategory,
): CoPlan {
  const plan: CoPlan = { updates: [], inserts: [], deletes: [], notes: [] };
  if (isCoInRevision(draft, co.number)) return plan;

  // Net change per product, with the rooms it lands in.
  const byKey = new Map<string, { sample: ChangeOrderItem; qty: number; rooms: SubmittalItemLocation[] }>();
  for (const i of coProductLines(co)) {
    const key = productKey(i.manufacturer, i.model);
    const sign = i.changeType === 'Added' ? 1 : -1;
    const e = byKey.get(key) ?? { sample: i, qty: 0, rooms: [] };
    e.qty += sign * i.qty;
    if (i.changeType === 'Added' && i.description) e.sample = i;
    e.rooms = addRoomsSigned(e.rooms, [{ room: i.location || 'Unassigned', qty: sign * i.qty }]);
    byKey.set(key, e);
  }

  const rev = draft.revNumber ?? 0;
  const active = [...draft.items].sort((a, b) => Number(!!a.ownerFurnished) - Number(!!b.ownerFurnished));
  let nextSort = Math.max(-1, ...draft.items.map((i) => i.sortOrder)) + 1;

  for (const [key, change] of byKey) {
    if (change.qty === 0 && change.rooms.every((r) => r.qty === 0)) continue;
    const line = active.find((l) => productKey(l.manufacturer, l.model) === key);
    const mark: SubmittalCoMark = { co: co.number, qty: change.qty, rooms: change.rooms, rev };
    const { manufacturer, model, description } = change.sample;

    if (!line) {
      if (change.qty <= 0) {
        plan.notes.push(`${manufacturer} ${model}: ${co.number} removes it, but it isn't in Rev ${draft.revNumber ?? 0}.`);
        continue;
      }
      plan.inserts.push({
        submittalId: draft.id, manufacturer, model, description,
        category: categoryFor(manufacturer, model), qty: change.qty,
        locations: change.rooms.filter((r) => r.qty > 0), notes: '', sortOrder: nextSort++,
        ownerFurnished: false, approvalState: 'pending', fromBom: false,
        coMarks: [{ ...mark, rooms: change.rooms.filter((r) => r.qty > 0), created: true }],
      });
      continue;
    }

    const marks = [...(line.coMarks ?? [])];
    if (line.qty + change.qty <= 0) {
      // Nothing left: keep its quantity for a clean restore, move it to Excluded.
      plan.updates.push({
        id: line.id,
        patch: {
          removedAt: new Date().toISOString(), removedByName: co.number,
          coMarks: [...marks, { ...mark, qty: -line.qty, rooms: negate(line.locations), excluded: true }],
        },
      });
      if (line.qty + change.qty < 0) {
        plan.notes.push(`${manufacturer} ${model}: ${co.number} removes ${-change.qty}, but Rev ${draft.revNumber ?? 0} has ${line.qty}.`);
      }
      continue;
    }
    plan.updates.push({
      id: line.id,
      patch: { qty: line.qty + change.qty, locations: addRooms(line.locations, change.rooms), coMarks: [...marks, mark] },
    });
  }
  return plan;
}

function addRoomsSigned(base: SubmittalItemLocation[], delta: SubmittalItemLocation[]): SubmittalItemLocation[] {
  const map = new Map(base.map((l) => [l.room, l.qty]));
  for (const d of delta) map.set(d.room, (map.get(d.room) ?? 0) + d.qty);
  return [...map].filter(([, q]) => q !== 0).map(([room, qty]) => ({ room, qty }));
}

/** Plan taking a CO's changes back out of a Draft. */
export function planRemoveCo(draft: Submittal, coNumber: string): CoPlan {
  const plan: CoPlan = { updates: [], inserts: [], deletes: [], notes: [] };
  for (const line of [...draft.items, ...(draft.removedItems ?? [])]) {
    const mark = line.coMarks?.find((m) => m.co === coNumber);
    if (!mark) continue;
    const rest = (line.coMarks ?? []).filter((m) => m !== mark);
    if (mark.created && rest.length === 0) {
      plan.deletes.push(line.id);
      continue;
    }
    if (mark.excluded) {
      // Back from Excluded items, as it was.
      plan.updates.push({ id: line.id, patch: { removedAt: undefined, removedByName: undefined, coMarks: rest } });
      continue;
    }
    plan.updates.push({
      id: line.id,
      patch: {
        qty: Math.max(0, line.qty - mark.qty),
        locations: addRooms(line.locations, negate(mark.rooms)),
        coMarks: rest,
      },
    });
  }
  return plan;
}

/** Tag text for a line: "AVCO-1 · Pending", "+3 · AVCO-1", etc. */
export function coTag(mark: SubmittalCoMark, status: ProjectChangeOrder['status'] | undefined): string {
  const qty = mark.created ? 'Added' : mark.excluded ? 'Removed' : `${mark.qty > 0 ? '+' : '−'}${Math.abs(mark.qty)}`;
  if (mark.co === 'BoM') return `${qty} · BoM change`;
  const state = status === 'Pending' ? ' · Pending' : status === 'Rejected' ? ' · Rejected' : '';
  return `${qty} · ${mark.co}${state}`;
}

/** The mark "co" for a BoM change no change order explains. */
export const BOM_MARK = 'BoM';

/** A product as the D-Tools BoM has it now (from change detection). */
export interface BomTarget {
  manufacturer: string;
  model: string;
  description: string;
  /** 0 when the BoM no longer has it. */
  qty: number;
  rooms: SubmittalItemLocation[];
}

/**
 * Plan bringing the Draft's line for each product in line with the BoM (a
 * "changed with no change order" line the user chose to take in). Marked
 * BOM_MARK so the PDF can strike removals through and show "was 4".
 */
export function planApplyBomChanges(
  draft: Submittal,
  targets: BomTarget[],
  categoryFor: (manufacturer: string, model: string) => ItemCategory,
): CoPlan {
  const plan: CoPlan = { updates: [], inserts: [], deletes: [], notes: [] };
  const rev = draft.revNumber ?? 0;
  const active = [...draft.items].sort((a, b) => Number(!!a.ownerFurnished) - Number(!!b.ownerFurnished));
  let nextSort = Math.max(-1, ...draft.items.map((i) => i.sortOrder)) + 1;
  for (const t of targets) {
    const key = productKey(t.manufacturer, t.model);
    const line = active.find((l) => productKey(l.manufacturer, l.model) === key);
    if (!line) {
      if (t.qty <= 0) continue;
      plan.inserts.push({
        submittalId: draft.id, manufacturer: t.manufacturer, model: t.model, description: t.description,
        category: categoryFor(t.manufacturer, t.model), qty: t.qty, locations: t.rooms, notes: '',
        sortOrder: nextSort++, ownerFurnished: false, approvalState: 'pending', fromBom: true,
        coMarks: [{ co: BOM_MARK, qty: t.qty, rooms: t.rooms, created: true, rev }],
      });
      continue;
    }
    const marks = (line.coMarks ?? []).filter((m) => !(m.co === BOM_MARK && m.rev === rev));
    if (t.qty <= 0) {
      plan.updates.push({
        id: line.id,
        patch: {
          removedAt: new Date().toISOString(), removedByName: 'BoM change',
          coMarks: [...marks, { co: BOM_MARK, qty: -line.qty, rooms: negate(line.locations), excluded: true, rev }],
        },
      });
      continue;
    }
    // Signed per-room difference, so the mark can undo and print "was".
    const delta = addRoomsSigned(t.rooms, negate(line.locations));
    plan.updates.push({
      id: line.id,
      patch: {
        qty: t.qty, locations: t.rooms,
        coMarks: [...marks, { co: BOM_MARK, qty: t.qty - line.qty, rooms: delta, rev }],
      },
    });
  }
  return plan;
}

/**
 * Rev 0 set up from a BoM that already includes approved change orders
 * (spec §10.1 E5):
 *   * External COs: tag the lines they added (quantities unchanged, the BoM
 *     already has them) and add the lines they removed as excluded lines
 *     that print struck through in Rev 0;
 *   * Internal COs: hold their quantities back until Include in package.
 */
export function planTagRev0(rev0: Submittal, cos: ProjectChangeOrder[]): CoPlan {
  const plan: CoPlan = { updates: [], inserts: [], deletes: [], notes: [] };
  const rev = rev0.revNumber ?? 0;
  // Work on a copy so several COs touching one line add up.
  const lines = new Map(rev0.items.map((l) => [l.id, { ...l, coMarks: [...(l.coMarks ?? [])] }]));
  const touched = new Set<string>();
  const byKey = (key: string) => [...lines.values()]
    .sort((a, b) => Number(!!a.ownerFurnished) - Number(!!b.ownerFurnished))
    .find((l) => !l.removedAt && productKey(l.manufacturer, l.model) === key);
  let nextSort = Math.max(-1, ...rev0.items.map((i) => i.sortOrder)) + 1;

  for (const co of cos) {
    const internal = co.category === 'Internal';
    for (const i of coProductLines(co)) {
      const key = productKey(i.manufacturer, i.model);
      const room = { room: i.location || 'Unassigned', qty: i.qty };
      const line = byKey(key);
      if (i.changeType === 'Added') {
        if (!line) { plan.notes.push(`${i.manufacturer} ${i.model}: ${co.number} adds it, but the BoM doesn't have it.`); continue; }
        if (internal) {
          // Hold back: take the CO's quantity out of Rev 0.
          line.qty = Math.max(0, line.qty - i.qty);
          line.locations = addRooms(line.locations, [{ room: room.room, qty: -i.qty }]);
          if (line.qty === 0) line.removedAt = 'held';
        } else {
          const m = line.coMarks.find((x) => x.co === co.number);
          if (m) { m.qty += i.qty; m.rooms = addRoomsSigned(m.rooms, [room]); }
          else line.coMarks.push({ co: co.number, qty: i.qty, rooms: [room], rev });
        }
        touched.add(line.id);
      } else if (!internal) {
        // A removed product prints once in Rev 0, struck through.
        plan.inserts.push({
          submittalId: rev0.id, manufacturer: i.manufacturer, model: i.model, description: i.description,
          category: 'Other', qty: i.qty, locations: [room], notes: '', sortOrder: nextSort++,
          ownerFurnished: false, approvalState: 'pending', fromBom: false,
          removedAt: new Date().toISOString(), removedByName: co.number,
          coMarks: [{ co: co.number, qty: -i.qty, rooms: [{ room: room.room, qty: -i.qty }], excluded: true, created: true, rev }],
        });
      } else if (line) {
        // Internal removal held back: the product stays in Rev 0.
        line.qty += i.qty;
        line.locations = addRooms(line.locations, [room]);
        touched.add(line.id);
      }
    }
  }
  for (const id of touched) {
    const l = lines.get(id)!;
    if (l.removedAt === 'held') { plan.deletes.push(id); continue; }
    // A line whose whole quantity came from one CO reads "Added".
    const marks = l.coMarks.map((m) => (m.qty === l.qty && m.qty > 0 && l.coMarks.length === 1 ? { ...m, created: true } : m));
    plan.updates.push({ id, patch: { qty: l.qty, locations: l.locations, coMarks: marks } });
  }
  return plan;
}

/** Revise copies marks; stamp the revision on old marks that lack one. */
export function stampMarks(marks: SubmittalCoMark[] | undefined, rev: number): SubmittalCoMark[] | undefined {
  return marks?.map((m) => (m.rev === undefined ? { ...m, rev } : m));
}

/** Apply a plan to a revision's lines (active and excluded together).
 *  `newId` gives inserted lines their ids. */
export function applyPlanToLines(lines: SubmittalItem[], plan: CoPlan, newId: () => string): SubmittalItem[] {
  const patches = new Map(plan.updates.map((u) => [u.id, u.patch]));
  const del = new Set(plan.deletes);
  return [
    ...lines.filter((l) => !del.has(l.id)).map((l) => (patches.has(l.id) ? { ...l, ...patches.get(l.id) } : l)),
    ...plan.inserts.map((i) => ({ ...i, id: newId() })),
  ];
}
