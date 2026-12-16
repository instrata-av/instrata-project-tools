// Estimating — pure calculation module (spec §4). No I/O, no React: the UI,
// the D-Tools CSV export and the push function all compute from here so they
// can't drift apart. Fixture-checked by scripts/estimating-fixtures/check-calc.mts.
//
// Rules (decisions in Product Spec/estimating-spec.md §12):
//   * Quantities in a "Typical of N" location are per room; extensions × N (D-4).
//   * Calc bases (Misc, S&H, Premier Protect) = equipment + custom lines only,
//     leaving out OFE, Optional, Exclude-from-calcs, and Misc/S&H themselves (D-6).
//   * OFE lines are $0 but keep their labor.
//   * Optional lines are held out of location and project subtotals and shown
//     separately.
//   * Labor hours get the region's D-Tools labor adjustment (TotalHours = hours × (1 + adj)).

export type ItemRole =
  | 'equipment' | 'custom' | 'location_labor' | 'project_labor' | 'calc_misc' | 'calc_sh'
  | 'travel' | 'warranty_workmanship' | 'warranty_protect';
export type LocationKind = 'room' | 'labor_services' | 'technical_services';

/** Calc item rule kept on the line (est_items.calc). Percent values (5 = 5%). */
export interface CalcRule {
  /** Cost as % of the base (equipment cost for Misc, equipment price for S&H and Protect). */
  costPct: number;
  /** Price as % of the base (S&H, Protect). */
  pricePct?: number;
  /** Price from cost at this margin % (Misc). Used when pricePct is absent. */
  marginPct?: number;
}

export interface CalcDefaults {
  defaultMarginPct: number;
  misc: CalcRule;
  sh: CalcRule;
  protect: CalcRule;
  travelMarginPct: number;
}

export const DEFAULT_CALC: CalcDefaults = {
  defaultMarginPct: 30,
  misc: { costPct: 5, marginPct: 30 },
  sh: { costPct: 5, pricePct: 6.5 },
  protect: { costPct: 5.75, pricePct: 19.17 },
  travelMarginPct: 20,
};

export interface LaborRate { cost: number; price: number; seedCost?: number; seedPrice?: number }
export interface EstimateRates {
  labor: Record<string, LaborRate>;
  laborAdjustmentPct: number;
  calc: CalcDefaults;
}

export interface CalcLocation { id: string; parentId: string | null; typicalCount: number; kind: LocationKind; name: string }
export interface CalcItem {
  id: string;
  locationId: string;
  role: ItemRole;
  laborType?: string | null;
  qty: number;
  unitCost: number | null;
  unitPrice: number | null;
  isOfe: boolean;
  isOptional: boolean;
  excludeFromCalcs: boolean;
  included: boolean;
  calc?: CalcRule | null;
}
export interface CalcItemLabor { itemId: string; laborType: string; hoursPerUnit: number }

export interface Money { cost: number; price: number }
const zero = (): Money => ({ cost: 0, price: 0 });
const add = (a: Money, b: Money): Money => ({ cost: a.cost + b.cost, price: a.price + b.price });

export const marginPct = (m: Money): number | null => (m.price > 0 ? ((m.price - m.cost) / m.price) * 100 : null);
/** Unit price for a cost at a margin %. Margin 100% or more has no price. */
export const priceFromMargin = (cost: number, margin: number): number | null =>
  margin >= 100 ? null : cost / (1 - margin / 100);
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const round4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;

const isProduct = (r: ItemRole) => r === 'equipment' || r === 'custom';

export interface ItemResult {
  /** Rooms the quantity covers (the location's Typical of N; 1 elsewhere). */
  multiplier: number;
  /** Quantity sent to D-Tools (qty × N). */
  totalQty: number;
  ext: Money;
  /** Item labor (est_item_labor), adjusted hours and money. */
  laborHours: number;
  labor: Money;
  /** True when the line counts in the Misc/S&H/Protect bases. */
  inBase: boolean;
}

