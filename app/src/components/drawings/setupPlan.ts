// Setup wizard (spec §7.0): the pure parts shared by its steps: drawing-location
// groups from the location map (step 1), misc decision keys (step 3) and the
// plan Generate writes (step 4). No React here (fast refresh needs component
// files to export only components).
import { natSort, type DrawingSetData, type LocationMapRow, type Ref, type RefItem, type SetupState, type Typical } from '../../lib/drawings';
import { canonicalLocation, roomsToAdd } from '../../lib/drawingSetup';
import type { MiscAllocation, ScrubLine, ScrubResult } from '../../lib/drawingScrub';

const up = (s: string | null | undefined) => String(s ?? '').trim().toUpperCase();
/** D-Tools misc allocation lines (same test as compare.ts isMiscLine). */
const isMiscModel = (model: string, description: string) =>
  /\bmisc(ellaneous)?\b.*\b(hardware|cables?|connectors?)\b/i.test(`${model} ${description}`);

export interface Group {
  key: string;            // upper-cased canonical location
  canonical: string;
  rows: LocationMapRow[];
  typical: Typical | null;
  status: 'pending' | 'verified';
}

/** Map rows grouped by the drawing location they fold into (excluded rows left out). */
export function locationGroups(data: Pick<DrawingSetData, 'locationMap' | 'typicals'>): Group[] {
  const byKey = new Map<string, Group>();
  for (const r of data.locationMap) {
    if (r.status === 'excluded') continue;
    const canonical = canonicalLocation(r.dtoolsLocation, r.segmentRoles);
    const key = up(canonical);
    const g = byKey.get(key) ?? { key, canonical, rows: [], typical: null, status: 'verified' as const };
    g.rows.push(r);
    if (r.status === 'pending') g.status = 'pending';
    byKey.set(key, g);
  }
  for (const g of byKey.values()) {
    // Only a typical at exactly this location: after a role change splits a
    // group, the old typical stays with the part that kept its location.
    const here = data.typicals.filter((t) => up(t.dtoolsLocation) === g.key);
    g.typical = here.find((t) => g.rows.some((r) => r.typicalId === t.id)) ?? here[0] ?? null;
  }
  return [...byKey.values()].sort((a, b) => natSort(a.canonical, b.canonical));
}

export const miscKey = (a: Pick<MiscAllocation, 'location' | 'key'>) => `${a.location}||${a.key}`;

/** The typical a misc allocation maps to by default (its folded D-Tools location). */
export function defaultMiscTypical(a: MiscAllocation, typicals: { id: string; dtoolsLocation: string | null }[]): string | null {
  return typicals.find((t) => up(t.dtoolsLocation) === up(a.location))?.id ?? null;
}

/** Allocations still waiting for a ✓ or ✗ (claimed ones are already misc groups). */
export function openMisc(preview: ScrubResult | null, decisions: Record<string, unknown> | undefined) {
  return (preview?.miscAllocations ?? []).filter((a) => !a.claimedByRefId && !decisions?.[miscKey(a)]);
}

export interface PlannedPlacement { ref: Ref; item: RefItem; perRoom: number; rooms: number; dtoolsQty: number }
export interface LocationPlan {
  typical: Typical;
  roomsNew: { roomNumber: string | null; roomName: string }[];
  roomsExisting: number;
  placements: PlannedPlacement[];
  misc: MiscAllocation[];
  notReferenced: { line: ScrubLine; qty: number }[];
}
export interface GeneratePlan {
  locations: LocationPlan[];
  /** References whose D-Tools quantity sits in a location with no typical (excluded or unmapped). */
  unmapped: { ref: Ref; location: string; qty: number }[];
  /** References sharing a product with another new reference: placed by hand. */
  shared: { ref: Ref; with: string }[];
  miscExcluded: MiscAllocation[];
}

export function buildPlan(data: DrawingSetData, preview: ScrubResult | null, setup: SetupState | null): GeneratePlan {
  const typicals = [...data.typicals].sort((a, b) => a.sortOrder - b.sortOrder || natSort(a.code, b.code));
  const byLoc = new Map(typicals.filter((t) => t.dtoolsLocation).map((t) => [up(t.dtoolsLocation), t]));
  const plans = new Map<string, LocationPlan>(typicals.map((t) => {
    const existing = data.rooms.filter((r) => r.typicalId === t.id);
    return [t.id, {
      typical: t, roomsNew: roomsToAdd(t.code, t.name, t.roomCount ?? 1, existing), roomsExisting: existing.length,
      placements: [], misc: [], notReferenced: [],
    }];
  }));
  const unmapped: GeneratePlan['unmapped'] = [];
  const shared: GeneratePlan['shared'] = [];
  const lines = preview?.lines ?? [];

  // References with no placements yet, placed by their first product's D-Tools quantity per location.
  const placedRefs = new Set(data.placements.map((p) => p.refId));
  const refs = [...data.refs].filter((r) => r.kind !== 'misc' && !placedRefs.has(r.id)).sort((a, b) => natSort(a.tag ?? '~', b.tag ?? '~'));
  const claimedLine = new Map<string, string>();   // lineKey → tag that takes it
  for (const ref of refs) {
    const item = data.items.filter((i) => i.refId === ref.id && (i.manufacturer.trim() || i.model.trim()))
      .sort((a, b) => a.sortOrder - b.sortOrder)[0];
    if (!item) continue;
    const mine = lines.filter((l) => l.itemIds.includes(item.id) && !l.misc && l.category !== 'not_drawn_keep' && l.dtoolsQty > 0);
    const taken = mine.find((l) => claimedLine.has(l.lineKey));
    if (taken) { shared.push({ ref, with: claimedLine.get(taken.lineKey)! }); continue; }
    for (const l of mine) {
      claimedLine.set(l.lineKey, ref.tag ?? ref.description);
      for (const { location, qty } of l.dtoolsByLocation ?? []) {
        const t = byLoc.get(up(location));
        if (!t) { unmapped.push({ ref, location, qty }); continue; }
        const rooms = t.roomCount ?? 1;
        // Exact share, not rounded: 14 across 27 rooms must still total 14 in the scrub.
        plans.get(t.id)!.placements.push({ ref, item, perRoom: qty / rooms, rooms, dtoolsQty: qty });
      }
    }
  }

  // D-Tools lines there that aren't references (for the eyeball check).
  for (const l of lines) {
    if (l.itemIds.length || l.dtoolsQty <= 0 || l.category === 'not_drawn_keep' || l.misc || l.side === 'remove') continue;
    if (isMiscModel(l.model, l.description)) continue;   // misc lines are step 3's
    for (const { location, qty } of l.dtoolsByLocation ?? []) {
      const t = byLoc.get(up(location));
      if (t) plans.get(t.id)!.notReferenced.push({ line: l, qty });
    }
  }

  // Misc decisions from step 3.
  const miscExcluded: MiscAllocation[] = [];
  for (const a of preview?.miscAllocations ?? []) {
    if (a.claimedByRefId) continue;
    const d = setup?.misc?.[miscKey(a)];
    if (d?.status === 'excluded') miscExcluded.push(a);
    else if (d?.status === 'verified' && d.typicalId && plans.has(d.typicalId)) plans.get(d.typicalId)!.misc.push(a);
  }

  return { locations: [...plans.values()], unmapped, shared, miscExcluded };
}
