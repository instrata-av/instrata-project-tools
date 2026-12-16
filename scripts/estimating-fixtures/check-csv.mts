// Fixture checks for the D-Tools import CSV (app/src/lib/estimating/dtoolsCsv.ts).
//
//   node scripts/estimating-fixtures/check-csv.mts
import { buildDtoolsCsv, DTOOLS_CSV_COLUMNS, pricedFromField, type CsvItem } from '../../app/src/lib/estimating/dtoolsCsv.ts';
import { computeEstimate, DEFAULT_CALC, type CalcLocation } from '../../app/src/lib/estimating/calc.ts';
import { reviewEstimate, type ReviewItem } from '../../app/src/lib/estimating/review.ts';

let pass = 0, fail = 0;
function check(name: string, ok: boolean, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  (${detail})`}`);
}
/** Minimal CSV reader for our own output (all fields quoted). */
function parse(csv: string): string[][] {
  return csv.trimEnd().split('\r\n').map((line) => {
    const out: string[] = []; let cur = ''; let q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
      else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
    }
    out.push(cur);
    return out;
  });
}

const locs: CalcLocation[] = [
  { id: 'B', parentId: null, typicalCount: 1, kind: 'room', name: 'Building A' },
  { id: 'C', parentId: 'B', typicalCount: 4, kind: 'room', name: '236 - Conference' },
  { id: 'LS', parentId: null, typicalCount: 1, kind: 'labor_services', name: 'Labor and Services' },
  { id: 'TS', parentId: null, typicalCount: 1, kind: 'technical_services', name: 'Technical Services' },
];
const base = { partNumber: null, description: '', pricedFrom: null, pricedOn: null, isOfe: false, isOptional: false, nonBillable: false, included: true, laborType: null, unitCost: null, unitPrice: null, sortOrder: 0 };
const items: CsvItem[] = [
  { ...base, id: 'tv', locationId: 'C', role: 'equipment', manufacturer: 'Sony', model: 'FW-85BZ40P', description: 'Display, 85" "Pro"', qty: 1, unitCost: 1000, unitPrice: 1428.5714, pricedFrom: 'Synnex', pricedOn: '2026-11-30', sortOrder: 1 },
  { ...base, id: 'ofe', locationId: 'C', role: 'equipment', manufacturer: 'Owner', model: 'Laptop', qty: 1, unitCost: 900, unitPrice: 1000, isOfe: true, sortOrder: 2 },
  { ...base, id: 'prog', locationId: 'C', role: 'location_labor', laborType: 'Programming', manufacturer: 'Instrata', model: 'Programming', qty: 2, sortOrder: 1000 },
  { ...base, id: 'bench', locationId: 'C', role: 'location_labor', laborType: 'Bench', manufacturer: 'Instrata', model: 'Bench', qty: 0, sortOrder: 1001 },
  { ...base, id: 'misc', locationId: 'C', role: 'calc_misc', manufacturer: 'Instrata', model: 'Miscellaneous hardware. cables, connectors', partNumber: 'MHCC/SIF', qty: 1, sortOrder: 2000 },
  { ...base, id: 'sh', locationId: 'C', role: 'calc_sh', manufacturer: 'Instrata', model: 'S&H', qty: 1, sortOrder: 2001 },
  { ...base, id: 'eng', locationId: 'LS', role: 'project_labor', laborType: 'Engineering', manufacturer: 'Instrata', model: 'Engineering', qty: 8, sortOrder: 0 },
  { ...base, id: 'rent', locationId: 'LS', role: 'project_labor', manufacturer: 'Instrata', model: 'Equipment Rental', qty: 1, unitCost: 1800, unitPrice: 2571.43, sortOrder: 20 },
  { ...base, id: 'wm', locationId: 'LS', role: 'warranty_workmanship', manufacturer: 'Instrata', model: 'Workmanship Warranty', qty: 1, unitCost: 0, unitPrice: 0, sortOrder: 100 },
  { ...base, id: 'pp', locationId: 'LS', role: 'warranty_protect', manufacturer: 'Instrata', model: 'Premier Protect', qty: 1, sortOrder: 101 },
  { ...base, id: 'hotel', locationId: 'TS', role: 'travel', manufacturer: 'Instrata', model: 'Hotel', qty: 8, unitCost: 131, unitPrice: 163.75, description: '2 people × 1 trip × 4 nights', sortOrder: 100 },
];
const labor = [
  { itemId: 'tv', laborType: 'Install', hoursPerUnit: 6, sortOrder: 0 },
  { itemId: 'tv', laborType: 'Programming', hoursPerUnit: 0.5, sortOrder: 1 },
  { itemId: 'ofe', laborType: 'Install', hoursPerUnit: 1, sortOrder: 0 },
];
const rates = { labor: { Install: { cost: 56.65, price: 103 }, Programming: { cost: 60.3, price: 145 }, Bench: { cost: 60.3, price: 145 }, Engineering: { cost: 60.3, price: 145 } }, laborAdjustmentPct: 0, calc: DEFAULT_CALC };
const result = computeEstimate(locs, items.map((i) => ({ ...i, excludeFromCalcs: false, calc: null })), labor, rates);

