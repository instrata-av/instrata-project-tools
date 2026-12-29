// Offline verification of the Auto-Review labor check (install hours + NPL).
// Runs the exact module the dtools-review-notes edge function uses.
//
//   node scripts/verify-labor-check.mts                                   # assertions only
//   node scripts/verify-labor-check.mts --classes <classes.csv> <payload.json> [more.json…] [--notes]
//
// classes.csv is the --out file of scripts/try-classify-devices.mts (a saved
// classifier run), so real payloads can be checked without the database.

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { runLaborCheck, deriveNpl, mergeLineNote, DEFAULT_LABOR_CONFIG } from '../supabase/functions/dtools-review-notes/laborCheck.ts';
import { runRoomLaborCheck, roomTypeName } from '../supabase/functions/dtools-review-notes/roomLaborCheck.ts';
import { deviceKey, type DeviceClassRow } from '../supabase/functions/dtools-review-notes/classifyDevices.ts';
import type { LaborClass, RoomSignal } from '../supabase/functions/dtools-review-notes/laborRules.ts';
import type { DtoolsItem } from '../supabase/functions/dtools-review-notes/catalogCheck.ts';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) console.log(`  ✓ ${name}`);
  else { failures++; console.log(`  ✖ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

// ── Fixtures ────────────────────────────────────────────────────────────────
const cls = (manufacturer: string, model: string, labor_class: LaborClass, extra: Partial<DeviceClassRow> = {}): DeviceClassRow => {
  const k = deviceKey(manufacturer, model);
  return {
    manufacturer_key: k.manufacturer_key, model_key: k.model_key, manufacturer, model, description: null,
    labor_class, display_size_in: null, rack_ru: null, units_per_item: 1, smart: false, signals: [] as RoomSignal[],
    source: 'ai', reason: null, ...extra,
  };
};
let n = 0;
const line = (manufacturer: string, model: string, qty: number, hours: number, room = 'R1', npl = 1.03, extra: Record<string, unknown> = {}): DtoolsItem => ({
  SIItemId: `si-${++n}`, TypeId: 1, Manufacturer: manufacturer, Model: model, Quantity: qty, LocationId: room,
  ItemLaborTypes: [{ Name: 'Install', Hours: hours, TotalHours: qty * hours * npl }], ...extra,
} as DtoolsItem);
const classMap = (...rows: DeviceClassRow[]) => new Map(rows.map((r) => [`${r.manufacturer_key}|${r.model_key}`, r]));
const rooms = new Map([['R1', 'Room 1'], ['R2', 'Room 2'], ['R3', 'Room 3']]);
const run = (items: DtoolsItem[], classes: Map<string, DeviceClassRow>) => runLaborCheck(items, rooms, classes);
const ruleOf = (res: ReturnType<typeof run>, model: string) => res.lines.filter((l) => l.model === model).flatMap((l) => l.rules);

// ── 1. Install rates ────────────────────────────────────────────────────────
console.log('\nInstall rates');
{
  const classes = classMap(
    cls('Samsung', 'QM55C', 'display', { display_size_in: 55 }),
    cls('Samsung', 'QB43C', 'display', { display_size_in: 43 }),
    cls('Samsung', 'QM98C', 'display', { display_size_in: 98 }),
    cls('Samsung', 'NOSIZE', 'display'),
    cls('Chief', 'LTM1U', 'display_mount'),
    cls('JBL', 'CONTROL 26CT', 'speaker_ceiling', { units_per_item: 2 }),
    cls('QSC', 'AD-C6T', 'speaker_ceiling'),
    cls('Vaddio', 'ROBOSHOT', 'ptz_camera'),
    cls('Middle Atlantic', 'UMS1', 'accessory'),
    cls('Apple', 'iPad', 'tablet_control'),
    cls('Mystery', 'X1', 'unknown'),
  );
  const res = run([
    line('Samsung', 'QM55C', 1, 6), line('Chief', 'LTM1U', 1, 2),                 // ok
    line('Samsung', 'QB43C', 1, 6, 'R2'), line('Chief', 'LTM1U', 1, 2, 'R2'),    // 43" at 6 → high
    line('Samsung', 'QM98C', 1, 6, 'R3'), line('Chief', 'LTM1U', 1, 2, 'R3'),    // 98" at 6 → low
    line('Samsung', 'NOSIZE', 1, 6, 'R3'),
    line('JBL', 'CONTROL 26CT', 4, 1), line('QSC', 'AD-C6T', 6, 0),
    line('Vaddio', 'ROBOSHOT', 1, 2), line('Middle Atlantic', 'UMS1', 2, 0.5),
    line('Apple', 'iPad', 2, 1), line('Mystery', 'X1', 1, 3), line('Nobody', 'Unclassified', 1, 1),
  ], classes);
  check('55" display at 6 hrs passes', ruleOf(res, 'QM55C').length === 0, JSON.stringify(ruleOf(res, 'QM55C')));
  check('43" display at 6 hrs → INSTALL_HIGH', ruleOf(res, 'QB43C').includes('INSTALL_HIGH'));
  check('98" display at 6 hrs → INSTALL_LOW', ruleOf(res, 'QM98C').includes('INSTALL_LOW'));
  check('display with no size is not checked', res.notChecked.some((x) => x.model === 'NOSIZE' && x.reason === 'display size unknown'));
  check('pair at 1 hr per part → PAIR_CHECK', ruleOf(res, 'CONTROL 26CT').includes('PAIR_CHECK'));
  check('ceiling speaker at 0 hrs → INSTALL_MISSING', ruleOf(res, 'AD-C6T').includes('INSTALL_MISSING'));
  check('PTZ at 2 hrs inside the 1–2.5 range passes', ruleOf(res, 'ROBOSHOT').length === 0);
  check('accessory with hours is left alone by default', ruleOf(res, 'UMS1').length === 0);
  check('iPad at 1 hr passes (tablet class)', ruleOf(res, 'iPad').length === 0);
  check('unknown + unclassified are listed, not noted', res.notChecked.length === 3 && !res.lines.some((l) => (l.model === 'X1' || l.model === 'Unclassified') && l.note));
  const low = res.lines.find((l) => l.model === 'QM98C')!;
  check('note shows hours, guide and class', low.note === 'Labor: Install 6 hrs/ea, guide 8 (Display 98")', String(low.note));
  const pair = res.lines.find((l) => l.model === 'CONTROL 26CT')!;
  check('pair note explains the math', /1 hr per pair.*guide 1 each × 2 = 2 \(Ceiling speaker, sold in pairs\)/.test(String(pair.note)), String(pair.note));
}

// ── 2. Tolerance ────────────────────────────────────────────────────────────
console.log('\nTolerance (15%)');
{
  const classes = classMap(cls('Samsung', 'QM55C', 'display', { display_size_in: 55 }), cls('Chief', 'LTM1U', 'display_mount'));
  const at = (h: number) => ruleOf(run([line('Samsung', 'QM55C', 1, h), line('Chief', 'LTM1U', 1, 2)], classes), 'QM55C');
  check('5.5 hrs on a 6-hr display passes', at(5.5).length === 0);
  check('6.9 hrs on a 6-hr display passes', at(6.9).length === 0);
  check('5 hrs on a 6-hr display is low', at(5).includes('INSTALL_LOW'));
  check('7 hrs on a 6-hr display is high', at(7).includes('INSTALL_HIGH'));
}

// ── 3. Projector + mount, displays vs. mounts ──────────────────────────────
console.log('\nRoom pairings');
{
  const classes = classMap(
    cls('Epson', 'L630U', 'projector'), cls('Chief', 'RPA', 'projector_mount'),
    cls('Samsung', 'QM65C', 'display', { display_size_in: 65 }), cls('Chief', 'LTM1U', 'display_mount'),
    cls('SMART', 'SP624', 'display', { display_size_in: 24 }),
  );
  check('projector 6 + mount 2 passes', ruleOf(run([line('Epson', 'L630U', 1, 6), line('Chief', 'RPA', 1, 2)], classes), 'L630U').length === 0);
  check('projector 8 + mount 0 passes', ruleOf(run([line('Epson', 'L630U', 1, 8), line('Chief', 'RPA', 1, 0)], classes), 'L630U').length === 0);
  check('projector 8, no mount line passes', ruleOf(run([line('Epson', 'L630U', 1, 8)], classes), 'L630U').length === 0);
  const r = run([line('Epson', 'L630U', 2, 6)], classes);
  check('2 projectors at 6, no mount → PROJECTOR_COMBINED', ruleOf(r, 'L630U').includes('PROJECTOR_COMBINED'), JSON.stringify(r.lines.map((l) => l.note)));
  check('mount alone at 2 passes', ruleOf(run([line('Chief', 'RPA', 1, 2, 'R2')], classes), 'RPA').length === 0);
  const d = run([line('Samsung', 'QM65C', 3, 6), line('Chief', 'LTM1U', 2, 2), line('SMART', 'SP624', 2, 4)], classes);
  check('3 big displays, 2 mounts → DISPLAY_NO_MOUNT on the display', ruleOf(d, 'QM65C').includes('DISPLAY_NO_MOUNT'));
  check('24" pen display needs no mount', !ruleOf(d, 'SP624').includes('DISPLAY_NO_MOUNT'));
  check('mounts covering displays → no note', !ruleOf(run([line('Samsung', 'QM65C', 2, 6), line('Chief', 'LTM1U', 2, 2)], classes), 'QM65C').length);
}

// ── 4. NPL ──────────────────────────────────────────────────────────────────
console.log('\nNPL');
{
  const classes = classMap(cls('Samsung', 'QM55C', 'display', { display_size_in: 55 }), cls('Chief', 'LTM1U', 'display_mount'));
  const items = [line('Samsung', 'QM55C', 2, 6, 'R1', 1.25), line('Chief', 'LTM1U', 2, 2, 'R1', 1.25)];
  const res = run(items, classes);
  check('raised NPL (1.25) never flags lines graded on raw hours', res.lines.every((l) => !l.rules.length));
  check('raised NPL is reported', res.npl[0]?.laborType === 'Install' && res.npl[0].factor === 1.25 && res.npl[0].raised);
  const mixed = deriveNpl([line('A', 'a', 1, 1), line('A', 'b', 2, 1), line('A', 'c', 1, 1, 'R1', 1.2)]);
  check('standard 1.03 is not raised; an odd line is listed', mixed[0].factor === 1.03 && !mixed[0].raised && mixed[0].inconsistent.length === 1 && mixed[0].inconsistent[0].model === 'c');
  check('bulk wire is left out of NPL', deriveNpl([line('W', 'w', 500, 0.01, 'R1', 3, { BulkWire: true })]).length === 0);
}

// ── 5. Merged notes ─────────────────────────────────────────────────────────
console.log('\nMerged notes');
check('price + labor', mergeLineNote('[AR] Cost $10 vs catalog $9', 'Labor: Install 4 hrs/ea, guide 6', '[AR]') === '[AR] Cost $10 vs catalog $9 | Labor: Install 4 hrs/ea, guide 6');
check('labor only gets the prefix', mergeLineNote(null, 'Labor: x', '[AR]') === '[AR] Labor: x');
check('neither → null', mergeLineNote(null, null, '[AR]') === null);

// ── 6. Room and project labor ───────────────────────────────────────────────
console.log('\nRoom and project labor');
{
  let m = 0;
  const lrow = (model: string, name: string, hours: number, total: number, room = 'R1', extra: Record<string, unknown> = {}): DtoolsItem => ({
    SIItemId: `lr-${++m}`, TypeId: 2, LaborType: 'Item', Model: model, Quantity: total, LocationId: room,
    ItemLaborTypes: [{ Name: name, Hours: hours, TotalHours: total }], ...extra,
  } as DtoolsItem);
  const prod = (manufacturer: string, model: string, qty: number, room = 'R1', cost = 100, installPrice = 0) =>
    line(manufacturer, model, qty, 1, room, 1.03, { UnitCost: cost, InstallPrice: installPrice });
  const classes = classMap(
    cls('Samsung', 'QM65C', 'display', { display_size_in: 65, signals: ['display'] }),
    cls('Crestron', 'TS-770', 'touch_panel', { smart: true, signals: ['control'] }),
    cls('Biamp', 'TesiraFORTE', 'small_box', { smart: true, signals: ['dsp', 'conferencing'] }),
    cls('QSC', 'AD-C6T', 'speaker_ceiling', { signals: ['speaker'] }),
    cls('Shure', 'MXA920', 'microphone', { smart: true, signals: ['mic'] }),
    cls('Middle Atlantic', 'CFR-16', 'rack', { rack_ru: 16, signals: ['rack'] }),
    cls('Extron', 'DA2', 'small_box'),
  );
  const roomProducts = (room = 'R1') => [
    prod('Samsung', 'QM65C', 2, room, 1000), prod('Crestron', 'TS-770', 1, room, 1000), prod('Biamp', 'TesiraFORTE', 1, room, 3000),
    prod('QSC', 'AD-C6T', 6, room, 200), prod('Shure', 'MXA920', 2, room, 2000), prod('Middle Atlantic', 'CFR-16', 1, room, 800),
  ];
  // smart: TS-770 1 + Tesira 1 + MXA920 2 = 4 → 2; rack 16RU → 4; 2 displays → 0.5  ⇒ bench 6.5
  // cabling floor: 2 displays + 6 speakers + 2 mics + rack 2 = 12; commissioning (conf) 2–8; programming control+DSP 12–32
  const good = [
    ...roomProducts(),
    lrow('Bench Testing/Configuration', 'Bench', 6, 6), lrow('Cabling', 'Cabling', 12, 12.36),
    lrow('Commissioning', 'Commissioning', 4, 4), lrow('Programming', 'Programming', 16, 16),
  ];
  const rooms3 = new Map([['R1', 'Floor 1\\Conference Room 101'], ['R2', 'Floor 1\\Conference Room 102 (Typical of 3)'], ['R3', 'Floor 1\\Huddle 103'], ['TS', 'Technical Services']]);
  const run3 = (items: DtoolsItem[], bu: string | null = null) => runRoomLaborCheck(items, rooms3, classes, { businessUnit: bu });
  const g = run3(good);
  const ruleList = (res: ReturnType<typeof run3>) => [...res.rowNotes.flatMap((n) => n.rules), ...res.page.map((p) => p.rule)];
  check('a well-quoted room gets no labor-row notes', !g.rowNotes.length && !g.page.some((p) => p.room && !p.rule.startsWith('MHCC')), JSON.stringify([...g.rowNotes, ...g.page.filter((p) => p.room)]));
  check('cabling raw hours drop the 1.03 NPL', g.laborRows.find((r) => r.type === 'cabling')?.rawHours === 12);
  check('bench expected recount', JSON.stringify(g.rooms[0].expected.bench) === JSON.stringify({ min: 6.5, max: 6.5 }), JSON.stringify(g.rooms[0].expected.bench));

  const bad = run3([
    ...roomProducts(),
    lrow('Bench Testing/Configuration', 'Bench', 2, 2), lrow('Cabling', 'Cabling', 6, 6.18), lrow('Commissioning', 'Commissioning', 0.5, 0.5),
  ]);
  const badRules = ruleList(bad);
  check('bench 2 vs recount 6.5 → BENCH_OFF', badRules.includes('BENCH_OFF'));
  check('cabling 6 vs floor 12 → CABLING_LOW', badRules.includes('CABLING_LOW'));
  check('commissioning 0.5 in a conferencing room → COMMISSIONING_RANGE', badRules.includes('COMMISSIONING_RANGE'));
  check('no programming row with control + DSP → PROGRAMMING_MISSING (page, room named)', bad.page.some((p) => p.rule === 'PROGRAMMING_MISSING' && p.room?.includes('101')));
  const bench = bad.rowNotes.find((n) => n.rules.includes('BENCH_OFF'));
  check('bench note shows the recount', /Bench 2 hrs; recount 6\.5 \(4 smart devices = 2, rack = 4, 2 displays = 0\.5\)/.test(String(bench?.note)), String(bench?.note));

  const counts = run3([lrow('Bench Testing/Configuration', 'Bench', 6, 18), lrow('Cabling', 'Cabling', 6, 6.18), lrow('Cabling', 'Cabling', 2, 4.12)]);
  check('labor row count recovered (6 × 3 rooms = 18, NPL 1.0)', counts.laborRows[0].rawHours === 18);
  check('labor row with count 2 and NPL 1.03 → 4 raw', counts.laborRows[2].rawHours === 4, String(counts.laborRows[2].rawHours));

  const twoRooms = run3([...roomProducts('R1'), ...roomProducts('R2'), lrow('Cabling', 'Cabling', 12, 12.36, 'R1'), lrow('Cabling', 'Cabling', 12, 12.36, 'R2')]);
  const benchPage = twoRooms.page.filter((p) => p.rule === 'BENCH_OFF');
  check('no Bench rows anywhere → one project finding', benchPage.length === 1 && benchPage[0].room === null && /2 rooms/.test(benchPage[0].text), JSON.stringify(benchPage));

  const mhcc = (cost: number, hours: number) => run3([
    ...roomProducts(), ...good.slice(6),
    line('Instrata', 'Miscellaneous hardware. cables, connectors', 1, hours, 'R1', 1.03, { UnitCost: cost }),
  ]);
  // room material = 2×1000 + 1000 + 3000 + 6×200 + 2×2000 + 800 = 12,000
  check('MHCC 4% of material passes', !ruleList(mhcc(480, 1)).some((r) => r.startsWith('MHCC')), JSON.stringify(ruleList(mhcc(480, 1))));
  check('MHCC 7.5% → MHCC_RANGE', ruleList(mhcc(900, 2)).includes('MHCC_RANGE'));
  check('MHCC 5.5% (rounded up) passes; flagged only above 6%', !ruleList(mhcc(660, 2)).includes('MHCC_RANGE') && ruleList(mhcc(744, 2)).includes('MHCC_RANGE'));
  check('MHCC note still quotes the guide 2–5%', /guide 2–5%/.test(String(mhcc(900, 2).rowNotes.find((n) => n.rules.includes('MHCC_RANGE'))?.note)));
  check('MHCC $480 with 6 hrs → MHCC_LABOR', ruleList(mhcc(480, 6)).includes('MHCC_LABOR'));
  check('room with no MHCC line → MHCC_MISSING', ruleList(g).includes('MHCC_MISSING'));

  const proj = (eng: number, extra: DtoolsItem[] = []) => run3([
    ...good, prod('Extron', 'DA2', 1, 'R1', 100, 250_000),
    lrow('Engineering', 'Engineering', eng, eng, 'TS'), lrow('Training', 'Training', 4, 4, 'TS'), ...extra,
  ], 'Instrata SW');
  const p20 = proj(20);
  check('engineering 20 on a $250k project passes', !ruleList(p20).includes('ENGINEERING_TIER'));
  check('engineering 60 on a $250k project → ENGINEERING_TIER', ruleList(proj(60)).includes('ENGINEERING_TIER'));
  check('install labor but no mobilization → MOBILIZATION_MISSING', ruleList(p20).includes('MOBILIZATION_MISSING'));
  check('SW project with programming and no travel → TRAVEL_REMINDER', ruleList(p20).includes('TRAVEL_REMINDER'));
  check('priced travel line clears the reminder', !ruleList(proj(20, [lrow('Travel Hours', 'Travel', 16, 16, 'TS')])).includes('TRAVEL_REMINDER'));
  check('SE project gets no travel reminder', !ruleList(run3([...good, lrow('Engineering', 'Engineering', 8, 8, 'TS')], 'Instrata SE')).includes('TRAVEL_REMINDER'));
  check('training 4 hrs for 1 room type passes', !ruleList(p20).some((r) => r.startsWith('TRAINING')));

  const noProg = runRoomLaborCheck([prod('Extron', 'DA2', 2), prod('Samsung', 'QM65C', 1), lrow('Programming', 'Programming', 4, 4)], rooms3, classes);
  check('programming with nothing programmable on the project → PROGRAMMING_UNEXPECTED', noProg.rowNotes.some((n) => n.rules.includes('PROGRAMMING_UNEXPECTED')));

  // Typical of N: N copies of a 4-hr commissioning row, or one 4-hr row × 3.
  const noRack = () => roomProducts('R2').filter((it) => it.Model !== 'CFR-16');   // not a head-end
  const typ = (rows: DtoolsItem[]) => ruleList(run3([...noRack(), ...rows.map((r) => ({ ...r, LocationId: 'R2' }))]));
  check('5 copies of a 4-hr commissioning row pass (Typical of 5)', !typ(Array.from({ length: 5 }, () => lrow('Commissioning', 'Commissioning', 4, 4))).includes('COMMISSIONING_RANGE'));
  check('one row of 4 hrs × 3 rooms passes', !typ([lrow('Commissioning', 'Commissioning', 4, 12)]).includes('COMMISSIONING_RANGE'));
  check('one row of 20 hrs for 1 room is still high', typ([lrow('Commissioning', 'Commissioning', 20, 20)]).includes('COMMISSIONING_RANGE'));

  // Shared core: rack + DSP room carries the programming; rooms with only a touch panel don't get flagged.
  const core = run3([
    ...roomProducts('R1'), lrow('Programming', 'Programming', 40, 40, 'R1'),
    prod('Crestron', 'TS-770', 1, 'R3'), prod('Samsung', 'QM65C', 1, 'R3'),
  ]);
  check('shared core: a touch-panel room with no programming row is not flagged', !core.page.some((p) => p.rule === 'PROGRAMMING_MISSING'), JSON.stringify(core.page));
  const thin = run3([...roomProducts('R1'), lrow('Programming', 'Programming', 6, 6, 'R1'), prod('Crestron', 'TS-770', 1, 'R3')]);
  check('shared core with too few hours overall → one project-wide note', thin.rowNotes.some((n) => n.rules.includes('PROGRAMMING_RANGE') && /across the project/.test(n.note)), JSON.stringify(thin.rowNotes));

  check('room type names', roomTypeName('Floor 1\\Conference Room 102 (Typical of 3)') === 'conference room' && roomTypeName('AV Connected Offices\\911 Offices (Typical of 18)') === 'offices', `${roomTypeName('Floor 1\\Conference Room 102 (Typical of 3)')} | ${roomTypeName('AV Connected Offices\\911 Offices (Typical of 18)')}`);
}

// ── 7. The app's class list matches the function's ─────────────────────────
console.log('\nApp class list');
{
  const { LABOR_CLASSES } = await import('../supabase/functions/dtools-review-notes/laborRules.ts');
  const src = readFileSync(new URL('../app/src/lib/dtools/laborClasses.ts', import.meta.url), 'utf8');
  const block = src.match(/export const LABOR_CLASSES = \[([\s\S]*?)\] as const/)?.[1] ?? '';
  const app = [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  check('app/src/lib/dtools/laborClasses.ts lists the same classes in the same order', JSON.stringify(app) === JSON.stringify([...LABOR_CLASSES]), `app: ${app.join(',')}`);
}

// ── 8. Real payloads with a saved classifier run ────────────────────────────
const args = process.argv.slice(2);
const ci = args.indexOf('--classes');
const files = args.filter((a, i) => !a.startsWith('--') && i !== ci + 1 && args[i - 1] !== '--bu');
if (ci >= 0 && files.length) {
  const csv = parseCsv(readFileSync(args[ci + 1], 'utf8'));
  const classes = new Map<string, DeviceClassRow>();
  for (const r of csv) {
    if (!r.class || r.class === 'unclassified') continue;
    const k = deviceKey(r.manufacturer, r.model);
    classes.set(k.key, {
      manufacturer_key: k.manufacturer_key, model_key: k.model_key, manufacturer: r.manufacturer, model: r.model,
      description: r.description || null, labor_class: r.class as LaborClass,
      display_size_in: r.size_in ? Number(r.size_in) : null, rack_ru: r.rack_ru ? Number(r.rack_ru) : null,
      units_per_item: Number(r.units || 1), smart: r.smart === 'true', signals: (r.signals ? r.signals.split(' ') : []) as RoomSignal[],
      source: (r.source || 'ai') as DeviceClassRow['source'], reason: r.reason || null,
    });
  }
  for (const file of files) {
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const project = raw?.Project ?? raw;
    const items: DtoolsItem[] = project?.Items ?? [];
    const locs = new Map<string, string>();
    for (const l of project?.Locations ?? []) locs.set(l.Id, l.FullName || l.Name);
    const res = runLaborCheck(items, locs, classes, DEFAULT_LABOR_CONFIG);
    const noted = res.lines.filter((l) => l.note);
    console.log(`\n${basename(file)}: ${res.lines.length} product lines · checked ${res.counts.checked} · ok ${res.counts.ok} · noted ${noted.length} · not checked ${res.counts.notChecked}`);
    console.log(`  rules: ${Object.entries(res.counts).filter(([k, v]) => /^[A-Z]/.test(k) && v).map(([k, v]) => `${k} ${v}`).join(' · ') || 'none'}`);
    console.log(`  NPL: ${res.npl.map((x) => `${x.laborType} ${x.factor}${x.raised ? ` (raised; standard ${DEFAULT_LABOR_CONFIG.nplStandard})` : ''} on ${x.lines} lines${x.inconsistent.length ? `, ${x.inconsistent.length} differ` : ''}`).join(' · ')}`);
    if (res.notChecked.length) console.log(`  not checked: ${res.notChecked.map((x) => `${x.manufacturer} ${x.model} (${x.reason})`).join('; ')}`);
    if (args.includes('--notes')) {
      for (const l of noted.sort((a, b) => a.room.localeCompare(b.room))) {
        console.log(`  · [${l.room}] ${l.manufacturer} ${l.model} ×${l.quantity}: ${l.note}`);
      }
    }
    const bi = args.indexOf('--bu');
    const room = runRoomLaborCheck(items, locs, classes, { businessUnit: bi >= 0 ? args[bi + 1] : null });
    console.log(`  rooms: ${room.rooms.length} · labor rows ${room.laborRows.length} · row notes ${room.rowNotes.length} · page findings ${room.page.length}`);
    console.log(`  room rules: ${Object.entries(room.counts).map(([k, v]) => `${k} ${v}`).join(' · ') || 'none'}`);
    console.log(`  project: value $${room.project.value.toLocaleString()} · room types ${room.project.roomTypes.length} · quoted ${JSON.stringify(room.project.quoted)}`);
    if (args.includes('--notes')) {
      for (const n of room.rowNotes) console.log(`  » [${n.room}] ${n.model}: ${n.note}`);
      for (const p of room.page) console.log(`  ¶ [${p.room ?? 'project'}] ${p.rule}: ${p.text}`);
    }
  }
}

console.log(failures ? `\n${failures} failure(s)` : '\nAll checks passed.');
process.exit(failures ? 1 : 0);

function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.replace(/^\uFEFF/, ''), r[i] ?? ''])));
}
