/**
 * Runs the people sync (plan.ts) against monday: one job when a person column,
 * Project ID or new item changes (event-driven), or every job on the Post-Sales
 * and Programming boards (the backfill, and the hourly safety pass).
 *
 * Off unless config_settings.people_sync is true. The sandbox engine reads the
 * production Post-Sales / Programming boards, so it must never turn this on.
 */
import type { RuntimeConfig } from '../config/load.ts';
import type { MondayClient, MondayItemRaw } from '../monday/client.ts';
import { encodePeopleRefs, readPeopleRefs, readText } from '../monday/encode.ts';
import type { WriteGate } from '../writeGate.ts';
import { errMessage, log } from '../log.ts';
import { PEOPLE_BOARDS, peopleKeysOn, planPeople, type PeopleBoardKey, type PeopleItem, type PeopleSkip, type PeopleWrite } from './plan.ts';

export interface PeopleDeps {
  gate: WriteGate;
  monday: MondayClient;
  cfg: RuntimeConfig;
}

export interface PeopleReport {
  preview: boolean;
  jobs: number;
  writes: PeopleWrite[];
  skips: PeopleSkip[];
  failed: { itemId: string; error: string }[];
}

export const peopleSyncOn = (cfg: RuntimeConfig): boolean => cfg.settings.people_sync === true;

const PROJECT_ID: Record<PeopleBoardKey, string> = {
  presales: 'presales.project_id', postsales: 'postsales.project_id', programming: 'programming.project_id',
};

/** Project IDs are matched ignoring case and spaces at the ends (monday's own filter ignores case). */
const normPid = (raw: string | null | undefined): string | null => readText(raw)?.trim().toUpperCase() || null;

function boardColumns(cfg: RuntimeConfig, board: PeopleBoardKey): { boardId: string; pid: string; people: [string, string][] } | null {
  const boardId = cfg.boards[board];
  const pid = cfg.planner.columns[PROJECT_ID[board]]?.columnId;
  if (!boardId || !pid) return null;
  const people = peopleKeysOn(board).map((k): [string, string | null | undefined] => [k, cfg.planner.columns[k]?.columnId]);
  const missing = people.filter(([, id]) => !id).map(([k]) => k);
  if (missing.length > 0) throw new Error(`people sync: no monday column configured for ${missing.join(', ')}`);
  return { boardId: String(boardId), pid, people: people as [string, string][] };
}

/**
 * Column values a person column change event carries are a people value or null;
 * "cleared" = it now holds nobody.
 */
export function peopleValueEmpty(value: unknown): boolean {
  const list = (value as { personsAndTeams?: unknown[] } | null)?.personsAndTeams;
  return !Array.isArray(list) || list.length === 0;
}

function toItem(raw: MondayItemRaw, board: PeopleBoardKey, cols: { pid: string; people: [string, string][] }): { pid: string | null; item: PeopleItem } {
  const val = (id: string) => raw.column_values.find((c) => c.id === id);
  const people: PeopleItem['people'] = {};
  for (const [key, colId] of cols.people) {
    const c = val(colId);
    people[key] = { refs: readPeopleRefs(c?.value), text: c?.text ?? '' };
  }
  return { pid: normPid(val(cols.pid)?.value), item: { id: raw.id, name: raw.name, boardKey: board, people } };
}

/** Active items on the three boards for these Project IDs, grouped by Project ID. */
async function readJobs(deps: PeopleDeps, pids: string[], known: Map<string, PeopleItem[]> = new Map(), skipBoards: PeopleBoardKey[] = []): Promise<Map<string, PeopleItem[]>> {
  const want = new Set(pids);
  const jobs = new Map<string, PeopleItem[]>([...want].map((p) => [p, [...(known.get(p) ?? [])]]));
  for (const board of PEOPLE_BOARDS) {
    if (skipBoards.includes(board)) continue;
    const cols = boardColumns(deps.cfg, board);
    if (!cols || want.size === 0) continue;
    const raws = await deps.monday.findItemsByColumnValues(cols.boardId, cols.pid, [...want], [cols.pid, ...cols.people.map(([, id]) => id)]);
    for (const raw of raws) {
      if (raw.state !== 'active') continue;
      const { pid, item } = toItem(raw, board, cols);
      const list = pid ? jobs.get(pid) : undefined;
      if (list && !list.some((i) => i.id === item.id)) list.push(item);
    }
  }
  return jobs;
}

/**
 * Person ids monday refused to assign (deactivated accounts), learned from its
 * "unable to assign person with id: N" error. Kept for the life of the process;
 * after a restart the first write that hits one learns it again.
 */
