// Phase D: what changed since the last package went out (spec §3.3, §3.7).
//
// Compares the synced D-Tools BoM to the latest submitted revision and
// explains each difference by change order. The BoM doesn't record which CO
// a row came from, so attribution matches the BoM change against each CO's
// own lines (change_order_items) by manufacturer + model:
//   * an approved CO's Added/Removed quantity is attributed only as far as the
//     BoM actually moved (qty split: base 4 + CO 2 = 6 shows "+2 · AVCO-3");
//   * a CO whose effect isn't in the difference is already in the revision;
//   * whatever no CO explains is "changed with no change order".
// Pending COs aren't in the BoM, so their lines are listed as they are.
//
// Read-only: nothing here changes the package. Building the next revision
// from these changes is Phase E.

import type {
  ChangeOrderItem, Project, ProjectBoMItem, ProjectChangeOrder, Submittal, SubmittalCoSetting,
  SubmittalItem, SubmittalItemLocation,
} from '../types';
import { EXCLUDED_MANUFACTURERS, isExcludedFromSubmittal } from './submittalExclusions';

const EXCLUDED_MFRS = new Set(EXCLUDED_MANUFACTURERS.map((m) => m.toLowerCase()));

/** Manufacturer + model, case- and space-insensitive. Owner-furnished copies
 *  share the key: CO lines don't say which copy they change. */
export function productKey(manufacturer: string, model: string): string {
  return `${manufacturer.trim().toLowerCase()}|||${model.trim().toLowerCase()}`;
}

export type CoGroupKind =
  | 'pending'      // not contracted; never in the package
  | 'external'     // approved, client-facing: needs a revision
  | 'internal'     // approved, internal: hidden until Include in package
  | 'unmerged'     // approved but not in the synced quote yet
  | 'no_impact'    // no product lines (labor, fees)
  | 'no_detail'    // D-Tools hasn't published the CO's lines to the API yet
  | 'rejected';

/** How one CO line relates to the revision being compared against. */
export type CoLineState =
  | 'new'          // the BoM moved by this line's quantity since the revision
  | 'partial'      // the BoM moved by part of it
  | 'in_revision'  // already reflected in the revision
  | 'listed';      // not compared (pending, unmerged, adjusted)

export interface CoLine {
  item: ChangeOrderItem;
  state: CoLineState;
  /** Signed quantity attributed to this CO (new/partial). */
  attributed: number;
}

export interface CoGroup {
  kind: CoGroupKind;
  co: ProjectChangeOrder;
  /** Product lines only (labor and house manufacturers left out). */
  lines: CoLine[];
  /** Internal COs: Include in package is on. */
  included: boolean;
  /** Approved COs: nothing of it is new since the revision. */
  alreadyInRevision: boolean;
  /** Has changes that belong in the next revision. */
  needsReview: boolean;
}

export type NoCoChange = 'added' | 'removed' | 'qty' | 'rooms';

export interface NoCoLine {
  key: string;
  manufacturer: string;
  model: string;
  description: string;
  change: NoCoChange;
  before: number;
  after: number;
  /** Rooms in the BoM now (added / qty / rooms) or in the revision (removed). */
  rooms: SubmittalItemLocation[];
}

/**
 * hidden:  a Draft Rev 0 that follows the BoM; differences aren't changes.
 * neutral: pre-sales after a submission, or comparing to a draft.
 * warning: post-sales, compared to a submitted revision: every change should
 *          have come through a CO.
 */
export type NoCoMode = 'hidden' | 'neutral' | 'warning';

export interface PackageChanges {
  /** The revision compared against: the latest submitted one, or the Draft
   *  when nothing has been submitted yet. */
  baseline: Submittal;
  baselineIsDraft: boolean;
  groups: CoGroup[];
  noCo: NoCoLine[];
  noCoMode: NoCoMode;
  /** Approved changes (or no-CO changes on a submitted package) that the
   *  next revision needs to take in. */
  needsReview: boolean;
  /** Approved COs not in the synced quote: republish in D-Tools. */
  needsRepublish: boolean;
}

/** Approved in D-Tools after the quote was last published: its lines can't
 *  be in the synced BoM yet. Same rule as the Project Quote's ghost rows. */
