/**
 * People sync across the job boards (Seth 2026-11-04): the pure rules, then the
 * backfill and the monday-event routing against the real migrations (each run
 * twice), real config loader and writeGate.
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTestDb, type TestDb } from './helpers/pglite.mts';
import { fakeMonday, fakeSalesforce } from './helpers/fakes.mts';
import { loadRuntimeConfig, type RuntimeConfig } from '../src/config/load.ts';
import { createWriteGate } from '../src/writeGate.ts';
import { planPeople, type PeopleItem } from '../src/people/plan.ts';
import { forgetUnassignable, runPeopleSync } from '../src/people/run.ts';
import { drainInbox, type WorkerDeps } from '../src/worker/process.ts';
import { readPeopleRefs, type PersonRef } from '../src/monday/encode.ts';

const migration = (f: string) => readFileSync(fileURLToPath(new URL(`../../supabase/migrations/${f}`, import.meta.url)), 'utf8');
const B = { presales: '3477536693', postsales: '3523133226', programming: '9358385694' };
/** Project ID, then the person columns, per board (production column ids). */
const COL = {
  presales: { pid: 'text_mm2rcnav', presales: 'person' },
  postsales: { pid: 'text_mm2rsn', postsales: 'person', programmer: 'people', presales: 'multiple_person_mm4sd38q' },
  programming: { pid: 'text_mm8c80v0', programmer: 'person', postsales: 'multiple_person_mm4s718d', presales: 'multiple_person_mm4srewb' },
};
const P = { johnny: '36489672', tim: '102812127', harold: '73915537', richard: '55555501', nik: '55555502' };
const NAME: Record<string, string> = { [P.johnny]: 'Johnny Price', [P.tim]: 'Tim Gant', [P.harold]: 'Harold Bolder', [P.richard]: 'Richard Blaylock', [P.nik]: 'Nikolas Smith' };
const AVI = '119228546';
const PID = 'INST-2026-0433';

let db: TestDb;
let cfg: RuntimeConfig;
beforeEach(async () => {
  db = await createTestDb();
  const q = migration('sync_hopes_queue.sql');
  const won = migration('sync_won_tasks.sql');
  const clean = migration('sync_cleanliness.sql');
  const people = migration('sync_people.sql');
  await db.pg.exec(`reset role; ${q} ${won} ${clean} ${people} ${q} ${won} ${clean} ${people}
    update config_settings set value = 'true'::jsonb where key = 'people_sync';
    set role sync_engine;`);
  cfg = await loadRuntimeConfig(db);
});
afterEach(async () => { await db.close(); });

const people = (...ids: string[]) => ({ refs: ids.map((id): PersonRef => ({ id, kind: 'person' })), text: ids.map((id) => NAME[id]).join(', ') });
const pItem = (boardKey: PeopleItem['boardKey'], id: string, cols: Record<string, ReturnType<typeof people>>): PeopleItem => ({ id, name: `Job ${id}`, boardKey, people: cols });

// ── Pure rules ──────────────────────────────────────────────────────────────
test('plan: each home value goes to the other boards; matching copies are left alone', () => {
  const { writes, skips } = planPeople(PID, [
    pItem('presales', '1', { 'presales.presales_engineer': people(P.johnny) }),
    pItem('postsales', '2', { 'postsales.postsales_engineer': people(P.tim, P.harold), 'postsales.programmer': people(), 'postsales.presales_engineer': people(P.johnny) }),
    pItem('programming', '3', { 'programming.programmer': people(P.richard), 'programming.postsales_engineer': people(P.harold, P.tim), 'programming.presales_engineer': people() }),
  ]);
  assert.deepEqual(skips, []);
  assert.deepEqual(writes.map((w) => [w.itemId, w.semanticKey, w.refs.map((r) => r.id), w.from, w.to]), [
    ['2', 'postsales.programmer', [P.richard], '', 'Richard Blaylock'],
    ['3', 'programming.presales_engineer', [P.johnny], '', 'Johnny Price'],
  ], 'Post-Sales Engineer matches in any order');
});

test('plan: home wins over an edit on a copy, keeps teams, and replaces a longer list', () => {
  const team: PersonRef = { id: '777', kind: 'team' };
  const { writes } = planPeople(PID, [
    pItem('postsales', '2', { 'postsales.postsales_engineer': { refs: [{ id: P.tim, kind: 'person' }, team], text: 'Tim Gant, Integrations' }, 'postsales.programmer': people(P.nik) }),
    pItem('programming', '3', { 'programming.programmer': people(P.richard), 'programming.postsales_engineer': people(P.tim) }),
  ]);
  assert.deepEqual(writes.map((w) => [w.semanticKey, w.refs]), [
    ['postsales.programmer', [{ id: P.richard, kind: 'person' }]],
    ['programming.postsales_engineer', [{ id: P.tim, kind: 'person' }, team]],
  ]);
});

