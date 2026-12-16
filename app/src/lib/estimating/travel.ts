// Travel calculator (spec §7). Pure; fixture-checked by
// scripts/estimating-fixtures/check-travel.mts.
//
// One travel block (a crew trip, a programmer visit…) produces the standard
// D-Tools travel lines in Technical Services:
//   Hotel        people × trips × nights at the GSA lodging rate for the month
//   Per Diem     people × trips × days at GSA M&IE, first and last day at 75%
//   Airfare      people × trips (round trips) at the East / West / custom fare   (flying)
//   Rental Car   cars × trips × days at the daily rate                          (flying)
//   Mileage      vehicles × trips × round-trip miles at the GSA POV rate        (driving)
//   Travel Hours people × trips × hours at the estimate's Travel Hours rate
// Every line but Travel Hours is priced at the travel margin (20% today: real
// projects show Per Diem $75 → $93.75). GSA lodging excludes hotel taxes.

export type TravelMode = 'fly' | 'drive';
export type FareKind = 'east' | 'west' | 'custom';

export interface TravelInputs {
  people: number;
  trips: number;
  nightsPerTrip: number;
  /** Travel days per trip (M&IE days); usually nights + 1. */
  daysPerTrip: number;
  /** Calendar month and year of the trip (picks the GSA lodging month and fiscal year). */
  month: number;
  year: number;
  /** Destination ZIP for the GSA lookup (the site's by default). */
  zip: string;
  mode: TravelMode;
  fare: FareKind;
  customFare: number;
  rentalCars: number;
  /** Rental days per trip; defaults to the travel days. */
  rentalDays: number | null;
  vehicles: number;
  milesOneWay: number;
  /** Travel hours per person per trip (there and back). */
  travelHoursPerTrip: number;
  /** Rates used (from GSA, or typed when GSA isn't available). */
  lodging: number;
  mie: number;
  ratesSource: 'gsa' | 'manual';
  firstLastDay75: boolean;
}

export interface TravelRates {
  marginPct: number;
  mileageRate: number;
  airfareEast: number;
  airfareWest: number;
  rentalCarDay: number;
  travelHours: { cost: number; price: number };
}

export interface TravelLine { model: TravelModel; qty: number; unitCost: number; unitPrice: number; description: string }
export type TravelModel = 'Hotel' | 'Per Diem' | 'Airfare' | 'Rental Car' | 'Mileage' | 'Travel Hours';
export const TRAVEL_MODELS: TravelModel[] = ['Hotel', 'Per Diem', 'Airfare', 'Rental Car', 'Mileage', 'Travel Hours'];

export const defaultTravelInputs = (zip: string, now = new Date()): TravelInputs => ({
  people: 2, trips: 1, nightsPerTrip: 4, daysPerTrip: 5,
  month: now.getMonth() + 1, year: now.getFullYear(), zip,
  mode: 'drive', fare: 'east', customFare: 0, rentalCars: 1, rentalDays: null,
  vehicles: 1, milesOneWay: 0, travelHoursPerTrip: 0,
  lodging: 0, mie: 0, ratesSource: 'manual', firstLastDay75: true,
});

/** GSA rates run on the federal fiscal year (Oct–Sep): October 2026 is FY2027. */
export const fiscalYear = (month: number, year: number) => (month >= 10 ? year + 1 : year);

const n = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);
const r4 = (v: number) => Math.round((v + Number.EPSILON) * 10000) / 10000;
const money = (v: number) => `$${v.toFixed(2)}`;

/** M&IE for one person on one trip of `days` travel days. */
export function mieForTrip(days: number, mie: number, firstLast75: boolean): number {
  const d = Math.floor(n(days));
  if (d === 0) return 0;
  if (!firstLast75) return d * mie;
  if (d === 1) return 0.75 * mie;
  return (d - 2) * mie + 2 * 0.75 * mie;
}

export function computeTravelLines(i: TravelInputs, rates: TravelRates): TravelLine[] {
  const people = Math.floor(n(i.people));
  const trips = Math.floor(n(i.trips));
  const nights = Math.floor(n(i.nightsPerTrip));
  const days = Math.floor(n(i.daysPerTrip));
  const priced = (cost: number) => (rates.marginPct >= 100 ? cost : cost / (1 - rates.marginPct / 100));
  const out: TravelLine[] = [];
  const push = (model: TravelModel, qty: number, unitCost: number, description: string, unitPrice = priced(unitCost)) => {
    if (qty > 0 && unitCost >= 0) out.push({ model, qty: r4(qty), unitCost: r4(unitCost), unitPrice: r4(unitPrice), description });
  };

  push('Hotel', people * trips * nights, n(i.lodging),
    `${people} people × ${trips} trip${trips === 1 ? '' : 's'} × ${nights} nights at ${money(n(i.lodging))}/night${i.ratesSource === 'gsa' ? ' (GSA, before hotel taxes)' : ''}`);

  const personDays = people * trips * days;
  if (personDays > 0) {
    const total = people * trips * mieForTrip(days, n(i.mie), i.firstLastDay75);
    push('Per Diem', personDays, total / personDays,
      `${people} people × ${trips} trip${trips === 1 ? '' : 's'} × ${days} days at ${money(n(i.mie))} M&IE${i.firstLastDay75 && days > 0 ? ', first and last day at 75%' : ''}`);
  }

  if (i.mode === 'fly') {
    const fare = i.fare === 'east' ? rates.airfareEast : i.fare === 'west' ? rates.airfareWest : n(i.customFare);
    push('Airfare', people * trips, fare, `${people} people × ${trips} round trip${trips === 1 ? '' : 's'} at ${money(fare)} (${i.fare === 'custom' ? 'quoted fare' : i.fare === 'east' ? 'East Coast' : 'West Coast'})`);
    const rentalDays = i.rentalDays === null ? days : Math.floor(n(i.rentalDays));
    push('Rental Car', Math.floor(n(i.rentalCars)) * trips * rentalDays, rates.rentalCarDay,
      `${Math.floor(n(i.rentalCars))} car${n(i.rentalCars) === 1 ? '' : 's'} × ${trips} trip${trips === 1 ? '' : 's'} × ${rentalDays} days at ${money(rates.rentalCarDay)}/day`);
  } else {
    const miles = Math.floor(n(i.vehicles)) * trips * n(i.milesOneWay) * 2;
    push('Mileage', miles, rates.mileageRate,
      `${Math.floor(n(i.vehicles))} vehicle${n(i.vehicles) === 1 ? '' : 's'} × ${trips} trip${trips === 1 ? '' : 's'} × ${n(i.milesOneWay) * 2} miles round trip at $${rates.mileageRate}/mile (GSA)`);
  }

  push('Travel Hours', people * trips * n(i.travelHoursPerTrip), rates.travelHours.cost,
    `${people} people × ${trips} trip${trips === 1 ? '' : 's'} × ${n(i.travelHoursPerTrip)} h`, rates.travelHours.price);
  return out;
}

/** The "travel likely required" rule (bid pipeline §9 with D-14): over 50 miles, or any programming. */
export function travelTrigger(branchMiles: number | null, programmingHours: number): string | null {
  const far = branchMiles !== null && branchMiles > 50;
  const prog = programmingHours > 0;
  if (far && prog) return `The site is ${branchMiles} miles from the branch and the estimate includes programming.`;
  if (far) return `The site is ${branchMiles} miles from the branch (over 50).`;
  if (prog) return 'The estimate includes programming (a lead tech and programmer travel for commissioning).';
  return null;
}
