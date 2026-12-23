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

  const active = [...draft.items].sort((a, b) => Number(!!a.ownerFurnished) - Number(!!b.ownerFurnished));
  let nextSort = Math.max(-1, ...draft.items.map((i) => i.sortOrder)) + 1;

  for (const [key, change] of byKey) {
    if (change.qty === 0 && change.rooms.every((r) => r.qty === 0)) continue;
    const line = active.find((l) => productKey(l.manufacturer, l.model) === key);
    const mark: SubmittalCoMark = { co: co.number, qty: change.qty, rooms: change.rooms };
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
  const state = status === 'Pending' ? ' · Pending' : status === 'Rejected' ? ' · Rejected' : '';
  return `${qty} · ${mark.co}${state}`;
}
