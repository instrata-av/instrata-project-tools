// Fixture checks for the estimating calc module (app/src/lib/estimating/calc.ts).
//
//   node scripts/estimating-fixtures/check-calc.mts
//
// Synthetic cases for every rule in spec §4, plus one real D-Tools project
// (Reference/TestProject.json) whose S&H and Premiere Protect lines must come
// out of the equipment-only base (D-6) to the cent.
import { readFileSync } from 'node:fs';
import {
  computeEstimate, DEFAULT_CALC, lineIssues, isCalcModified, dtoolsFullName, roomMultiplier, priceFromMargin, round2,
  type CalcItem, type CalcLocation, type EstimateRates,
} from '../../app/src/lib/estimating/calc.ts';
import { parseDuration, formatDuration } from '../../app/src/lib/estimating/format.ts';

let pass = 0, fail = 0;
const near = (a: number, b: number, tol = 0.005) => Math.abs(a - b) <= tol;
function check(name: string, ok: boolean, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  (${detail})`}`);
}

const rates: EstimateRates = {
  labor: {
    Install: { cost: 56.65, price: 103 },
    Programming: { cost: 60.3, price: 145 },
    Engineering: { cost: 60.3, price: 145 },
  },
  laborAdjustmentPct: 0,
  calc: DEFAULT_CALC,
};
const item = (p: Partial<CalcItem> & Pick<CalcItem, 'id' | 'locationId' | 'role'>): CalcItem => ({
  qty: 1, unitCost: null, unitPrice: null, isOfe: false, isOptional: false, excludeFromCalcs: false, included: true, calc: null, laborType: null, ...p,
});

// ── Locations: a plain room, a typical of 4, a typical room in a typical floor, system ──
const locs: CalcLocation[] = [
  { id: 'R1', parentId: null, typicalCount: 1, kind: 'room', name: 'Room 101' },
  { id: 'T4', parentId: null, typicalCount: 4, kind: 'room', name: 'Huddle' },
  { id: 'F3', parentId: null, typicalCount: 3, kind: 'room', name: 'Floor' },
  { id: 'F3R2', parentId: 'F3', typicalCount: 2, kind: 'room', name: 'Conf' },
  { id: 'LS', parentId: null, typicalCount: 1, kind: 'labor_services', name: 'Labor and Services' },
];
const byId = new Map(locs.map((l) => [l.id, l]));
check('multiplier: plain room = 1', roomMultiplier('R1', byId) === 1);
check('multiplier: typical of 4 = 4', roomMultiplier('T4', byId) === 4);
check('multiplier: typical in typical = 6', roomMultiplier('F3R2', byId) === 6);
check('multiplier: system location = 1', roomMultiplier('LS', byId) === 1);
check('D-Tools FullName with typicals', dtoolsFullName(byId.get('F3R2')!, byId) === 'Floor (Typical of 3)\\Conf (Typical of 2)');

