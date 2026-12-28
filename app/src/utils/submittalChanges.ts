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
  /** Its lines are in the package: in the open Draft (Include in package)
   *  or carried in the revision compared against. External approved COs
   *  count as included. */
  included: boolean;
  /** Its lines were put into the open Draft with Include in package. */
  inDraft: boolean;
  /** Include in package can be ticked / unticked here. */
  canInclude: boolean;
  /** Why it can't, when it can't. */
  includeBlocked?: string;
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
  /** Rooms in the BoM now (empty when it's gone): the Draft's target. */
  bomRooms: SubmittalItemLocation[];
  /** Already taken into the open Draft through Review changes. */
  inDraft: boolean;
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
  /** The open Draft revision, if any (where Include in package puts lines). */
  draft?: Submittal;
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
  const draft = opts.revisions.find((r) => r.status === 'Draft');
  const publishedOn = opts.project.dtoolsSyncDelta?.publishedOn;
  void opts.coSettings; // the lines' CO marks are the source of truth
  const marksIn = (rev: Submittal | undefined) => new Set(
    rev ? [...rev.items, ...(rev.removedItems ?? [])].flatMap((l) => (l.coMarks ?? []).map((m) => m.co)) : [],
  );
  const inDraftCos = marksIn(draft);
  const inBaselineCos = marksIn(baseline);
  // COs whose lines are in the synced BoM: approved and merged.
  const coByNumber = new Map(opts.changeOrders.map((c) => [c.number, c]));
  const inBom = (coNumber: string) => {
    if (coNumber === 'BoM') return true; // a BoM change mirrors the BoM itself
    const c = coByNumber.get(coNumber);
    return !!c && c.status === 'Approved' && !isApprovedUnmerged(c, publishedOn);
  };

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
    // Lines from COs that aren't in the BoM yet (pending, awaiting republish)
    // were added on purpose: compare the revision without them.
    const fromOutsideBom = (l.coMarks ?? []).filter((m) => !m.excluded && !inBom(m.co));
    const qty = l.qty - fromOutsideBom.reduce((t, m) => t + m.qty, 0);
    let rooms = l.locations;
    for (const m of fromOutsideBom) {
      const map = new Map(rooms.map((r) => [r.room, r.qty]));
      for (const r of m.rooms) map.set(r.room, (map.get(r.room) ?? 0) - r.qty);
      rooms = [...map].map(([room, q]) => ({ room, qty: q }));
    }
    // Removed by a change the BoM already reflects (an approved CO, or a BoM
    // change): gone from both sides, so it isn't a difference.
    if ((l.coMarks ?? []).some((m) => m.excluded && inBom(m.co))) continue;
    const excludedByOutside = (l.coMarks ?? []).some((m) => m.excluded && !inBom(m.co));
    if (excludedByOutside) {
      addTo(inRevision, key, l); // still in the BoM until the CO is approved
      continue;
    }
    if (qty === 0 && fromOutsideBom.some((m) => m.created)) continue;
    addTo(inRevision, key, { ...l, qty, locations: rooms });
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
    const inDraft = inDraftCos.has(co.number);
    const isIncluded = inDraft || inBaselineCos.has(co.number)
      || (co.category === 'External' && co.status === 'Approved');
    const base = {
      co, included: isIncluded, inDraft, alreadyInRevision: false, needsReview: false,
      canInclude: inDraft, includeBlocked: undefined as string | undefined,
    };

    if (co.status === 'Rejected') {
      // Untick stays available so a rejected CO's lines can come back out.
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
    const listed = productLines.map((item): CoLine => ({ item, state: 'listed', attributed: 0 }));
    if (co.status === 'Pending') {
      groups.push({ ...base, kind: 'pending', lines: listed, canInclude: !inBaselineCos.has(co.number) || inDraft });
      continue;
    }
    if (isApprovedUnmerged(co, publishedOn)) {
      groups.push({ ...base, kind: 'unmerged', lines: listed, canInclude: !inBaselineCos.has(co.number) || inDraft });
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
    const partial = coLines.some((l) => l.state === 'partial' || l.state === 'in_revision') && anyNew;
    const alreadyIn = !anyNew || inBaselineCos.has(co.number);
    groups.push({
      ...base,
      kind: co.category === 'Internal' ? 'internal' : 'external',
      lines: coLines,
      alreadyInRevision: alreadyIn && !inDraft,
      // Internal COs stay out until included, and included means in the Draft.
      needsReview: anyNew && !inDraft && !inBaselineCos.has(co.number) && co.category === 'External',
      canInclude: inDraft || (!alreadyIn && !partial),
      includeBlocked: !inDraft && partial ? `Part of ${co.number} is already in Rev ${baseline.revNumber ?? 0}; add the rest by hand.` : undefined,
    });
  }

  // ── What no CO explains ────────────────────────────────────────────────
  // Products already brought in line with the BoM in the open Draft.
  const draftBomKeys = new Set(
    draft ? [...draft.items, ...(draft.removedItems ?? [])]
      .filter((l) => l.coMarks?.some((m) => m.co === 'BoM' && (m.rev === undefined || m.rev === draft.revNumber)))
      .map((l) => productKey(l.manufacturer, l.model)) : [],
  );
  const noCo: NoCoLine[] = [];
  for (const key of delta.keys()) {
    const now = bomNow.get(key);
    const was = inRevision.get(key);
    const src = now ?? was!;
    noCo.push({
      key, manufacturer: src.manufacturer, model: src.model, description: src.description,
      change: !was ? 'added' : !now ? 'removed' : 'qty',
      before: was?.qty ?? 0, after: now?.qty ?? 0,
      rooms: roomsOf(now ?? was), bomRooms: roomsOf(now),
      inDraft: !isDraft && draftBomKeys.has(key),
    });
  }
  // Same total, different rooms (and no CO touched the product).
  for (const [key, now] of bomNow) {
    const was = inRevision.get(key);
    if (!was || delta.has(key) || touchedByCo.has(key) || now.qty !== was.qty || sameRooms(now, was)) continue;
    noCo.push({
      key, manufacturer: now.manufacturer, model: now.model, description: now.description,
      change: 'rooms', before: was.qty, after: now.qty, rooms: roomsOf(now), bomRooms: roomsOf(now),
      inDraft: !isDraft && draftBomKeys.has(key),
    });
  }
  noCo.sort((a, b) => a.manufacturer.localeCompare(b.manufacturer) || a.model.localeCompare(b.model));

  const noCoMode: NoCoMode = isDraft
    ? (baseline.followsBom ? 'hidden' : 'neutral')
    : opts.project.phase === 'Post-Sales' ? 'warning' : 'neutral';

  return {
    baseline,
    baselineIsDraft: isDraft,
    draft,
    groups,
    noCo: noCoMode === 'hidden' ? [] : noCo,
    noCoMode,
    needsReview: groups.some((g) => g.needsReview) || (!isDraft && noCoMode !== 'hidden' && noCo.some((n) => !n.inDraft)),
    needsRepublish: groups.some((g) => g.kind === 'unmerged'),
  };
}

/** COs and no-CO lines that Review changes offers: not yet in the Draft. */
export function reviewableItems(changes: PackageChanges): { cos: CoGroup[]; noCo: NoCoLine[] } {
  const cos = changes.groups.filter((g) =>
    !g.inDraft && g.canInclude
    && (g.kind === 'external' || g.kind === 'internal' || g.kind === 'pending' || g.kind === 'unmerged'));
  const noCo = changes.noCo.filter((n) => !n.inDraft);
  return { cos, noCo };
}