const out = buildDtoolsCsv(locs, items, labor, rates, result, { includeShipping: false });
const rows = parse(out.csv);
const head = rows[0];
const get = (r: string[], c: string) => r[head.indexOf(c)];
const find = (pred: (r: string[]) => boolean) => rows.slice(1).find(pred);

check('24 columns in the bid-pipeline order', head.length === 24 && head.join('|') === DTOOLS_CSV_COLUMNS.join('|'));
check('no Component ID column', !head.includes('Component ID'));
check('CRLF line endings, trailing newline', out.csv.endsWith('\r\n') && !/[^\r]\n/.test(out.csv));
check('every row has 24 fields', rows.every((r) => r.length === 24));
const tv = find((r) => get(r, 'Model') === 'FW-85BZ40P')!;
check('typical: quantity × N', get(tv, 'Quantity') === '4');
check('location is the D-Tools FullName with Typical of N', get(tv, 'Location') === 'Building A\\236 - Conference (Typical of 4)', get(tv, 'Location'));
check('quotes inside text are escaped', get(tv, 'Short Description') === 'Display, 85" "Pro"');
check('first labor type rides on the product row', get(tv, 'Labor Types') === 'Install' && get(tv, 'Unit Labor Hours') === '6' && get(tv, 'Labor Unit Price') === '103.00');
check('margin and markup as decimals', get(tv, 'Margin') === '0.3' && get(tv, 'Markup') === '0.4286', `${get(tv, 'Margin')} / ${get(tv, 'Markup')}`);
check('priced from carries the date (CF1 convention)', get(tv, 'Priced From') === 'Synnex 11-30-26' && pricedFromField('ADI', null) === 'ADI');
const extra = find((r) => get(r, 'Item Type') === 'Labor' && get(r, 'Labor Types') === 'Programming' && get(r, 'Location').includes('236') && get(r, 'Unit Labor Hours') === '2')!;
check('second labor type → its own Labor row (0.5 h × 4)', !!extra);
const ofe = find((r) => get(r, 'Model') === 'Laptop')!;
check('OFE: $0, flag True, labor kept', get(ofe, 'Unit Cost') === '0' && get(ofe, 'Owner Furnished Equipment') === 'True' && get(ofe, 'Labor Types') === 'Install');
const prog = find((r) => get(r, 'Item Type') === 'Labor' && get(r, 'Labor Types') === 'Programming' && get(r, 'Unit Labor Hours') === '8');
check('location labor: hours per room × N', !!prog);
check('zero location labor rows still emitted', !!find((r) => get(r, 'Labor Types') === 'Bench' && get(r, 'Unit Labor Hours') === '0'));
const misc = find((r) => get(r, 'Part Number') === 'MHCC/SIF')!;
check('Misc as a Product row at the calculated value', get(misc, 'Item Type') === 'Product' && get(misc, 'Unit Cost') === '200' && get(misc, 'Manufacturer') === 'Instrata', get(misc, 'Unit Cost'));
check('S&H left out by default', !find((r) => get(r, 'Model') === 'S&H') && out.notes.some((n) => n.startsWith('S&H')));
const withSh = parse(buildDtoolsCsv(locs, items, labor, rates, result, { includeShipping: true }).csv);
check('S&H included when asked', withSh.some((r) => r[head.indexOf('Model')] === 'S&H'));
const eng = find((r) => get(r, 'Labor Types') === 'Engineering')!;
check('Engineering in Labor and Services', get(eng, 'Location') === 'Labor and Services' && get(eng, 'Unit Labor Hours') === '8');
const rent = find((r) => get(r, 'Model') === 'Equipment Rental')!;
check('fixed cost line → Item row, qty × unit', get(rent, 'Item Type') === 'Labor' && get(rent, 'Quantity') === '1' && get(rent, 'Unit Cost') === '1800' && get(rent, 'Unit Price') === '2571.43');
const pp = find((r) => get(r, 'Model') === 'Premier Protect')!;
check('Premier Protect at its calculated value', Number(get(pp, 'Unit Price')).toFixed(2) === (0.1917 * 4 * 1428.5714).toFixed(2), get(pp, 'Unit Price'));
const off = parse(buildDtoolsCsv(locs, items.map((i) => (i.id === 'pp' ? { ...i, included: false } : i)), labor, rates, result, { includeShipping: false }).csv);
const hotel = find((r) => get(r, 'Model') === 'Hotel')!;
check('travel: Item row in Technical Services, qty × unit', get(hotel, 'Location') === 'Technical Services' && get(hotel, 'Quantity') === '8' && get(hotel, 'Unit Cost') === '131' && get(hotel, 'Unit Price') === '163.75' && get(hotel, 'Margin') === '0.2');
check('Premier Protect off → not in the file', !off.some((r) => r[head.indexOf('Model')] === 'Premier Protect'));
check('no legacy company names', !/Premiere|Net100|Kane|Cable Solutions/.test(out.csv));
check('rooms before Labor and Services', rows.findIndex((r) => get(r, 'Location') === 'Labor and Services') > rows.findIndex((r) => get(r, 'Model') === 'FW-85BZ40P'));

