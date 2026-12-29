// Auto-Review labor check, phase 3: the per-room labor rows, MHCC, and the
// project rows. Product Spec/auto-review-labor-spec.md §3.2, §3.3, §5.1.
//
// Pure module (no Deno / Node / Supabase APIs).
//
// D-Tools shape (confirmed on saved payloads):
//   room labor = TypeId 2, LaborType 'Item' rows in the room's location, named by
//   Model ("Bench Testing/Configuration", "Cabling", "Commissioning", "Programming")
//   and ItemLaborTypes[0].Name (Bench, Cabling, …). Quantity = TotalHours, which
//   is ItemLaborTypes.Hours × a count × the type's NPL (Bench 6 × 3 rooms = 18;
//   Cabling 6 × 1.03 = 6.18). Raw hours = Hours × count, with the count recovered
//   from TotalHours ÷ Hours ÷ NPL.
//   project labor = the same kind of rows in Technical Services / Labor and
//   Services: Engineering, Mobilization, Training, Travel Hours, Airfare, …
//
// A room with no row for a type is read as 0 hours: the guide doesn't require
// zero rows, so only a row that SHOULD have hours is worth a note. Findings with
// no line to sit on (a missing row, a missing MHCC line, project gaps) are page
// findings: shown in the app and the PDF, not written to D-Tools.

import { type LaborClass } from './laborRules.ts';
import { deviceKey, type DeviceClassRow } from './classifyDevices.ts';
import type { DtoolsItem } from './catalogCheck.ts';
import { fmtHrs } from './laborCheck.ts';

// ── Types ───────────────────────────────────────────────────────────────────

export interface RoomLaborConfig {
  roomTolerancePct: number;               // default 25
  roomToleranceMinHrs: number;            // default 1
  cablingHighMultiple: number;            // default 3
  mhccMinPct: number;                     // default 2
  mhccMaxPct: number;                     // default 5 (the guide's figure, quoted in notes)
  /** MHCC gets a high note only above this %: ICs round the allowance up to a round dollar figure. */
  mhccFlagAbovePct: number;               // default 6 (decided 2026-12-29)
  /** Rooms with less material cost than this skip the MHCC checks (a single speaker zone). */
  mhccMinMaterial: number;                // default 1000
  /** Engineering tier tolerance (%), on top of the ±1 tier band. */
  engineeringTolerancePct: number;        // default 15
}

export const DEFAULT_ROOM_CONFIG: RoomLaborConfig = {
  roomTolerancePct: 25,
  roomToleranceMinHrs: 1,
  cablingHighMultiple: 3,
  mhccMinPct: 2,
  mhccMaxPct: 5,
  mhccFlagAbovePct: 6,
  mhccMinMaterial: 1000,
  engineeringTolerancePct: 15,
};

export type RoomLaborType = 'bench' | 'cabling' | 'commissioning' | 'programming';
export type ProjectLaborType = 'engineering' | 'mobilization' | 'training' | 'travel';

export type RoomRuleId =
  | 'BENCH_OFF' | 'CABLING_LOW' | 'CABLING_HIGH' | 'COMMISSIONING_RANGE'
  | 'PROGRAMMING_MISSING' | 'PROGRAMMING_UNEXPECTED' | 'PROGRAMMING_RANGE'
  | 'MHCC_MISSING' | 'MHCC_RANGE' | 'MHCC_LABOR' | 'MHCC_PROJECT_BUCKET'
  | 'ENGINEERING_TIER' | 'ENGINEERING_MISSING' | 'MOBILIZATION_MISSING'
  | 'TRAINING_RANGE' | 'TRAINING_MISSING' | 'TRAVEL_REMINDER';

/** A D-Tools line (labor row or MHCC product line) that gets a note. */
export interface RowNote {
  siItemId: string;
  room: string;
  model: string;
  rules: RoomRuleId[];
  note: string;                           // "Labor: …" body, no "[AR]" prefix
}

export interface PageFinding {
  rule: RoomRuleId;
  room: string | null;                    // null = whole project
  text: string;
}