export interface LocationResult {
  id: string;
  /** Bases for Misc (cost) and S&H (price). */
  equipBase: Money;
  /** Equipment + custom lines in the subtotal (OFE are $0, Optional held out). */
  equipment: Money;
  optional: Money;
  itemLabor: Money;
  itemLaborHours: number;
  locationLabor: Money;
  locationLaborHours: number;
  calculated: Money;
  other: Money;
  subtotal: Money;
  hours: number;
}

export interface Totals {
  equipment: Money;
  optional: Money;
  labor: Money;            // item labor + location labor
  calculated: Money;       // Misc + S&H
  travel: Money;
  projectLabor: Money;
  warranty: Money;
  total: Money;
  hours: number;
  marginPct: number | null;
}

export interface EstimateResult {
  items: Map<string, ItemResult>;
  /** Computed unit cost/price for calc and Protect lines (qty 1), by item id. */
  calcValues: Map<string, Money>;
  locations: Map<string, LocationResult>;
  totals: Totals;
  /** Σ equipment price across all locations (the Premier Protect base). */
  protectBase: number;
}

/** Cost and price of a calc rule on a base. */
export function applyRule(rule: CalcRule, costBase: number, priceBase: number): Money {
  const cost = (rule.costPct / 100) * costBase;
  const price = rule.pricePct !== undefined
    ? (rule.pricePct / 100) * priceBase
    : (priceFromMargin(cost, rule.marginPct ?? 0) ?? 0);
  return { cost, price };
}

/** True when a calc line's rule differs from the defaults (needs manager approval). */
export function isCalcModified(role: ItemRole, rule: CalcRule | null | undefined, d: CalcDefaults): boolean {
  if (!rule) return false;
  const def = role === 'calc_misc' ? d.misc : role === 'calc_sh' ? d.sh : role === 'warranty_protect' ? d.protect : null;
  if (!def) return false;
  const same = (a?: number, b?: number) => (a === undefined && b === undefined) || (a !== undefined && b !== undefined && Math.abs(a - b) < 1e-9);
  return !same(rule.costPct, def.costPct) || !same(rule.pricePct, def.pricePct) || !same(rule.marginPct, def.marginPct);
}

/**
 * Rooms a quantity in this location stands for: the product of Typical of N
 * up the tree (a typical room inside a typical floor multiplies). System
 * locations are always 1.
 */
