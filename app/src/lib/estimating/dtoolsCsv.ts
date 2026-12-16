// D-Tools import CSV for an estimate (spec §6.2 path 1). Pure; uses the same
// calc module as the screens so the file matches the estimate.
// Format: the bid pipeline's 24-column import (Product Spec/labor-estimating-rules.md
// §13): quoted fields, CRLF, no Component ID. D-Tools imports it into a blank
// project created from the business unit's template.
//
// Mapping:
//   * Equipment / custom lines → Product rows, qty × Typical of N, location as the
//     D-Tools FullName ("Building A\2nd Floor\236 - Conference (Typical of 4)").
//     The first labor type rides on the product row; any further labor types on
//     the line become Labor rows in the same location.
//   * Location labor → Labor rows (always, even at 0: evaluated, none needed).
//   * Misc → Product row (Instrata / MHCC/SIF). S&H rows only when asked: the
//     D-Tools template normally calculates S&H itself.
//   * Engineering / Mobilization / Training → Labor rows in Labor and Services.
//   * Fixed project costs, travel, Premier Protect, workmanship warranty →
//     "Item" Labor rows, quantity × unit cost / price (as D-Tools carries them).
// Margin and markup are written as decimals (0.3 = 30%). Open questions for
// the sandbox import test (spec T2): multi-labor rows, Item rows, margin format.
import type { EstimateResult, ItemRole } from './calc.ts';
import { dtoolsFullName, type CalcLocation } from './calc.ts';

export const DTOOLS_CSV_COLUMNS = [
  'Item Type', 'Manufacturer', 'Model', 'Quantity', 'Location', 'Part Number', 'Short Description',
  'Unit Cost', 'Unit Price', 'Margin', 'Labor Types', 'Unit Labor Hours', 'Fixed Labor Cost',
  'Fixed Labor Price', 'Labor Unit Cost', 'Labor Unit Price', 'Owner Furnished Equipment',
  'Non-Billable', 'Use Tax', 'Optional', 'CO Number', 'CO Type', 'Priced From', 'Markup',
] as const;
type Col = typeof DTOOLS_CSV_COLUMNS[number];
type CsvRow = Partial<Record<Col, string>>;

export interface CsvItem {
  id: string; locationId: string; role: ItemRole; laborType: string | null;
  manufacturer: string; model: string; partNumber: string | null; description: string;
  qty: number; unitCost: number | null; unitPrice: number | null; pricedFrom: string | null; pricedOn: string | null;
  isOfe: boolean; isOptional: boolean; nonBillable: boolean; included: boolean; sortOrder: number;
}
export interface CsvLabor { itemId: string; laborType: string; hoursPerUnit: number; sortOrder: number }
export interface CsvRates { labor: Record<string, { cost: number; price: number }>; laborAdjustmentPct: number }

export interface CsvOptions { includeShipping: boolean }
export interface CsvResult { csv: string; rows: number; notes: string[] }