export interface RoomSummary {
  locationId: string;
  room: string;
  headEnd: boolean;
  devices: { displays: number; cameras: number; speakers: number; mics: number; racks: number; smart: number };
  conferencing: boolean;
  needsProgramming: boolean;
  quoted: Record<RoomLaborType, number | null>;     // raw hours; null = no row
  expected: Record<RoomLaborType, { min: number; max: number } | null>;
  material: number;
  mhcc: { cost: number; pct: number | null; hours: number } | null;
}

export interface RoomLaborResult {
  rowNotes: RowNote[];
  page: PageFinding[];
  rooms: RoomSummary[];
  project: {
    value: number;                        // Σ product InstallPrice (equipment + install labor, sell)
    region: string | null;
    roomTypes: string[];
    quoted: Record<ProjectLaborType, number | null>;
    expected: { engineering: { min: number; max: number; guide: number }; training: { min: number; max: number } | null };
  };
  /** Every room / project labor row with its raw hours (for the app and for clearing old notes). */
  laborRows: { siItemId: string; room: string; type: string; model: string; rawHours: number; totalHours: number }[];
  counts: Partial<Record<RoomRuleId, number>>;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

const num = (v: unknown): number => {
  const n = typeof v === 'string' ? parseFloat(v) : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const hrs = (h: number) => `${fmtHrs(h)} ${h === 1 ? 'hr' : 'hrs'}`;
const span = (r: { min: number; max: number }) =>
  r.max === Infinity ? `${fmtHrs(r.min)}+` : r.min === r.max ? fmtHrs(r.min) : `${fmtHrs(r.min)}–${fmtHrs(r.max)}`;
const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const MISC_RE = /\bmisc(ellaneous)?\b.*\b(hardware|cables?|connectors?)\b/i;
const PROJECT_LOCATION_RE = /labor (and|&) services|technical services|extended service/i;
/** Spare / attic stock: equipment handed over, not installed in a room. */
const STOCK_LOCATION_RE = /attic stock|\bspares?\b|\bstock\b/i;
/** Equipment rooms by name: the system's core is commissioned and programmed here. */
const HEAD_END_NAME_RE = /\b(av core|core|mdf|idf|head ?end|rack room|server room|equipment room|networking equipment)\b/i;

function rowType(it: DtoolsItem): RoomLaborType | ProjectLaborType | 'other' {
  const ilt = String(((it as any).ItemLaborTypes ?? [])[0]?.Name ?? '').toLowerCase();
  const model = String(it.Model ?? '').toLowerCase();
  const s = `${ilt} ${model}`;
  if (/\bbench\b/.test(s)) return 'bench';
  if (/\bcabling\b/.test(s)) return 'cabling';
  if (/\bcommissioning\b/.test(s)) return 'commissioning';
  if (/\bprogramming\b/.test(s)) return 'programming';
  if (/\bengineering\b/.test(s)) return 'engineering';
  if (/\bmobilization\b/.test(s)) return 'mobilization';
  if (/\btraining\b/.test(s)) return 'training';
  if (/\btravel\b|airfare|hotel|per diem|rental car|mileage/.test(s)) return 'travel';
  return 'other';
}

/** Per labor type, the NPL seen on single-count rows (factor between 0.95 and 1.6). */
function rowNpl(rows: { type: string; factor: number }[]): Map<string, number> {
  const by = new Map<string, number[]>();
  for (const r of rows) if (r.factor >= 0.95 && r.factor < 1.6) by.set(r.type, [...(by.get(r.type) ?? []), r.factor]);
  const out = new Map<string, number>();
  for (const [t, list] of by) {
    const s = [...list].sort((a, b) => a - b);
    out.set(t, s[Math.floor(s.length / 2)]);
  }
  return out;
}

/** Room "type" for the Training count: last path segment, no numbers, no "(Typical of N)". */
export function roomTypeName(fullName: string): string {
  const last = fullName.split(/[\\/]/).pop() ?? fullName;
  return last.toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/typical of \d+( locations?)?/g, ' ')
    .replace(/\b(rm|room)\b\.?/g, ' room ')
    .replace(/[0-9]+[a-z]?\b/g, ' ')
    .replace(/[^a-z]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const ENGINEERING_TIERS = [ // guide 1/14/26 hours; skill $ bands decide the size
  { upTo: 100_000, hours: 8 },
  { upTo: 400_000, hours: 20 },
  { upTo: 1_000_000, hours: 40 },
  { upTo: Infinity, hours: 80 },
];

function mhccLaborTier(cost: number): number {
  if (cost <= 500) return 1;
  if (cost <= 1500) return 2;
  if (cost <= 3000) return 4;
  if (cost <= 6000) return 6;
  return 8;
}
const MHCC_TIERS = [1, 2, 4, 6, 8];

// ── The check ───────────────────────────────────────────────────────────────

export function runRoomLaborCheck(
  items: DtoolsItem[],
  locations: Map<string, string>,
  classes: Map<string, DeviceClassRow>,
  opts: { businessUnit?: string | null; cfg?: RoomLaborConfig } = {},
): RoomLaborResult {
  const cfg = opts.cfg ?? DEFAULT_ROOM_CONFIG;
  const rowNotes = new Map<string, RowNote>();
  const page: PageFinding[] = [];
  const counts: Partial<Record<RoomRuleId, number>> = {};
  const noteRow = (siItemId: string, room: string, model: string, rule: RoomRuleId, text: string) => {
    counts[rule] = (counts[rule] ?? 0) + 1;
    const n = rowNotes.get(siItemId);
    if (n) { n.rules.push(rule); n.note += `; ${text}`; }
    else rowNotes.set(siItemId, { siItemId, room, model, rules: [rule], note: `Labor: ${text}` });
  };
  const notePage = (rule: RoomRuleId, room: string | null, text: string) => {
    counts[rule] = (counts[rule] ?? 0) + 1;
    page.push({ rule, room, text });
  };
  const slack = (v: number) => Math.max(v * (cfg.roomTolerancePct / 100), cfg.roomToleranceMinHrs);

  // 1. Labor rows → raw hours.
  const rawRows = items
    .filter((it) => Number(it.TypeId) === 2 && (it as any).LaborType === 'Item')
    .map((it) => {
      const ilt = ((it as any).ItemLaborTypes ?? [])[0] ?? {};
      const h = num(ilt.Hours);
      const total = num(ilt.TotalHours) || num(it.Quantity);
      return { it, type: rowType(it), hours: h, total, factor: h > 0 ? total / h : 0 };
    });
  const npl = rowNpl(rawRows);
  const laborRows = rawRows.map((r) => {
    const n = npl.get(r.type) ?? 1;
    const count = r.hours > 0 ? Math.max(1, Math.round(r.factor / n)) : 0;
    const locationId = String(r.it.LocationId ?? '');
    return {
      siItemId: String(r.it.SIItemId ?? ''), locationId, room: locations.get(locationId) ?? '',
      type: r.type, model: String(r.it.Model ?? ''), rawHours: r.hours * count, totalHours: r.total, count,
      unitPrice: num(r.it.UnitPrice), quantity: num(r.it.Quantity),
    };
  });

  // 2. Rooms: what's in each location.
  type Room = RoomSummary & { roomCount: Record<RoomLaborType, number>; rows: Partial<Record<RoomLaborType, typeof laborRows>>; mhccLines: DtoolsItem[]; hasCableLines: boolean; dsp: boolean; userFacing: boolean; rackRange: { min: number; max: number } };
  const rooms = new Map<string, Room>();
  const roomFor = (locationId: string): Room => {
    let r = rooms.get(locationId);
    if (!r) {
      r = {
        locationId, room: locations.get(locationId) ?? '', headEnd: false,
        devices: { displays: 0, cameras: 0, speakers: 0, mics: 0, racks: 0, smart: 0 },
        conferencing: false, needsProgramming: false,
        quoted: { bench: null, cabling: null, commissioning: null, programming: null },
        expected: { bench: null, cabling: null, commissioning: null, programming: null },
        material: 0, mhcc: null, rows: {}, roomCount: { bench: 0, cabling: 0, commissioning: 0, programming: 0 },
        mhccLines: [], hasCableLines: false, dsp: false, userFacing: false,
        rackRange: { min: 0, max: 0 },
      };
      rooms.set(locationId, r);
    }
    return r;
  };
  let projectValue = 0;
  let anyProgrammable = false;
  const control = new Set<string>();
  for (const it of items) {
    if (Number(it.TypeId) !== 1 || (it as any).IsOptional) continue;
    const locationId = String(it.LocationId ?? '');
    const qty = num(it.Quantity);
    projectValue += num((it as any).InstallPrice);
    const isMhcc = MISC_RE.test(`${it.Model ?? ''} ${it.Description ?? ''}`);
    const room = roomFor(locationId);
    if (isMhcc) { room.mhccLines.push(it); continue; }
    room.material += qty * num(it.UnitCost);
    const c = classes.get(deviceKey(it.Manufacturer, it.Model).key);
    if (!c) continue;
    const n = qty * Math.max(1, c.units_per_item);
    const cls: LaborClass = c.labor_class;
    const sig = new Set(c.signals);
    if (cls === 'display' || cls === 'projector') room.devices.displays += n;
    if (cls === 'ptz_camera' || cls === 'camera' || cls === 'vc_bar' || cls === 'vc_room_kit') room.devices.cameras += n;
    if (cls.startsWith('speaker_')) room.devices.speakers += n;
    if (cls === 'microphone') room.devices.mics += n;
    if (cls === 'rack') {
      room.devices.racks += n;
      const ru = c.rack_ru;
      room.rackRange.min += n * (ru === null ? 4 : ru < 24 ? 4 : 8);
      room.rackRange.max += n * (ru === null ? 8 : ru < 24 ? 4 : 8);
    }
    if (cls === 'cable') room.hasCableLines = true;
    if (c.smart) room.devices.smart += n;
    if (sig.has('conferencing') || cls === 'vc_bar' || cls === 'vc_room_kit' || cls === 'conferencing_bundle') room.conferencing = true;
    if (sig.has('dsp') || cls === 'conferencing_bundle') room.dsp = true;
    if (sig.has('control') || cls === 'touch_panel' || cls === 'tablet_control') control.add(locationId);
    if (['display', 'projector', 'touch_panel', 'tablet_control', 'vc_bar', 'vc_room_kit', 'conferencing_bundle', 'microphone'].includes(cls)) room.userFacing = true;
    if (cls === 'large_box' && sig.has('dsp')) room.headEnd = true;
  }
  for (const r of rooms.values()) {
    r.needsProgramming = r.dsp || control.has(r.locationId);
    if (r.needsProgramming) anyProgrammable = true;
    // Head-end: a large DSP/core, a rack with a DSP, or an equipment room by name.
    r.headEnd = r.headEnd || (r.devices.racks > 0 && r.dsp) || HEAD_END_NAME_RE.test(r.room);
  }
  for (const row of laborRows) {
    if (row.type === 'bench' || row.type === 'cabling' || row.type === 'commissioning' || row.type === 'programming') {
      const r = roomFor(row.locationId);
      r.rows[row.type] = [...(r.rows[row.type] ?? []), row];
      r.quoted[row.type] = (r.quoted[row.type] ?? 0) + row.rawHours;
      // "Typical of N": one row × N (count) or N copies of the row. Either way, rooms = Σ counts.
      r.roomCount[row.type] += Math.max(1, row.count);
    }
  }
  // Programmed from a shared core: a head-end room (rack + DSP) carries programming hours.
  const sharedCore = [...rooms.values()].some((r) => r.headEnd && (r.quoted.programming ?? 0) > 0);

  // 3. Per-room checks.
  const isRoom = (r: Room) => !PROJECT_LOCATION_RE.test(r.room) && !STOCK_LOCATION_RE.test(r.room) &&
    (r.devices.displays + r.devices.cameras + r.devices.speakers + r.devices.mics + r.devices.racks + r.devices.smart > 0);
  const target = (r: Room, type: RoomLaborType) => {
    const rows = r.rows[type] ?? [];
    return rows.length ? [...rows].sort((a, b) => b.rawHours - a.rawHours)[0] : null;
  };
  // A finding for a room with no row of that type waits here: if the whole
  // project has no rows of the type, it becomes one project finding.
  const missing = new Map<RoomLaborType, { rule: RoomRuleId; room: string; text: string; min: number; max: number }[]>();
  const check = (r: Room, type: RoomLaborType, rule: RoomRuleId, text: string) => {
    const row = target(r, type);
    if (row) { noteRow(row.siItemId, r.room, row.model, rule, text); return; }
    const exp = r.expected[type] ?? { min: 0, max: 0 };
    missing.set(type, [...(missing.get(type) ?? []), { rule, room: r.room, text, min: exp.min, max: exp.max }]);
  };
  for (const r of rooms.values()) {
    if (!isRoom(r)) continue;
    const d = r.devices;

    // Bench: 1 hr per 2 smart devices + rack + 0.25 per display.
    const bench = { min: d.smart / 2 + r.rackRange.min + d.displays * 0.25, max: d.smart / 2 + r.rackRange.max + d.displays * 0.25 };
    r.expected.bench = bench;
    const qb = r.quoted.bench ?? 0;
    if (bench.max > 0 && (qb < bench.min - slack(bench.min) || qb > bench.max + slack(bench.max))) {
      const parts = [
        d.smart ? `${d.smart} smart device${d.smart === 1 ? '' : 's'} = ${fmtHrs(d.smart / 2)}` : '',
        d.racks ? `rack${d.racks === 1 ? '' : 's'} = ${span(r.rackRange)}` : '',
        d.displays ? `${d.displays} display${d.displays === 1 ? '' : 's'} = ${fmtHrs(d.displays * 0.25)}` : '',
      ].filter(Boolean).join(', ');
      check(r, 'bench', 'BENCH_OFF', `Bench ${r.quoted.bench === null ? 'missing' : hrs(qb)}; recount ${span(bench)} (${parts})`);
    }

    // Cabling: countable floor; pathway runs aren't visible.
    const floor = d.displays + d.cameras + d.speakers + d.mics + 2 * d.racks;
    r.expected.cabling = { min: floor, max: floor * cfg.cablingHighMultiple };
    const qc = r.quoted.cabling ?? 0;
    const floorText = [
      d.displays ? `${d.displays} display` : '', d.cameras ? `${d.cameras} camera` : '', d.speakers ? `${d.speakers} speaker` : '',
      d.mics ? `${d.mics} mic` : '', d.racks ? `${d.racks} rack × 2` : '',
    ].filter(Boolean).join(' + ');
    if (floor > 0 && qc < floor - slack(floor)) {
      check(r, 'cabling', 'CABLING_LOW', `Cabling ${r.quoted.cabling === null ? 'missing' : hrs(qc)}; at least ${fmtHrs(floor)} (${floorText}), plus 2 per field-terminated run`);
    } else if (floor > 0 && qc > floor * cfg.cablingHighMultiple + slack(floor) && !r.headEnd) {
      check(r, 'cabling', 'CABLING_HIGH', `Cabling ${hrs(qc)} is over ${cfg.cablingHighMultiple}× the device count (${fmtHrs(floor)}: ${floorText}); check field-terminated runs`);
    }

    // Commissioning: range per room by conferencing, compared per room.
    const comm = r.conferencing ? { min: 2, max: 8 } : { min: 0.5, max: 4 };
    const nComm = Math.max(1, r.roomCount.commissioning);
    r.expected.commissioning = { min: comm.min * nComm, max: comm.max * nComm };
    const qm = r.quoted.commissioning ?? 0;
    const perComm = qm / nComm;
    const low = perComm < comm.min * (1 - cfg.roomTolerancePct / 100) - 1e-6;
    const high = perComm > comm.max * (1 + cfg.roomTolerancePct / 100) + 1e-6 && !r.headEnd;
    if (low || high) {
      const quoted = r.quoted.commissioning === null ? 'missing' : nComm > 1 ? `${hrs(perComm)} per room × ${nComm} rooms` : hrs(qm);
      check(r, 'commissioning', 'COMMISSIONING_RANGE',
        `Commissioning ${quoted}; ${span(comm)} per room ${r.conferencing ? 'with' : 'without'} conferencing`);
    }

    // Programming: only where a DSP or control is present; control + DSP stack.
    const isControl = control.has(r.locationId);
    const prog = { min: (isControl ? 8 : 0) + (r.dsp ? 4 : 0), max: (isControl ? 24 : 0) + (r.dsp ? 8 : 0) };
    const nProg = Math.max(1, r.roomCount.programming);
    r.expected.programming = r.needsProgramming ? { min: prog.min * nProg, max: prog.max * nProg } : { min: 0, max: 0 };
    const qp = r.quoted.programming ?? 0;
    const perProg = qp / nProg;
    const quotedProg = nProg > 1 ? `${hrs(perProg)} per room × ${nProg} rooms` : hrs(qp);
    const what = [isControl ? 'control (8–24)' : '', r.dsp ? 'DSP (4–8)' : ''].filter(Boolean).join(' + ');
    if (!r.needsProgramming && qp > 0 && !anyProgrammable) {
      check(r, 'programming', 'PROGRAMMING_UNEXPECTED', `Programming ${hrs(qp)}, but nothing on this project needs programming (no DSP, control processor or touch panel)`);
    } else if (r.needsProgramming && qp <= 0 && !sharedCore) {
      check(r, 'programming', 'PROGRAMMING_MISSING', `No programming hours; room has ${what}. Fine if it's programmed with a shared core`);
    } else if (r.needsProgramming && qp > 0 && !sharedCore && perProg < prog.min * (1 - cfg.roomTolerancePct / 100) - 1e-6) {
      check(r, 'programming', 'PROGRAMMING_RANGE', `Programming ${quotedProg}; ${span(prog)} per room for ${what}`);
    } else if (r.needsProgramming && perProg > prog.max * (1 + cfg.roomTolerancePct / 100) + 1e-6 && !r.headEnd) {
      check(r, 'programming', 'PROGRAMMING_RANGE', `Programming ${quotedProg}; ${span(prog)} per room for ${what}`);
    }

    // MHCC: 2–5% of the room's material cost, with its own install labor.
    if (r.material >= cfg.mhccMinMaterial) {
      if (!r.mhccLines.length) {
        r.mhcc = null;
      } else {
        const cost = r.mhccLines.reduce((s, it) => s + num(it.Quantity) * num(it.UnitCost), 0);
        const hours = r.mhccLines.reduce((s, it) => s + num(it.Quantity) * ((it as any).ItemLaborTypes ?? []).reduce((a: number, lt: any) => a + num(lt.Hours), 0), 0);
        const pct = r.material > 0 ? (cost / r.material) * 100 : null;
        r.mhcc = { cost, pct, hours };
        const line = r.mhccLines[0];
        const id = String(line.SIItemId ?? '');
        if (pct !== null && id) {
          const guide = `guide ${fmtHrs(cfg.mhccMinPct)}–${fmtHrs(cfg.mhccMaxPct)}%`;
          if (pct > Math.max(cfg.mhccFlagAbovePct, cfg.mhccMaxPct) + 0.05) {
            noteRow(id, r.room, String(line.Model ?? ''), 'MHCC_RANGE', `MHCC ${money(cost)} is ${pct.toFixed(1)}% of ${money(r.material)} room material; ${guide}`);
          } else if (pct < cfg.mhccMinPct - 0.05 && !r.hasCableLines) {
            noteRow(id, r.room, String(line.Model ?? ''), 'MHCC_RANGE', `MHCC ${money(cost)} is ${pct.toFixed(1)}% of ${money(r.material)} room material and no cables are itemized; ${guide}`);
          }
          const tier = mhccLaborTier(cost);
          const i = MHCC_TIERS.indexOf(tier);
          const lo = MHCC_TIERS[Math.max(0, i - 1)];
          const hi = MHCC_TIERS[Math.min(MHCC_TIERS.length - 1, i + 1)];
          if (hours < lo - 1e-6 || hours > hi + 1e-6) {
            noteRow(id, r.room, String(line.Model ?? ''), 'MHCC_LABOR', `MHCC install ${hrs(hours)}; ${fmtHrs(tier)} for a ${money(cost)} allowance (${fmtHrs(lo)}–${fmtHrs(hi)} accepted)`);
          }
        }
      }
    }
  }

  // Shared core: one project-wide programming check instead of room by room.
  if (sharedCore) {
    const need = [...rooms.values()].filter((r) => isRoom(r) && r.needsProgramming);
    const minAll = need.reduce((s, r) => s + (r.expected.programming?.min ?? 0), 0);
    const quotedAll = laborRows.filter((r) => r.type === 'programming').reduce((s, r) => s + r.rawHours, 0);
    if (quotedAll < minAll * (1 - cfg.roomTolerancePct / 100) - 1e-6) {
      const core = [...rooms.values()].filter((r) => r.headEnd && (r.quoted.programming ?? 0) > 0)
        .sort((a, b) => (b.quoted.programming ?? 0) - (a.quoted.programming ?? 0))[0];
      const row = target(core, 'programming')!;
      noteRow(row.siItemId, core.room, row.model, 'PROGRAMMING_RANGE',
        `Programming ${hrs(quotedAll)} across the project (shared core); the ${need.length} rooms with control or DSP add up to at least ${fmtHrs(minAll)}`);
    }
  }

  const TYPE_NAMES: Record<RoomLaborType, string> = { bench: 'Bench', cabling: 'Cabling', commissioning: 'Commissioning', programming: 'Programming' };
  for (const [type, list] of missing) {
    const projectHasType = laborRows.some((r) => r.type === type);
    if (!projectHasType && list.length >= 2) {
      const min = list.reduce((s, x) => s + x.min, 0);
      const max = list.reduce((s, x) => s + x.max, 0);
      notePage(list[0].rule, null, `No ${TYPE_NAMES[type]} rows anywhere on the project; ${list.length} rooms should have some (about ${span({ min, max })} hrs in all): ${list.map((x) => x.room).join(', ')}`);
    } else {
      for (const x of list) notePage(x.rule, x.room, x.text);
    }
  }

  // MHCC missing: one project-level bucket, or room by room.
  const roomList = [...rooms.values()].filter(isRoom);
  const needMhcc = roomList.filter((r) => r.material >= cfg.mhccMinMaterial && !r.mhccLines.length);
  const bucket = [...rooms.values()].filter((r) => PROJECT_LOCATION_RE.test(r.room) && r.mhccLines.length);
  if (needMhcc.length && bucket.length) {
    notePage('MHCC_PROJECT_BUCKET', null, `MHCC is quoted as one project-level line in ${bucket[0].room}; the guide wants it per room (${needMhcc.length} room${needMhcc.length === 1 ? '' : 's'} have none)`);
  } else {
    for (const r of needMhcc) notePage('MHCC_MISSING', r.room, `No MHCC line for ${money(r.material)} of room material; guide 2–5% per room`);
  }

  // 4. Project rows.
  const projRows = (t: ProjectLaborType) => laborRows.filter((r) => r.type === t);
  const sum = (t: ProjectLaborType) => {
    const rows = projRows(t);
    return rows.length ? rows.reduce((s, r) => s + r.rawHours, 0) : null;
  };
  const quotedProject = { engineering: sum('engineering'), mobilization: sum('mobilization'), training: sum('training'), travel: sum('travel') };

  const tierIdx = ENGINEERING_TIERS.findIndex((t) => projectValue < t.upTo);
  const eng = ENGINEERING_TIERS[tierIdx];
  const engRange = {
    min: ENGINEERING_TIERS[Math.max(0, tierIdx - 1)].hours,
    max: ENGINEERING_TIERS[Math.min(ENGINEERING_TIERS.length - 1, tierIdx + 1)].hours,
  };
  const engTol = cfg.engineeringTolerancePct / 100;
  const qe = quotedProject.engineering ?? 0;
  if (qe <= 0) {
    notePage('ENGINEERING_MISSING', null, `No engineering hours; guide ${eng.hours} for a ${money(projectValue)} project`);
  } else if (qe < engRange.min * (1 - engTol) - 1e-6 || qe > engRange.max * (1 + engTol) + 1e-6) {
    const row = projRows('engineering').sort((a, b) => b.rawHours - a.rawHours)[0];
    noteRow(row.siItemId, row.room, row.model, 'ENGINEERING_TIER', `Engineering ${hrs(qe)}; guide ${eng.hours} for a ${money(projectValue)} project (${engRange.min}–${engRange.max} accepted)`);
  }

  const installHours = items.reduce((s, it) => Number(it.TypeId) === 1 ? s + num(it.Quantity) * ((it as any).ItemLaborTypes ?? []).reduce((a: number, lt: any) => a + num(lt.Hours), 0) : s, 0);
  if (installHours > 0 && !(quotedProject.mobilization && quotedProject.mobilization > 0)) {
    notePage('MOBILIZATION_MISSING', null, `No mobilization hours on a project with ${hrs(Math.round(installHours))} of install labor`);
  }

  const roomTypes = [...new Set(roomList.filter((r) => r.userFacing).map((r) => roomTypeName(r.room)).filter(Boolean))].sort();
  const nTypes = roomTypes.length;
  const training = nTypes === 0 ? null : nTypes <= 2 ? { min: 2, max: 4 } : nTypes <= 5 ? { min: 4, max: 8 } : { min: 8, max: Infinity };
  const qt = quotedProject.training ?? 0;
  if (training) {
    if (qt <= 0) notePage('TRAINING_MISSING', null, `No training hours; ${span(training)} for ${nTypes} room type${nTypes === 1 ? '' : 's'} (check the RFP for a required figure)`);
    else if (qt < training.min - 1e-6 || qt > training.max * 1.5 + 1e-6) {
      const row = projRows('training').sort((a, b) => b.rawHours - a.rawHours)[0];
      noteRow(row.siItemId, row.room, row.model, 'TRAINING_RANGE', `Training ${hrs(qt)}; ${span(training)} for ${nTypes} room type${nTypes === 1 ? '' : 's'} (${roomTypes.join(', ')}). The RFP figure wins if there is one`);
    }
  }

  const region = (opts.businessUnit ?? '').match(/\b(SE|MA|NE|SW|NW|MW|SC|NC)\b/)?.[1] ?? null;
  const projectProgramming = roomList.reduce((s, r) => s + (r.quoted.programming ?? 0), 0) +
    laborRows.filter((r) => r.type === 'programming' && PROJECT_LOCATION_RE.test(r.room)).reduce((s, r) => s + r.rawHours, 0);
  const travelPriced = projRows('travel').some((r) => r.rawHours > 0 || (r.unitPrice > 0 && r.quantity > 0));
  if (region && region !== 'SE' && projectProgramming > 0 && !travelPriced) {
    notePage('TRAVEL_REMINDER', null, `Programming is quoted on an ${region} project with no travel lines priced; the guide sends a lead tech and programmer for final commissioning outside SE`);
  }

  return {
    rowNotes: [...rowNotes.values()],
    page,
    rooms: roomList.map(({ rows: _r, mhccLines: _m, hasCableLines: _c, dsp: _d, userFacing: _u, rackRange: _k, ...s }) => s),
    project: { value: Math.round(projectValue), region, roomTypes, quoted: quotedProject, expected: { engineering: { ...engRange, guide: eng.hours }, training } },
    laborRows: laborRows.map(({ siItemId, room, type, model, rawHours, totalHours }) => ({ siItemId, room, type, model, rawHours, totalHours })),
    counts,
  };
}