export function roomMultiplier(locationId: string, byId: Map<string, CalcLocation>): number {
  let n = 1;
  let cur = byId.get(locationId);
  let guard = 0;
  while (cur && guard++ < 10) {
    if (cur.kind !== 'room') return 1;
    n *= Math.max(1, cur.typicalCount || 1);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return n;
}

export function computeEstimate(
  locations: CalcLocation[],
  items: CalcItem[],
  itemLabor: CalcItemLabor[],
  rates: EstimateRates,
): EstimateResult {
  const locById = new Map(locations.map((l) => [l.id, l]));
  const adj = 1 + (rates.laborAdjustmentPct || 0) / 100;
  const rate = (t: string | null | undefined): LaborRate => (t && rates.labor[t]) || { cost: 0, price: 0 };
  const laborByItem = new Map<string, CalcItemLabor[]>();
  for (const l of itemLabor) laborByItem.set(l.itemId, [...(laborByItem.get(l.itemId) ?? []), l]);

  const itemResults = new Map<string, ItemResult>();
  const locResults = new Map<string, LocationResult>();
  const locRes = (id: string) => {
    let r = locResults.get(id);
    if (!r) {
      r = {
        id, equipBase: zero(), equipment: zero(), optional: zero(), itemLabor: zero(), itemLaborHours: 0,
        locationLabor: zero(), locationLaborHours: 0, calculated: zero(), other: zero(), subtotal: zero(), hours: 0,
      };
      locResults.set(id, r);
    }
    return r;
  };
  for (const l of locations) locRes(l.id);

  const totals: Totals = {
    equipment: zero(), optional: zero(), labor: zero(), calculated: zero(), travel: zero(),
    projectLabor: zero(), warranty: zero(), total: zero(), hours: 0, marginPct: null,
  };

  // Pass 1: everything except calc and Protect lines (they depend on the bases).
  for (const it of items) {
    const isCalc = it.role === 'calc_misc' || it.role === 'calc_sh' || it.role === 'warranty_protect';
    const n = isCalc ? 1 : roomMultiplier(it.locationId, locById);
    const totalQty = (it.qty || 0) * n;
    const lr = locRes(it.locationId);
    const product = isProduct(it.role);
    const isLaborRow = it.role === 'location_labor' || (it.role === 'project_labor' && !!it.laborType && !!rates.labor[it.laborType]);

    let ext: Money;
    if (product && it.isOfe) ext = zero();
    else if (isLaborRow && (it.unitCost === null || it.unitPrice === null)) {
      // Labor rows without their own rate use the estimate's rate for the type.
      const r = rate(it.laborType);
      ext = { cost: totalQty * adj * r.cost, price: totalQty * adj * r.price };
    } else if (isLaborRow) {
      ext = { cost: totalQty * adj * (it.unitCost ?? 0), price: totalQty * adj * (it.unitPrice ?? 0) };
    } else {
      ext = { cost: totalQty * (it.unitCost ?? 0), price: totalQty * (it.unitPrice ?? 0) };
    }

    // Item labor (Install etc. riding on the line).
    let laborHours = 0;
    let labor = zero();
    for (const l of laborByItem.get(it.id) ?? []) {
      const h = (l.hoursPerUnit || 0) * totalQty * adj;
      laborHours += h;
      const r = rate(l.laborType);
      labor = add(labor, { cost: h * r.cost, price: h * r.price });
    }
    if (isLaborRow) laborHours += totalQty * adj;

    const inBase = product && !it.isOfe && !it.isOptional && !it.excludeFromCalcs;
    itemResults.set(it.id, { multiplier: n, totalQty, ext, laborHours, labor: isLaborRow ? zero() : labor, inBase });

    if (it.role === 'calc_misc' || it.role === 'calc_sh' || it.role === 'warranty_protect') continue;

    if (product) {
      if (inBase) lr.equipBase = add(lr.equipBase, ext);
      if (it.isOptional) {
        lr.optional = add(lr.optional, add(ext, labor));
        totals.optional = add(totals.optional, add(ext, labor));
        continue; // optional lines (and their labor) stay out of subtotals
      }
      lr.equipment = add(lr.equipment, ext);
      lr.itemLabor = add(lr.itemLabor, labor);
      lr.itemLaborHours += laborHours;
      totals.equipment = add(totals.equipment, ext);
      totals.labor = add(totals.labor, labor);
      totals.hours += laborHours;
    } else if (it.role === 'location_labor') {
      lr.locationLabor = add(lr.locationLabor, ext);
      lr.locationLaborHours += laborHours;
      totals.labor = add(totals.labor, ext);
      totals.hours += laborHours;
    } else if (it.role === 'project_labor') {
      lr.other = add(lr.other, ext);
      totals.projectLabor = add(totals.projectLabor, ext);
      totals.hours += isLaborRow ? laborHours : 0;
    } else if (it.role === 'travel') {
      lr.other = add(lr.other, ext);
      totals.travel = add(totals.travel, ext);
    } else if (it.role === 'warranty_workmanship') {
      lr.other = add(lr.other, ext);
      totals.warranty = add(totals.warranty, ext);
    }
  }

  // Pass 2: calc lines on their location's base; Protect on the project base.
  const calcValues = new Map<string, Money>();
  let protectBase = 0;
  for (const lr of locResults.values()) protectBase += lr.equipBase.price;
  for (const it of items) {
    if (it.role !== 'calc_misc' && it.role !== 'calc_sh' && it.role !== 'warranty_protect') continue;
    const lr = locRes(it.locationId);
    const def = it.role === 'calc_misc' ? rates.calc.misc : it.role === 'calc_sh' ? rates.calc.sh : rates.calc.protect;
    const rule = it.calc ?? def;
    let m: Money;
    if (it.role === 'calc_misc') m = applyRule(rule, lr.equipBase.cost, lr.equipBase.price);
    else if (it.role === 'calc_sh') m = applyRule(rule, lr.equipBase.price, lr.equipBase.price);
    else m = it.included ? applyRule(rule, protectBase, protectBase) : zero();
    calcValues.set(it.id, m);
    const res = itemResults.get(it.id)!;
    res.ext = m;
    if (it.role === 'warranty_protect') {
      lr.other = add(lr.other, m);
      totals.warranty = add(totals.warranty, m);
    } else {
      lr.calculated = add(lr.calculated, m);
      totals.calculated = add(totals.calculated, m);
    }
  }

  for (const lr of locResults.values()) {
    lr.subtotal = add(add(add(add(lr.equipment, lr.itemLabor), lr.locationLabor), lr.calculated), lr.other);
    lr.hours = lr.itemLaborHours + lr.locationLaborHours;
  }
  totals.total = [totals.equipment, totals.labor, totals.calculated, totals.travel, totals.projectLabor, totals.warranty]
    .reduce(add, zero());
  totals.marginPct = marginPct(totals.total);

  return { items: itemResults, calcValues, locations: locResults, totals, protectBase };
}

// ── Line checks (shown inline; the review flow comes in Phase 6) ──────────────
export interface LineCheckInput {
  role: ItemRole;
  manufacturer: string;
  model: string;
  unitCost: number | null;
  unitPrice: number | null;
  pricedFrom: string | null;
  pricedOn: string | null;
  attachmentPath: string | null;
  isOfe: boolean;
  noLabor: boolean;
  laborCount: number;
}
export type LineIssue =
  | 'missing_manufacturer' | 'missing_model' | 'missing_cost' | 'missing_price' | 'missing_priced_from'
  | 'missing_priced_on' | 'missing_quote' | 'missing_labor';

export const LINE_ISSUE_LABEL: Record<LineIssue, string> = {
  missing_manufacturer: 'Manufacturer required',
  missing_model: 'Model required',
  missing_cost: 'Unit cost required',
  missing_price: 'Unit price / margin required',
  missing_priced_from: 'Priced from required',
  missing_priced_on: 'Priced date required',
  missing_quote: 'Quote PDF or portal screenshot required',
  missing_labor: 'No labor quoted',
};

/**
 * What a line still needs. Custom products need every pricing field and a
 * quote file (spec §3.1); every product needs labor or an explicit "No labor".
 * OFE lines skip the pricing checks ($0).
 */
export function lineIssues(l: LineCheckInput): LineIssue[] {
  const out: LineIssue[] = [];
  if (!isProduct(l.role)) return out;
  if (!l.manufacturer.trim()) out.push('missing_manufacturer');
  if (!l.model.trim()) out.push('missing_model');
  if (l.role === 'custom' && !l.isOfe) {
    if (l.unitCost === null) out.push('missing_cost');
    if (l.unitPrice === null) out.push('missing_price');
    if (!l.pricedFrom?.trim()) out.push('missing_priced_from');
    if (!l.pricedOn) out.push('missing_priced_on');
    if (!l.attachmentPath) out.push('missing_quote');
  }
  if (!l.noLabor && l.laborCount === 0) out.push('missing_labor');
  return out;
}

/** Location path as D-Tools FullName (backslash-separated), with "(Typical of N)" on a typical. */
export function dtoolsFullName(loc: CalcLocation, byId: Map<string, CalcLocation>): string {
  const parts: string[] = [];
  let cur: CalcLocation | undefined = loc;
  let guard = 0;
  while (cur && guard++ < 10) {
    parts.unshift(cur.typicalCount > 1 ? `${cur.name} (Typical of ${cur.typicalCount})` : cur.name);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return parts.join('\\');
}