export function isApprovedUnmerged(co: ProjectChangeOrder, publishedOn?: string): boolean {
  if (co.status !== 'Approved' || !co.resolvedAt || !publishedOn) return false;
  const resolved = new Date(co.resolvedAt).getTime();
  const published = new Date(publishedOn).getTime();
  if (isNaN(resolved) || isNaN(published)) return false;
  return resolved > published;
}

const isProductLine = (i: ChangeOrderItem) =>
  i.itemType === 'Product' && !!i.model.trim() && !EXCLUDED_MFRS.has(i.manufacturer.trim().toLowerCase());

/** Signed quantity a CO line moves the BoM by. Adjusted / Other lines change
 *  price, not quantity. */
function signedQty(i: ChangeOrderItem): number {
  if (i.changeType === 'Added') return i.qty;
  if (i.changeType === 'Removed') return -i.qty;
  return 0;
}

/** CO numbers in their natural order (AVCO-2 before AVCO-10). */
const byNumber = (a: ProjectChangeOrder, b: ProjectChangeOrder) =>
  a.number.localeCompare(b.number, undefined, { numeric: true, sensitivity: 'base' });

interface Tally {
  manufacturer: string;
  model: string;
  description: string;
  qty: number;
  rooms: Map<string, number>;
}

function addTo(map: Map<string, Tally>, key: string, src: {
  manufacturer: string; model: string; description: string; qty: number; locations: SubmittalItemLocation[];
}) {
  const t = map.get(key) ?? {
    manufacturer: src.manufacturer, model: src.model, description: src.description, qty: 0, rooms: new Map(),
  };
  t.qty += src.qty;
  for (const l of src.locations) t.rooms.set(l.room, (t.rooms.get(l.room) ?? 0) + l.qty);
  map.set(key, t);
}

const roomsOf = (t: Tally | undefined): SubmittalItemLocation[] =>
  t ? [...t.rooms].filter(([, q]) => q !== 0).map(([room, qty]) => ({ room, qty })) : [];

function sameRooms(a: Tally, b: Tally): boolean {
  const norm = (t: Tally) => [...t.rooms].filter(([, q]) => q !== 0).map(([r, q]) => `${r}\u0000${q}`).sort().join('|');
  return norm(a) === norm(b);
}

/** Pick the revision to compare against: the newest one that left Draft, or
 *  the Draft if none has. */
export function baselineRevision(revisions: Submittal[]): { baseline: Submittal; isDraft: boolean } | null {
  const sorted = [...revisions].sort((a, b) => (b.revNumber ?? 0) - (a.revNumber ?? 0));
  const submitted = sorted.find((r) => r.status !== 'Draft');
  if (submitted) return { baseline: submitted, isDraft: false };
  return sorted[0] ? { baseline: sorted[0], isDraft: true } : null;
}