const items: CalcItem[] = [
  // R1: display $2,000 / $2,857.1429 ×2, OFE camera, optional speaker, excluded cable, Misc, S&H
  item({ id: 'disp', locationId: 'R1', role: 'equipment', qty: 2, unitCost: 2000, unitPrice: 2857.1429 }),
  item({ id: 'ofe', locationId: 'R1', role: 'equipment', qty: 1, unitCost: 500, unitPrice: 700, isOfe: true }),
  item({ id: 'opt', locationId: 'R1', role: 'custom', qty: 1, unitCost: 100, unitPrice: 150, isOptional: true }),
  item({ id: 'excl', locationId: 'R1', role: 'equipment', qty: 1, unitCost: 1000, unitPrice: 1200, excludeFromCalcs: true }),
  item({ id: 'misc1', locationId: 'R1', role: 'calc_misc' }),
  item({ id: 'sh1', locationId: 'R1', role: 'calc_sh' }),
  item({ id: 'prog1', locationId: 'R1', role: 'location_labor', laborType: 'Programming', qty: 4 }),
  // T4: per-room qty 1 at $1,000 / $1,400 → 4 rooms
  item({ id: 'tv4', locationId: 'T4', role: 'equipment', qty: 1, unitCost: 1000, unitPrice: 1400 }),
  item({ id: 'sh4', locationId: 'T4', role: 'calc_sh' }),
  // Project labor + warranty
  item({ id: 'eng', locationId: 'LS', role: 'project_labor', laborType: 'Engineering', qty: 8 }),
  item({ id: 'rental', locationId: 'LS', role: 'project_labor', qty: 1, unitCost: 1800, unitPrice: 2571.4286 }),
  item({ id: 'wm', locationId: 'LS', role: 'warranty_workmanship', qty: 1, unitCost: 0, unitPrice: 0 }),
  item({ id: 'pp', locationId: 'LS', role: 'warranty_protect' }),
];
const labor = [
  { itemId: 'disp', laborType: 'Install', hoursPerUnit: 6 },
  { itemId: 'ofe', laborType: 'Install', hoursPerUnit: 1 },
  { itemId: 'opt', laborType: 'Install', hoursPerUnit: 1 },
  { itemId: 'tv4', laborType: 'Install', hoursPerUnit: 2 },
];
const r = computeEstimate(locs, items, labor, rates);
const R1 = r.locations.get('R1')!;
check('base excludes OFE, optional, excluded', near(R1.equipBase.cost, 4000) && near(R1.equipBase.price, 5714.2858), JSON.stringify(R1.equipBase));
check('OFE line is $0', near(r.items.get('ofe')!.ext.price, 0));
check('OFE keeps install labor', near(r.items.get('ofe')!.laborHours, 1));
check('excluded line still in subtotal', near(R1.equipment.price, 5714.2858 + 1200), `${R1.equipment.price}`);
check('optional held out of subtotal', near(R1.optional.price, 150 + 103), `${R1.optional.price}`);
const misc = r.calcValues.get('misc1')!;
check('Misc = 5% of equipment cost, 30% margin', near(misc.cost, 200) && near(misc.price, 200 / 0.7), JSON.stringify(misc));
const sh = r.calcValues.get('sh1')!;
check('S&H = 5% / 6.5% of equipment price', near(sh.cost, 285.7143) && near(sh.price, 371.4286), JSON.stringify(sh));
check('location labor uses the estimate rate', near(r.items.get('prog1')!.ext.price, 4 * 145));
const T4 = r.locations.get('T4')!;
check('typical: qty × N in base', near(T4.equipBase.price, 5600) && r.items.get('tv4')!.totalQty === 4);
check('typical: labor × N', near(r.items.get('tv4')!.laborHours, 8));
check('typical: S&H on the whole typical', near(r.calcValues.get('sh4')!.price, 0.065 * 5600));
check('calc line pushes qty 1 (not × N)', r.items.get('sh4')!.totalQty === 1);
const protectBase = 5714.2858 + 5600;
check('Protect base = Σ equipment price (no Misc/S&H)', near(r.protectBase, protectBase), `${r.protectBase}`);
check('Protect = 5.75% / 19.17%', near(r.calcValues.get('pp')!.cost, 0.0575 * protectBase) && near(r.calcValues.get('pp')!.price, 0.1917 * protectBase));
check('project labor (rated) = hours × rate', near(r.items.get('eng')!.ext.cost, 8 * 60.3));
check('project labor (fixed) = qty × unit', near(r.items.get('rental')!.ext.price, 2571.4286));
const sum = (k: 'cost' | 'price') => ['equipment', 'labor', 'calculated', 'travel', 'projectLabor', 'warranty']
  .reduce((s, key) => s + (r.totals as unknown as Record<string, { cost: number; price: number }>)[key][k], 0);
check('total = sum of categories', near(r.totals.total.price, sum('price')) && near(r.totals.total.cost, sum('cost')));
check('optional not in total', !near(r.totals.total.price, sum('price') + 253));

// Protect off
const off = computeEstimate(locs, items.map((i) => (i.id === 'pp' ? { ...i, included: false } : i)), labor, rates);
check('Protect switched off = $0', near(off.calcValues.get('pp')!.price, 0) && near(off.totals.warranty.price, 0));

// Labor adjustment
const adj = computeEstimate(locs, items, labor, { ...rates, laborAdjustmentPct: 3 });
check('labor adjustment 3%: 2 h × 2 qty = 4.12 h', near(adj.items.get('disp')!.laborHours, 12.36) && near(computeEstimate(
  [locs[0]], [item({ id: 'x', locationId: 'R1', role: 'equipment', qty: 2, unitCost: 1, unitPrice: 1 })],
  [{ itemId: 'x', laborType: 'Install', hoursPerUnit: 2 }], { ...rates, laborAdjustmentPct: 3 }).items.get('x')!.laborHours, 4.12));

// Modified calc rules
check('default calc is not modified', !isCalcModified('calc_sh', { costPct: 5, pricePct: 6.5 }, DEFAULT_CALC));
check('changed calc is modified', isCalcModified('calc_misc', { costPct: 4, marginPct: 30 }, DEFAULT_CALC));
check('margin → price', near(priceFromMargin(70, 30)!, 100) && priceFromMargin(1, 100) === null);