test('plan: a blank home never clears a copy unless a person just cleared it', () => {
  const items = [
    pItem('postsales', '2', { 'postsales.programmer': people(P.nik) }),
    pItem('programming', '3', { 'programming.programmer': people() }),
  ];
  const kept = planPeople(PID, items);
  assert.deepEqual(kept.writes, []);
  assert.deepEqual(kept.skips.map((s) => [s.reason, s.semanticKey]), [['blank_home', 'postsales.programmer']]);
  const cleared = planPeople(PID, items, { clearedHome: ['programming.programmer'] });
  assert.deepEqual(cleared.writes.map((w) => [w.itemId, w.refs, w.from]), [['2', [], 'Nikolas Smith']]);
});

test('plan: a Project ID on two items of one board skips those columns, nothing else', () => {
  const { writes, skips } = planPeople(PID, [
    pItem('presales', '1', { 'presales.presales_engineer': people(P.johnny) }),
    pItem('postsales', '2', { 'postsales.presales_engineer': people() }),
    pItem('postsales', '4', { 'postsales.presales_engineer': people() }),
    pItem('programming', '3', { 'programming.presales_engineer': people() }),
  ]);
  assert.deepEqual(writes.map((w) => [w.itemId, w.semanticKey]), [['3', 'programming.presales_engineer']]);
  assert.ok(skips.some((s) => s.reason === 'duplicate_project_id' && s.semanticKey === 'postsales.presales_engineer'), 'the two Post-Sales copies');
  assert.ok(skips.some((s) => s.reason === 'duplicate_project_id' && s.semanticKey === 'postsales.postsales_engineer'), 'Post-Sales Engineer has two homes');
});

test('plan: people monday can\'t assign are left out; a home holding only them is treated as blank', () => {
  const gone = '60158768';
  NAME[gone] = 'Dustin Fatherley';
  const unassignable = new Set([gone]);
  const both = planPeople(PID, [
    pItem('presales', '1', { 'presales.presales_engineer': people(gone, P.johnny) }),
    pItem('postsales', '2', { 'postsales.presales_engineer': people() }),
    pItem('programming', '3', { 'programming.presales_engineer': people(P.johnny) }),
  ], { unassignable });
  assert.deepEqual(both.writes.map((w) => [w.itemId, w.refs.map((r) => r.id)]), [['2', [P.johnny]]], 'Programming already matches once Dustin is left out');

  const only = planPeople(PID, [
    pItem('presales', '1', { 'presales.presales_engineer': people(gone) }),
    pItem('postsales', '2', { 'postsales.presales_engineer': people(P.tim) }),
  ], { unassignable, clearedHome: ['presales.presales_engineer'] });
  assert.deepEqual(only.writes, [], 'never clears Tim, even on a clear');
  assert.deepEqual(only.skips.map((s) => s.reason), ['unassignable']);
});

test('migration: columns registered, people_sync starts off, a re-run keeps what someone set', async () => {
  await db.pg.exec(`reset role; delete from config_settings where key = 'people_sync'; ${migration('sync_people.sql')} set role sync_engine;`);
  assert.equal((await loadRuntimeConfig(db)).settings.people_sync, false);
  await db.pg.exec(`reset role; update config_settings set value = 'true'::jsonb where key = 'people_sync'; ${migration('sync_people.sql')} set role sync_engine;`);
  const fresh = await loadRuntimeConfig(db);
  assert.equal(fresh.settings.people_sync, true);
  assert.equal(fresh.planner.columns['postsales.postsales_engineer']?.columnId, 'person');
  assert.equal(fresh.planner.columns['programming.programmer']?.columnId, 'person');
  assert.equal(fresh.planner.columns['programming.project_id']?.columnId, 'text_mm8c80v0');
});

