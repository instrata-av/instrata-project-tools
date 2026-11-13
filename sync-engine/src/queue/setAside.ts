/**
 * Set-aside items (sync_set_aside.sql, Seth 2026-10-23): monday items that can never
 * agree with a Salesforce record — mostly change orders — set aside by the coordinator
 * on the Coordinator page. Backfill, reconcile, writeback and the cleanliness count
 * skip them at the source; this takes them off the tasks already open, every minute
 * with the queue push, so Hope's queue shrinks right after she sets one aside:
 *   - a member of a grouped backfill task leaves it (the task closes with its last one)
 *   - a "Price/GM% not sent: item isn't linked" task closes
 */
import type { Db } from '../db/pool.ts';
import { closeTask } from '../db/store.ts';

const WRITEBACK_NO_LINK = 'writeback_no_link:';

export async function pruneSetAside(db: Db): Promise<number> {
  const { rows: t } = await db.query<{ ok: boolean }>(`select to_regclass('item_set_aside') is not null as ok`);
  if (!t[0]?.ok) return 0;
  let removed = 0;
  await db.tx(async (q) => {
    // Matched in SQL (Supabase egress, 2026-11-13): reading every open task's member
    // list every minute cost more than the rest of the prune; this returns only the
    // (task, set-aside member) pairs to close, which is nearly always none.
    const { rows } = await q.query<{ dedupe_key: string; member_id: string | null }>(
      `select t.dedupe_key, m.id as member_id
         from task t
        cross join lateral jsonb_array_elements(
                case when jsonb_typeof(t.source_ref->'members') = 'array' then t.source_ref->'members' else '[]'::jsonb end) e
        cross join lateral (select e->>'id' as id) m
         join item_set_aside a on a.monday_item_id::text = m.id
        where t.status <> 'done' and t.dedupe_key like 'sync_failure:backfill:%'
       union all
       select t.dedupe_key, null
         from task t
         join item_set_aside a on t.dedupe_key = '${WRITEBACK_NO_LINK}' || a.monday_item_id::text
        where t.status <> 'done'`);
    for (const r of rows) {
      const closed = r.member_id === null
        ? await closeTask(q, r.dedupe_key, 'auto', null)
        : await closeTask(q, r.dedupe_key, 'auto', null, r.member_id);
      if (closed !== 'unchanged') removed++;
    }
  });
  return removed;
}