// ── Review flags (spec §9) ──
{
  const ri = (p: Partial<ReviewItem> & Pick<ReviewItem, 'id' | 'role'>): ReviewItem => ({
    manufacturer: 'Acme', model: 'X', locationName: 'Room', unitCost: 10, unitPrice: 14, pricedFrom: 'ADI', pricedOn: '2026-12-16',
    attachmentPath: null, isOfe: false, noLabor: false, included: true, laborType: null, calc: null, approvalStatus: 'not_required', ...p,
  });
  const seeded = { ...rates, labor: { ...rates.labor, Install: { cost: 56.65, price: 103, seedCost: 56.65, seedPrice: 103 } } };
  const flags = reviewEstimate([
    ri({ id: 'a', role: 'equipment' }),                                         // catalog line with labor: clean
    ri({ id: 'b', role: 'custom' }),                                            // custom, no quote file → fix
    ri({ id: 'c', role: 'custom', attachmentPath: 'p/q.pdf' }),                 // custom with file → approve
    ri({ id: 'd', role: 'equipment' }),                                         // no labor → fix
    ri({ id: 'e', role: 'calc_misc', calc: { costPct: 5, marginPct: 30 } }),    // default → nothing
    ri({ id: 'f', role: 'calc_sh', calc: { costPct: 4, pricePct: 6.5 } }),      // changed → approve
    ri({ id: 'g', role: 'warranty_protect', included: false }),                 // off → approve
    ri({ id: 'h', role: 'project_labor', model: 'Subcontractor', unitCost: null, unitPrice: null }), // no cost → fix
  ], new Map([['a', 1], ['b', 1], ['c', 1]]), { ...seeded, labor: { ...seeded.labor, Install: { ...seeded.labor.Install, price: 110 } } });
  const has = (level: string, id?: string, text?: string) => flags.some((f) => f.level === level && (id === undefined || f.itemId === id) && (!text || f.label.includes(text) || f.detail.includes(text)));
  check('review: clean catalog line has no flags', !flags.some((f) => f.itemId === 'a'));
  check('review: custom line without quote fails', has('fix', 'b', 'Quote'));
  check('review: custom line with quote needs approval', has('approve', 'c') && !has('fix', 'c'));
  check('review: line with no labor fails', has('fix', 'd', 'no labor'));
  check('review: default Misc passes', !flags.some((f) => f.itemId === 'e'));
  check('review: changed S&H needs approval', has('approve', 'f'));
  check('review: Premier Protect off needs approval', has('approve', 'g'));
  check('review: fixed cost line without cost fails', has('fix', 'h'));
  check('review: changed labor rate needs approval', has('approve', undefined, 'Install rate changed'));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