const unassignable = new Set<string>();
const UNASSIGNABLE_RE = /unable to assign person with id:\s*(\d+)/i;

/** Tests only. */
export function forgetUnassignable(): void {
  unassignable.clear();
}

async function apply(deps: PeopleDeps, writes: PeopleWrite[]): Promise<PeopleReport['failed']> {
  const gate = deps.gate.fork();
  const byItem = new Map<string, PeopleWrite[]>();
  for (const w of writes) byItem.set(w.itemId, [...(byItem.get(w.itemId) ?? []), w]);
  const failed: PeopleReport['failed'] = [];
  for (const [itemId, ws] of byItem) {
    // Each refusal names one person; leave them out and try again.
    for (let attempt = 0; ; attempt++) {
      const values: Record<string, unknown> = {};
      for (const w of ws) {
        const refs = w.refs.filter((r) => r.kind !== 'person' || !unassignable.has(r.id));
        if (refs.length === 0 && w.refs.length > 0) continue; // only unassignable people: leave the copy alone
        values[deps.cfg.planner.columns[w.semanticKey]!.columnId!] = encodePeopleRefs(refs);
      }
      if (Object.keys(values).length === 0) break;
      try {
        await gate.monday.changeColumnValues(String(deps.cfg.boards[ws[0].boardKey]), itemId, values);
        break;
      } catch (e) {
        const bad = UNASSIGNABLE_RE.exec(errMessage(e))?.[1];
        if (bad && !unassignable.has(bad) && attempt < 5) {
          unassignable.add(bad);
          log.warn('people sync: monday cannot assign this person; leaving them out', { personId: bad, itemId });
          continue;
        }
        failed.push({ itemId, error: errMessage(e) });
        break;
      }
    }
  }
  return failed;
}

function plan(jobs: Map<string, PeopleItem[]>, clearedHome?: string[]): { writes: PeopleWrite[]; skips: PeopleSkip[] } {
  const writes: PeopleWrite[] = [];
  const skips: PeopleSkip[] = [];
  for (const [pid, items] of jobs) {
    const p = planPeople(pid, items, { clearedHome, unassignable });
    writes.push(...p.writes);
    skips.push(...p.skips);
  }
  return { writes, skips };
}

/** One job: the item that changed, and everything sharing its Project ID. */
export async function syncPeopleForItem(
  deps: PeopleDeps,
  board: PeopleBoardKey,
  itemId: string,
  opts: { clearedHome?: string[] } = {},
): Promise<PeopleReport & { note: string }> {
  const empty = { preview: false, jobs: 0, writes: [], skips: [], failed: [] };
  const cols = boardColumns(deps.cfg, board);
  if (!cols) return { ...empty, note: `${board} board or Project ID not configured` };
  const [raw] = await deps.monday.getItems([itemId], [cols.pid, ...cols.people.map(([, id]) => id)]);
  if (!raw || raw.state !== 'active') return { ...empty, note: 'item not active' };
  const { pid, item } = toItem(raw, board, cols);
  if (!pid) return { ...empty, note: 'no Project ID' };

  // The item itself is always in its job, even if monday's filter misses its Project ID (stray spaces).
  const jobs = await readJobs(deps, [pid], new Map([[pid, [item]]]));
  const { writes, skips } = plan(jobs, opts.clearedHome);
  const failed = await apply(deps, writes);
  if (failed.length > 0) throw new Error(`people sync ${pid}: ${failed.map((f) => `${f.itemId}: ${f.error}`).join('; ')}`);
  return { preview: false, jobs: 1, writes, skips, failed, note: `${pid}: ${writes.length} written, ${skips.length} skipped` };
}

/** Every job on the Post-Sales and Programming boards. `preview` plans and writes nothing. */
export async function runPeopleSync(deps: PeopleDeps, opts: { preview: boolean }): Promise<PeopleReport> {
  const known = new Map<string, PeopleItem[]>();
  for (const board of ['postsales', 'programming'] as const) {
    const cols = boardColumns(deps.cfg, board);
    if (!cols) continue;
    await deps.monday.pageBoardItems(cols.boardId, [cols.pid, ...cols.people.map(([, id]) => id)], (raws) => {
      for (const raw of raws) {
        if (raw.state !== 'active') continue;
        const { pid, item } = toItem(raw, board, cols);
        if (pid) known.set(pid, [...(known.get(pid) ?? []), item]);
      }
    });
  }
  const jobs = await readJobs(deps, [...known.keys()], known, ['postsales', 'programming']);
  const { writes, skips } = plan(jobs);
  const failed = opts.preview ? [] : await apply(deps, writes);
  return { preview: opts.preview, jobs: jobs.size, writes, skips, failed };
}