// ── Against monday (fake) ───────────────────────────────────────────────────
function harness() {
  const monday = fakeMonday();
  const sf = fakeSalesforce();
  const val = (...ids: string[]) => JSON.stringify({ personsAndTeams: ids.map((id) => ({ id: Number(id), kind: 'person' })) });
  function put(board: keyof typeof B, id: string, cols: Record<string, string | string[]>) {
    const column_values = Object.entries(cols).map(([c, v]) => Array.isArray(v)
      ? { id: c, value: val(...v), text: v.map((x) => NAME[x]).join(', ') }
      : { id: c, value: JSON.stringify(v), text: v });
    monday.items.set(id, { id, name: `Job ${id}`, state: 'active', group: { id: 'g' }, board: { id: B[board] }, column_values });
  }
  monday.client.pageBoardItems = async (boardId, _cols, onPage) => { await onPage([...monday.items.values()].filter((i) => i.board?.id === String(boardId))); };
  const peopleOf = (id: string, col: string) => readPeopleRefs(monday.items.get(id)!.column_values.find((c) => c.id === col)?.value).map((r) => r.id);
  const gate = createWriteGate('live', monday.client, sf.client);
  const deps: WorkerDeps = { db, gate, monday: monday.client, salesforce: sf.client, getConfig: () => loadRuntimeConfig(db), integrationUserId: AVI };
  return { monday, sf, put, peopleOf, gate, deps };
}

function job(h: ReturnType<typeof harness>) {
  h.put('presales', '1', { [COL.presales.pid]: PID, [COL.presales.presales]: [P.johnny] });
  h.put('postsales', '2', { [COL.postsales.pid]: PID, [COL.postsales.postsales]: [P.tim], [COL.postsales.programmer]: [], [COL.postsales.presales]: [] });
  h.put('programming', '3', { [COL.programming.pid]: 'inst-2026-0433', [COL.programming.programmer]: [P.richard], [COL.programming.postsales]: [], [COL.programming.presales]: [P.johnny] });
}

test('backfill: preview writes nothing; apply brings every job up to date; a second run has nothing to do', async () => {
  const h = harness();
  job(h);
  h.put('programming', '3', { [COL.programming.pid]: ' inst-2026-0433 ', [COL.programming.programmer]: [P.richard], [COL.programming.postsales]: [], [COL.programming.presales]: [P.johnny] }); // stray spaces
  h.put('postsales', '9', { [COL.postsales.pid]: 'INST-2026-0999', [COL.postsales.programmer]: [P.nik] }); // no Programming item: left alone

  const preview = await runPeopleSync({ gate: h.gate, monday: h.monday.client, cfg }, { preview: true });
  assert.equal(preview.jobs, 2);
  assert.deepEqual(preview.writes.map((w) => [w.itemId, w.semanticKey, w.to]).sort(), [
    ['2', 'postsales.presales_engineer', 'Johnny Price'],
    ['2', 'postsales.programmer', 'Richard Blaylock'],
    ['3', 'programming.postsales_engineer', 'Tim Gant'],
  ]);
  assert.equal(h.monday.writes.length, 0);

  const applied = await runPeopleSync({ gate: h.gate, monday: h.monday.client, cfg }, { preview: false });
  assert.deepEqual(applied.failed, []);
  assert.equal(h.monday.writes.length, 2, 'one mutation per item');
  assert.deepEqual(h.peopleOf('2', COL.postsales.programmer), [P.richard]);
  assert.deepEqual(h.peopleOf('2', COL.postsales.presales), [P.johnny]);
  assert.deepEqual(h.peopleOf('3', COL.programming.postsales), [P.tim]);
  assert.deepEqual(h.peopleOf('9', COL.postsales.programmer), [P.nik]);

  assert.deepEqual((await runPeopleSync({ gate: h.gate, monday: h.monday.client, cfg }, { preview: false })).writes, []);
});

test('backfill: a person monday refuses (deactivated) is left out and the rest of the item still lands', async () => {
  forgetUnassignable();
  const gone = '60158768';
  const h = harness();
  job(h);
  h.put('presales', '1', { [COL.presales.pid]: PID, [COL.presales.presales]: [gone, P.johnny] });
  h.monday.rejectPerson(gone);

  const applied = await runPeopleSync({ gate: h.gate, monday: h.monday.client, cfg }, { preview: false });
  assert.deepEqual(applied.failed, []);
  assert.deepEqual(h.peopleOf('2', COL.postsales.presales), [P.johnny]);
  assert.deepEqual(h.peopleOf('2', COL.postsales.programmer), [P.richard], 'the other column on the same item is not blocked');
  assert.deepEqual(h.peopleOf('3', COL.programming.postsales), [P.tim]);

  const again = await runPeopleSync({ gate: h.gate, monday: h.monday.client, cfg }, { preview: true });
  assert.deepEqual(again.writes, [], 'learned: no write every hour');
  forgetUnassignable();
});