const num = (n: number, dp = 4) => {
  const r = Math.round((n + Number.EPSILON) * 10 ** dp) / 10 ** dp;
  return String(r);
};
const money2 = (n: number) => (Math.round((n + Number.EPSILON) * 100) / 100).toFixed(2);
const bool = (b: boolean) => (b ? 'True' : 'False');
const marginOf = (cost: number, price: number) => (price > 0 ? (price - cost) / price : 0);
const markupOf = (cost: number, price: number) => (cost > 0 ? (price - cost) / cost : 0);
/** CF1 convention: "Vendor M-D-YY". */
export function pricedFromField(vendor: string | null, isoDate: string | null): string {
  const v = (vendor ?? '').trim();
  const m = (isoDate ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  const d = m ? `${Number(m[2])}-${Number(m[3])}-${m[1].slice(2)}` : '';
  return [v, d].filter(Boolean).join(' ');
}
const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;

export function buildDtoolsCsv(
  locations: CalcLocation[],
  items: CsvItem[],
  labor: CsvLabor[],
  rates: CsvRates,
  result: EstimateResult,
  opts: CsvOptions,
): CsvResult {
  const byId = new Map(locations.map((l) => [l.id, l]));
  const locName = (id: string) => { const l = byId.get(id); return l ? dtoolsFullName(l, byId) : ''; };
  const rate = (t: string | null | undefined) => (t && rates.labor[t]) || { cost: 0, price: 0 };
  const adj = 1 + (rates.laborAdjustmentPct || 0) / 100;
  const laborBy = new Map<string, CsvLabor[]>();
  for (const l of [...labor].sort((a, b) => a.sortOrder - b.sortOrder)) laborBy.set(l.itemId, [...(laborBy.get(l.itemId) ?? []), l]);
  const notes = new Set<string>();
  const out: CsvRow[] = [];

  // Locations in tree order, system locations last.
  const order = new Map<string, number>();
  const walk = (pid: string | null, depth = 0) => {
    if (depth > 6) return;
    for (const l of locations.filter((x) => x.parentId === pid && x.kind === 'room')) { order.set(l.id, order.size); walk(l.id, depth + 1); }
  };
  walk(null);
  for (const l of locations) if (!order.has(l.id)) order.set(l.id, 100000 + order.size);
  const sorted = [...items].sort((a, b) => (order.get(a.locationId) ?? 0) - (order.get(b.locationId) ?? 0) || a.sortOrder - b.sortOrder);

  const laborRow = (location: string, type: string, hours: number): CsvRow => {
    const r = rate(type);
    return { 'Item Type': 'Labor', Quantity: '1', Location: location, 'Labor Types': type, 'Unit Labor Hours': num(hours),
      'Labor Unit Cost': money2(r.cost), 'Labor Unit Price': money2(r.price), 'Fixed Labor Cost': '0', 'Fixed Labor Price': '0' };
  };
  // D-Tools carries travel, rentals, subcontractors and Premier Protect as
  // "Item" labor lines: quantity × unit cost / price (e.g. Hotel 12 × $2,000).
  const itemRow = (location: string, it: CsvItem, qty: number, cost: number, price: number): CsvRow => ({
    'Item Type': 'Labor', Manufacturer: it.manufacturer, Model: it.model, Quantity: num(qty), Location: location,
    'Short Description': it.description, 'Unit Cost': num(cost), 'Unit Price': num(price),
    Margin: num(marginOf(cost, price)), Markup: num(markupOf(cost, price)),
    'Fixed Labor Cost': '0', 'Fixed Labor Price': '0', 'Unit Labor Hours': '0',
  });

  for (const it of sorted) {
    const res = result.items.get(it.id);
    const location = locName(it.locationId);
    const totalQty = res?.totalQty ?? it.qty;
    switch (it.role) {
      case 'equipment':
      case 'custom': {
        const cost = it.isOfe ? 0 : it.unitCost ?? 0;
        const price = it.isOfe ? 0 : it.unitPrice ?? 0;
        const ls = laborBy.get(it.id) ?? [];
        const first = ls[0];
        const r = rate(first?.laborType);
        out.push({
          'Item Type': 'Product', Manufacturer: it.manufacturer, Model: it.model, Quantity: num(totalQty), Location: location,
          'Part Number': it.partNumber ?? '', 'Short Description': it.description,
          'Unit Cost': num(cost), 'Unit Price': num(price), Margin: num(marginOf(cost, price)), Markup: num(markupOf(cost, price)),
          'Labor Types': first?.laborType ?? '', 'Unit Labor Hours': first ? num(first.hoursPerUnit) : '',
          'Labor Unit Cost': first ? money2(r.cost) : '', 'Labor Unit Price': first ? money2(r.price) : '',
          'Fixed Labor Cost': '0', 'Fixed Labor Price': '0',
          'Owner Furnished Equipment': bool(it.isOfe), 'Non-Billable': bool(it.nonBillable), Optional: bool(it.isOptional),
          'Priced From': pricedFromField(it.pricedFrom, it.pricedOn),
        });
        for (const extra of ls.slice(1)) {
          out.push({ ...laborRow(location, extra.laborType, extra.hoursPerUnit * totalQty), Optional: bool(it.isOptional) });
          notes.add('Lines with more than one labor type: the first rides on the product row, the others are separate Labor rows in the same location.');
        }
        if (adj !== 1) notes.add(`Hours are as entered; D-Tools applies the template's labor adjustment (${rates.laborAdjustmentPct}%) on import.`);
        break;
      }
      case 'location_labor':
      case 'project_labor': {
        if (it.laborType && rates.labor[it.laborType]) {
          out.push(laborRow(location, it.laborType, totalQty));
        } else {
          out.push(itemRow(location, it, it.qty, it.unitCost ?? 0, it.unitPrice ?? 0));
          notes.add('Rental, subcontractor, warranty and travel lines are "Item" Labor rows (quantity × unit cost and price), the way D-Tools projects carry them.');
        }
        break;
      }
      case 'calc_misc': {
        const m = result.calcValues.get(it.id) ?? { cost: 0, price: 0 };
        out.push({
          'Item Type': 'Product', Manufacturer: it.manufacturer, Model: it.model, Quantity: '1', Location: location,
          'Part Number': it.partNumber ?? '', 'Short Description': '', 'Unit Cost': num(m.cost), 'Unit Price': num(m.price),
          Margin: num(marginOf(m.cost, m.price)), Markup: num(markupOf(m.cost, m.price)), 'Fixed Labor Cost': '0', 'Fixed Labor Price': '0',
          'Owner Furnished Equipment': 'False', 'Non-Billable': 'False', Optional: 'False',
        });
        break;
      }
      case 'calc_sh': {
        if (!opts.includeShipping) { notes.add('S&H lines are left out: the D-Tools template calculates S&H itself. Changed S&H percentages must be set in D-Tools.'); break; }
        const m = result.calcValues.get(it.id) ?? { cost: 0, price: 0 };
        out.push({
          'Item Type': 'Product', Manufacturer: it.manufacturer, Model: it.model, Quantity: '1', Location: location,
          'Unit Cost': num(m.cost), 'Unit Price': num(m.price), Margin: num(marginOf(m.cost, m.price)), Markup: num(markupOf(m.cost, m.price)),
          'Fixed Labor Cost': '0', 'Fixed Labor Price': '0', 'Owner Furnished Equipment': 'False', 'Non-Billable': 'False', Optional: 'False',
        });
        break;
      }
      case 'warranty_protect': {
        if (!it.included) { notes.add('Premier Protect is switched off, so it is not in the file.'); break; }
        const m = result.calcValues.get(it.id) ?? { cost: 0, price: 0 };
        out.push(itemRow(location, it, 1, m.cost, m.price));
        break;
      }
      case 'warranty_workmanship':
        out.push(itemRow(location, it, 1, 0, 0));
        break;
      case 'travel':
        out.push(itemRow(location, it, it.qty, it.unitCost ?? 0, it.unitPrice ?? 0));
        notes.add('Rental, subcontractor, warranty and travel lines are "Item" Labor rows (quantity × unit cost and price), the way D-Tools projects carry them.');
        break;
    }
  }

  const lines = [DTOOLS_CSV_COLUMNS.map(quote).join(',')];
  for (const r of out) lines.push(DTOOLS_CSV_COLUMNS.map((c) => quote(r[c] ?? '')).join(','));
  return { csv: lines.join('\r\n') + '\r\n', rows: out.length, notes: [...notes] };
}
