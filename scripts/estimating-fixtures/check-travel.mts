// Fixture checks for the travel calculator (app/src/lib/estimating/travel.ts).
//
//   node scripts/estimating-fixtures/check-travel.mts
import {
  computeTravelLines, defaultTravelInputs, fiscalYear, mieForTrip, travelTrigger, type TravelInputs, type TravelRates,
} from '../../app/src/lib/estimating/travel.ts';

let pass = 0, fail = 0;
const near = (a: number, b: number, tol = 0.005) => Math.abs(a - b) <= tol;
function check(name: string, ok: boolean, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  (${detail})`}`);
}

const rates: TravelRates = { marginPct: 20, mileageRate: 0.76, airfareEast: 300, airfareWest: 600, rentalCarDay: 55, travelHours: { cost: 50.05, price: 95 } };
// Raleigh FY2026: lodging $131, M&IE $74 (checked against the live GSA API 2026-12-16).
const base: TravelInputs = { ...defaultTravelInputs('27609', new Date(2026, 2, 1)), lodging: 131, mie: 74, ratesSource: 'gsa' };

check('fiscal year: Sep 2026 → FY2026', fiscalYear(9, 2026) === 2026);
check('fiscal year: Oct 2026 → FY2027', fiscalYear(10, 2026) === 2027);
check('M&IE: 5 days, first/last at 75%', near(mieForTrip(5, 74, true), 3 * 74 + 1.5 * 74));
check('M&IE: 1 day = 75%', near(mieForTrip(1, 74, true), 55.5));
check('M&IE: 2 days = two 75% days', near(mieForTrip(2, 74, true), 111));
check('M&IE: no 75% rule', near(mieForTrip(5, 74, false), 370));
check('M&IE: 0 days = 0', mieForTrip(0, 74, true) === 0);

// Drive: 2 people, 1 trip, 4 nights, 5 days, 120 miles one way, 4 h travel each.
const drive = computeTravelLines({ ...base, mode: 'drive', vehicles: 1, milesOneWay: 120, travelHoursPerTrip: 4 }, rates);
const line = (ls: typeof drive, m: string) => ls.find((l) => l.model === m);
check('drive: hotel = 8 room-nights at $131', line(drive, 'Hotel')?.qty === 8 && line(drive, 'Hotel')?.unitCost === 131);
check('drive: hotel price at 20% margin', near(line(drive, 'Hotel')!.unitPrice, 163.75));
const pd = line(drive, 'Per Diem')!;
check('drive: per diem = 10 person-days, total = 2 × (3×74 + 1.5×74)', pd.qty === 10 && near(pd.qty * pd.unitCost, 2 * 4.5 * 74), `${pd.qty} × ${pd.unitCost}`);
check('drive: mileage = 240 miles at $0.76', line(drive, 'Mileage')?.qty === 240 && line(drive, 'Mileage')?.unitCost === 0.76);
check('drive: mileage price $0.95 (20%)', near(line(drive, 'Mileage')!.unitPrice, 0.95));
check('drive: no airfare or rental car', !line(drive, 'Airfare') && !line(drive, 'Rental Car'));
check('drive: travel hours = 8 at the labor rate (no margin formula)', line(drive, 'Travel Hours')?.qty === 8 && line(drive, 'Travel Hours')?.unitPrice === 95);

// Fly West: 3 people, 2 trips, 2 cars, rental days default to travel days.
const fly = computeTravelLines({ ...base, mode: 'fly', people: 3, trips: 2, fare: 'west', rentalCars: 2 }, rates);
check('fly: airfare = 6 round trips at $600', line(fly, 'Airfare')?.qty === 6 && line(fly, 'Airfare')?.unitCost === 600);
check('fly: airfare price $750 (matches real projects: $300 → $375 at 20%)', near(line(fly, 'Airfare')!.unitPrice, 750));
check('fly: rental = 2 cars × 2 trips × 5 days', line(fly, 'Rental Car')?.qty === 20);
check('fly: no mileage', !line(fly, 'Mileage'));
const custom = computeTravelLines({ ...base, mode: 'fly', fare: 'custom', customFare: 412.5, rentalDays: 3 }, rates);
check('fly: custom fare', line(custom, 'Airfare')?.unitCost === 412.5);
check('fly: rental days override', line(custom, 'Rental Car')?.qty === 3);
check('zero quantities produce no lines', computeTravelLines({ ...base, people: 0 }, rates).length === 0);
check('no travel hours → no Travel Hours line', !line(computeTravelLines(base, rates), 'Travel Hours'));
check('real-project per diem price: $75 → $93.75', near(computeTravelLines({ ...base, mie: 75, firstLastDay75: false }, rates).find((l) => l.model === 'Per Diem')!.unitPrice, 93.75));

check('trigger: over 50 miles', /over 50/.test(travelTrigger(51, 0) ?? ''));
check('trigger: programming', /programming/.test(travelTrigger(10, 4) ?? ''));
check('trigger: none at 50 miles and no programming', travelTrigger(50, 0) === null && travelTrigger(null, 0) === null);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