async function enqueue(board: keyof typeof B, itemId: string, columnId: string | null, opts: { userId?: string; value?: unknown; agoSec?: number; type?: string } = {}) {
  const ago = opts.agoSec ?? 120;
  await db.query(
    `insert into webhook_inbox (source, payload, dedupe_hash, received_at) values ('monday', $1::jsonb, $2, now() - make_interval(secs => $3))`,
    [JSON.stringify({ event: { type: opts.type ?? 'update_column_value', boardId: Number(B[board]), pulseId: Number(itemId), columnId, userId: Number(opts.userId ?? '33940282'), value: opts.value ?? null, previousValue: null, triggerUuid: `t-${board}-${itemId}-${columnId}-${Math.random()}` } }),
     `h-${Math.random()}`, ago]);
}

test('routing: Programmer set on Programming → Post-Sales after the debounce; the engine\'s own echo is ignored', async () => {
  const h = harness();
  job(h);
  await enqueue('programming', '3', COL.programming.programmer, { agoSec: 0 });
  await drainInbox(h.deps);
  assert.equal(h.monday.writes.length, 0, 'deferred');

  await db.query(`update webhook_inbox set received_at = now() - interval '2 minutes', next_attempt_at = now()`);
  await drainInbox(h.deps);
  assert.deepEqual(h.peopleOf('2', COL.postsales.programmer), [P.richard]);
  assert.deepEqual(h.peopleOf('3', COL.programming.postsales), [P.tim], 'the whole job is brought up to date');

  const before = h.monday.writes.length;
  await enqueue('postsales', '2', COL.postsales.programmer, { userId: AVI });
  await drainInbox(h.deps);
  assert.equal(h.monday.writes.length, before);
  const notes = (await db.query<any>(`select status from webhook_inbox`)).rows;
  assert.ok(notes.every((r) => r.status === 'done'));
});

test('routing: an edit on a copy is put back from the home board', async () => {
  const h = harness();
  job(h);
  h.put('postsales', '2', { [COL.postsales.pid]: PID, [COL.postsales.postsales]: [P.tim], [COL.postsales.programmer]: [P.nik], [COL.postsales.presales]: [P.johnny] });
  h.put('programming', '3', { [COL.programming.pid]: PID, [COL.programming.programmer]: [P.richard], [COL.programming.postsales]: [P.tim], [COL.programming.presales]: [P.johnny] });
  await enqueue('postsales', '2', COL.postsales.programmer);
  await drainInbox(h.deps);
  assert.deepEqual(h.peopleOf('2', COL.postsales.programmer), [P.richard]);
});

test('routing: clearing the home column clears the copy; a new item gets the Pre-Sales Engineer', async () => {
  const h = harness();
  job(h);
  h.put('postsales', '2', { [COL.postsales.pid]: PID, [COL.postsales.postsales]: [], [COL.postsales.programmer]: [P.richard], [COL.postsales.presales]: [] });
  h.put('programming', '3', { [COL.programming.pid]: PID, [COL.programming.programmer]: [], [COL.programming.postsales]: [], [COL.programming.presales]: [P.johnny] });
  await enqueue('programming', '3', COL.programming.programmer, { value: { personsAndTeams: [] } });
  await enqueue('postsales', '2', null, { type: 'create_pulse' });
  await drainInbox(h.deps);
  assert.deepEqual(h.peopleOf('2', COL.postsales.programmer), []);
  assert.deepEqual(h.peopleOf('2', COL.postsales.presales), [P.johnny]);
});

test('routing: Pre-Sales Engineer changed on Pre-Sales → both job boards', async () => {
  const h = harness();
  job(h);
  h.put('presales', '1', { [COL.presales.pid]: PID, [COL.presales.presales]: [P.harold] });
  await enqueue('presales', '1', COL.presales.presales, { value: { personsAndTeams: [{ id: Number(P.harold), kind: 'person' }] } });
  await drainInbox(h.deps);
  assert.deepEqual(h.peopleOf('2', COL.postsales.presales), [P.harold]);
  assert.deepEqual(h.peopleOf('3', COL.programming.presales), [P.harold]);
});

test('routing: with people_sync off nothing is written and nothing fails', async () => {
  const h = harness();
  job(h);
  await db.pg.exec(`reset role; update config_settings set value = 'false'::jsonb where key = 'people_sync'; set role sync_engine;`);
  await enqueue('programming', '3', COL.programming.programmer);
  await enqueue('presales', '1', COL.presales.presales);
  await drainInbox(h.deps);
  assert.equal(h.monday.writes.length, 0);
  assert.ok((await db.query<any>(`select status from webhook_inbox`)).rows.every((r) => r.status === 'done'));
});