export function computePackageChanges(opts: {
  project: Pick<Project, 'phase' | 'dtoolsSyncDelta'>;
  revisions: Submittal[];
  bom: ProjectBoMItem[];
  changeOrders: ProjectChangeOrder[];
  coSettings: SubmittalCoSetting[];
}): PackageChanges | null {
  const picked = baselineRevision(opts.revisions);
  if (!picked) return null;
  const { baseline, isDraft } = picked;
  const publishedOn = opts.project.dtoolsSyncDelta?.publishedOn;
  const included = new Set(opts.coSettings.filter((c) => c.includeInPackage).map((c) => c.coNumber));

  // ── BoM now ────────────────────────────────────────────────────────────
  const bomNow = new Map<string, Tally>();
  for (const b of opts.bom) {
    if (isExcludedFromSubmittal(b)) continue;
    addTo(bomNow, productKey(b.manufacturer, b.model), b);
  }

  // ── The revision ───────────────────────────────────────────────────────
  // Lines the user removed still count: removing a line is a package
  // decision, not a BoM change. Lines added by hand that the BoM never had
  // aren't BoM changes either, so they're left out.
  const coKeys = new Set(opts.changeOrders.flatMap((co) => (co.items ?? []).filter(isProductLine)
    .map((i) => productKey(i.manufacturer, i.model))));
  const inRevision = new Map<string, Tally>();
  const lines: SubmittalItem[] = [...baseline.items, ...(baseline.removedItems ?? [])];
  for (const l of lines) {
    const key = productKey(l.manufacturer, l.model);
    if (!l.fromBom && !bomNow.has(key) && !coKeys.has(key)) continue;
    addTo(inRevision, key, l);
  }

  // Signed difference per product, consumed as COs explain it.
  const delta = new Map<string, number>();
  for (const key of new Set([...bomNow.keys(), ...inRevision.keys()])) {
    const d = (bomNow.get(key)?.qty ?? 0) - (inRevision.get(key)?.qty ?? 0);
    if (d !== 0) delta.set(key, d);
  }
  const touchedByCo = new Set<string>();

  // ── Change orders ──────────────────────────────────────────────────────
  const groups: CoGroup[] = [];
  for (const co of [...opts.changeOrders].sort(byNumber)) {
    const productLines = (co.items ?? []).filter(isProductLine);
    const isIncluded = co.category === 'Internal' ? included.has(co.number) : true;
    const base = { co, included: isIncluded, alreadyInRevision: false, needsReview: false };

    if (co.status === 'Rejected') {
      groups.push({ ...base, kind: 'rejected', lines: productLines.map((item) => ({ item, state: 'listed', attributed: 0 })) });
      continue;
    }
    if (!co.items) {
      groups.push({ ...base, kind: 'no_detail', lines: [] });
      continue;
    }
    if (productLines.length === 0) {
      groups.push({ ...base, kind: 'no_impact', lines: [] });
      continue;
    }
    if (co.status === 'Pending') {
      groups.push({ ...base, kind: 'pending', lines: productLines.map((item) => ({ item, state: 'listed', attributed: 0 })) });
      continue;
    }
    if (isApprovedUnmerged(co, publishedOn)) {
      groups.push({ ...base, kind: 'unmerged', lines: productLines.map((item) => ({ item, state: 'listed', attributed: 0 })) });
      continue;
    }

    // Approved and in the synced BoM: attribute what moved.
    const coLines: CoLine[] = productLines.map((item) => {
      const want = signedQty(item);
      if (want === 0) return { item, state: 'listed', attributed: 0 };
      const key = productKey(item.manufacturer, item.model);
      touchedByCo.add(key);
      const have = delta.get(key) ?? 0;
      if (have === 0 || Math.sign(have) !== Math.sign(want)) return { item, state: 'in_revision', attributed: 0 };
      const take = Math.sign(want) * Math.min(Math.abs(have), Math.abs(want));
      const left = have - take;
      if (left === 0) delta.delete(key); else delta.set(key, left);
      return { item, state: take === want ? 'new' : 'partial', attributed: take };
    });
    const anyNew = coLines.some((l) => l.state === 'new' || l.state === 'partial');
    groups.push({
      ...base,
      kind: co.category === 'Internal' ? 'internal' : 'external',
      lines: coLines,
      alreadyInRevision: !anyNew,
      needsReview: anyNew && isIncluded,
    });
  }

  // ── What no CO explains ────────────────────────────────────────────────
  const noCo: NoCoLine[] = [];
  for (const key of delta.keys()) {
    const now = bomNow.get(key);
    const was = inRevision.get(key);
    const src = now ?? was!;
    noCo.push({
      key, manufacturer: src.manufacturer, model: src.model, description: src.description,
      change: !was ? 'added' : !now ? 'removed' : 'qty',
      before: was?.qty ?? 0, after: now?.qty ?? 0,
      rooms: roomsOf(now ?? was),
    });
  }
  // Same total, different rooms (and no CO touched the product).
  for (const [key, now] of bomNow) {
    const was = inRevision.get(key);
    if (!was || delta.has(key) || touchedByCo.has(key) || now.qty !== was.qty || sameRooms(now, was)) continue;
    noCo.push({
      key, manufacturer: now.manufacturer, model: now.model, description: now.description,
      change: 'rooms', before: was.qty, after: now.qty, rooms: roomsOf(now),
    });
  }
  noCo.sort((a, b) => a.manufacturer.localeCompare(b.manufacturer) || a.model.localeCompare(b.model));

  const noCoMode: NoCoMode = isDraft
    ? (baseline.followsBom ? 'hidden' : 'neutral')
    : opts.project.phase === 'Post-Sales' ? 'warning' : 'neutral';

  return {
    baseline,
    baselineIsDraft: isDraft,
    groups,
    noCo: noCoMode === 'hidden' ? [] : noCo,
    noCoMode,
    needsReview: groups.some((g) => g.needsReview) || (!isDraft && noCoMode !== 'hidden' && noCo.length > 0),
    needsRepublish: groups.some((g) => g.kind === 'unmerged'),
  };
}