// Line issues
const base = { manufacturer: 'Acme', model: 'X1', unitCost: 10, unitPrice: 14, pricedFrom: 'ADI', pricedOn: '2026-12-16', attachmentPath: 'p/x.pdf', isOfe: false, noLabor: false, laborCount: 1 };
check('complete custom line has no issues', lineIssues({ ...base, role: 'custom' }).length === 0);
check('custom line needs a quote file', lineIssues({ ...base, role: 'custom', attachmentPath: null }).includes('missing_quote'));
check('custom line needs cost and priced date', (() => { const i = lineIssues({ ...base, role: 'custom', unitCost: null, pricedOn: null }); return i.includes('missing_cost') && i.includes('missing_priced_on'); })());
check('catalog line needs no quote file', lineIssues({ ...base, role: 'equipment', attachmentPath: null, pricedFrom: null }).length === 0);
check('missing labor flagged', lineIssues({ ...base, role: 'equipment', laborCount: 0 }).includes('missing_labor'));
check('"No labor" clears it', lineIssues({ ...base, role: 'equipment', laborCount: 0, noLabor: true }).length === 0);
check('OFE custom line skips pricing checks', lineIssues({ ...base, role: 'custom', isOfe: true, unitCost: null, unitPrice: null, attachmentPath: null }).length === 0);

// ── Real D-Tools project: S&H and Premiere Protect from the equipment-only base ──
{
  const p = JSON.parse(readFileSync(new URL('../../Reference/TestProject.json', import.meta.url), 'utf8').replace(/^﻿/, ''));
  const proj = p.Project ?? p;
  type DtItem = { TypeId: number; Model: string | null; PartNumber: string | null; Quantity: number; UnitCost: number; UnitPrice: number; IsOfe: boolean; IsOptional: boolean | null; LocationId: string };
  const all = proj.Items as DtItem[];
  const isSh = (i: DtItem) => i.Model === 'S&H';
  const isMisc = (i: DtItem) => i.PartNumber === 'MHCC/SIF';
  const isProtect = (i: DtItem) => /protect/i.test(i.Model ?? '');
  const L: CalcLocation[] = [{ id: 'P', parentId: null, typicalCount: 1, kind: 'room', name: 'Project' }];
  const its: CalcItem[] = all.filter((i) => i.TypeId === 1 && !isSh(i) && !isMisc(i)).map((i, k) => item({
    id: `p${k}`, locationId: 'P', role: 'equipment', qty: i.Quantity, unitCost: i.UnitCost, unitPrice: i.UnitPrice, isOfe: !!i.IsOfe, isOptional: !!i.IsOptional,
  }));
  its.push(item({ id: 'sh', locationId: 'P', role: 'calc_sh' }), item({ id: 'pp', locationId: 'P', role: 'warranty_protect' }));
  const rr = computeEstimate(L, its, [], rates);
  const dtSh = all.filter(isSh).reduce((a, i) => ({ cost: a.cost + i.UnitCost * i.Quantity, price: a.price + i.UnitPrice * i.Quantity }), { cost: 0, price: 0 });
  const dtPp = all.find(isProtect)!;
  const calcSh = rr.calcValues.get('sh')!, calcPp = rr.calcValues.get('pp')!;
  check('TestProject: S&H ties to D-Tools', round2(calcSh.cost) === round2(dtSh.cost) && round2(calcSh.price) === round2(dtSh.price),
    `calc ${round2(calcSh.cost)}/${round2(calcSh.price)} vs D-Tools ${round2(dtSh.cost)}/${round2(dtSh.price)}`);
  check('TestProject: Premiere Protect ties to D-Tools', round2(calcPp.cost) === round2(dtPp.UnitCost) && round2(calcPp.price) === round2(dtPp.UnitPrice),
    `calc ${round2(calcPp.cost)}/${round2(calcPp.price)} vs D-Tools ${round2(dtPp.UnitCost)}/${round2(dtPp.UnitPrice)}`);
}

// ── Labor time entry (hours or minutes, no seconds) ──
const dur: [string, number | null][] = [
  ['1.5', 1.5], ['1h 30m', 1.5], ['1h30', 1.5], ['90m', 1.5], ['90 min', 1.5], ['1:30', 1.5], ['2 hrs', 2],
  ['45m', 0.75], ['0.25', 0.25], ['6h', 6], ['', null], ['abc', null], ['-1', null], ['1h 61', null],
];
for (const [inp, want] of dur) {
  const got = parseDuration(inp);
  check(`parseDuration("${inp}") = ${want}`, want === null ? got === null : got !== null && near(got, want, 1e-9), String(got));
}
check('parseDuration rounds to the minute', near(parseDuration('0.01')!, 1 / 60, 1e-9));
check('formatDuration', formatDuration(1.5) === '1h 30m' && formatDuration(6) === '6h' && formatDuration(0.75) === '45m' && formatDuration(0) === '0h');

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
