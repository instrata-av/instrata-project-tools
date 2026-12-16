// Drawings + BoM Scrub (Phase 1): compare a drawing set's log against the LIVE
// D-Tools project and keep the scrub runs and pre-sales decisions.
// Spec: Product Spec/drawings-bom-scrub-spec.md §6, §7.4, §7.5, §8 Phase 1.
//
// READ-ONLY toward D-Tools. This function makes exactly one kind of D-Tools
// call: GET /SI/Subscribe/Projects?id= (the un-grouped project). It never
// publishes anything to D-Tools. The Internal change order push is Phase 2
// (a separate function), gated on the D-Tools sandbox test (spec §12).
//
// It never reads project_bom_items either (rebuilt on every sync): drawing items
// are matched to D-Tools lines by catalog product (catalog_match) or by
// manufacturer + model.
//
// POST body: { projectId, setId, action, ... }
//   preview  compare, save nothing                         → ScrubResult
//   run      compare and save a draft dw_scrub_runs row     → { run, result }
//   send     { runId, force? } mark sent, notify pre-sales  → { run, notified } | { warning }
//   decide   { runId, lineKey, decision, note? }            → { decision, run }
//
// Access (D-5, 2026-12-15), same as the SQL helpers in add_drawings_log.sql:
//   preview / run: anyone who can edit, send or review this project's log
//   send:          the project's post-sales engineer or an admin
//   decide:        the project's pre-sales engineer or an admin
// Engineers come from project roles (project_member_roles, add_project_member_roles.sql);
// projects.owner_id / legacy_engineer_id still count as a fallback.
// Send notifies the pre-sales engineers. With none assigned it answers
// { noPresales: true } so the app can offer Continue / Assign / Cancel;
// continueWithoutPresales: true sends with no notification (an admin reviews).

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  runScrub, catalogKeys, productLines,
  type CatalogRow, type DrawingLog, type DtLine, type ScrubLine, type ScrubResult,
} from './compare.ts';
import { snapshotToLog, type LineNote, type SnapshotDrawingLine } from './snapshotLog.ts';

const DTOOLS_BASE = 'https://api.d-tools.com/SI';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(), 'Content-Type': 'application/json' } });

/** D-Tools GET only. There is deliberately no POST path in this function. */
async function dtoolsGet(apiKey: string, path: string): Promise<any> {
  const res = await fetch(`${DTOOLS_BASE}${path}`, { method: 'GET', headers: { 'X-DTSI-ApiKey': apiKey } });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`DTools API ${res.status}: ${text}`);
  }
  return res.json();
}

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function chunked<T>(values: string[], size: number, fn: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < values.length; i += size) out.push(...(await fn(values.slice(i, i + size))));
  return out;
}

const CATALOG_COLS = 'id, manufacturer, model_number, part_number, aliases, description, discontinued';

// ── Loading ─────────────────────────────────────────────────────────────────

async function loadLog(supabase: SupabaseClient, setId: string): Promise<DrawingLog> {
  const q = async (table: string, cols: string, col = 'set_id', ids: string[] = [setId]) => {
    if (ids.length === 0) return [];
    const rows = await chunked(ids, 150, async (chunk) => {
      const { data, error } = await supabase.from(table).select(cols).in(col, chunk);
      if (error) throw new Error(`${table}: ${error.message}`);
      return (data ?? []) as any[];
    });
    return rows;
  };
  const [sheets, typicals, rooms, refs, marks, decisions, locationMap] = await Promise.all([
    q('dw_sheets', 'id, number, work_status, sort_order'),
    q('dw_typicals', 'id, code, name, room_count, dtools_location'),
    q('dw_rooms', 'id, room_number, room_name, typical_id, dtools_location'),
    q('dw_refs', 'id, kind, tag, description, target_count, alloc_location, alloc_key, alloc_qty, alloc_amount'),
    q('dw_dtools_line_marks', 'manufacturer, model, mark, note, location'),
    q('dw_scrub_decisions', 'line_key, decision, note, drawing_qty, dtools_qty, decided_by_name, decided_at'),
    q('dw_location_map', 'dtools_location, status, typical_id'),
  ]);
  const refIds = refs.map((r) => r.id);
  const [items, placements] = await Promise.all([
    q('dw_ref_items',
      'id, ref_id, catalog_product_id, manufacturer, model, description, qty_per_instance, unit_cost, is_ofe, by_others, scrub_code, replaces_item_key, replaces_reason, keep_note, validated_at, notes',
      'ref_id', refIds),
    q('dw_placements', 'id, ref_id, typical_id, room_id, count', 'ref_id', refIds),
  ]);
  const placementSheets = await q('dw_placement_sheets', 'placement_id, sheet_id', 'placement_id', placements.map((p) => p.id));
  return {
    sheets: sheets.sort((a, b) => a.sort_order - b.sort_order),
    typicals, rooms, refs, items, placements, placementSheets, marks, decisions, locationMap,
  };
}

async function loadCatalog(supabase: SupabaseClient, dt: DtLine[], log: DrawingLog): Promise<CatalogRow[]> {
  const keys = catalogKeys(dt, log);
  const matched = await chunked(keys, 200, async (chunk) => {
    const { data, error } = await supabase.rpc('catalog_match', { keys: chunk });
    if (error) throw new Error(`catalog_match: ${error.message}`);
    return (data ?? []) as { id: string }[];
  });
  // catalog_match doesn't return `discontinued`: read the rows we need by id,
  // together with the drawing items' own catalog products.
  const ids = [...new Set([...matched.map((m) => m.id), ...log.items.map((i) => i.catalog_product_id).filter(Boolean) as string[]])];
  return chunked(ids, 150, async (chunk) => {
    const { data, error } = await supabase.from('product_catalog').select(CATALOG_COLS).in('id', chunk);
    if (error) throw new Error(`product_catalog: ${error.message}`);
    return (data ?? []) as CatalogRow[];
  });
}

interface Ctx {
  supabase: SupabaseClient;
  apiKey: string;
  userId: string;
  userName: string;
  isAdmin: boolean;
  project: { id: string; number: string; name: string; dtools_project_id: string | null; owner_id: string | null; legacy_engineer_id: string | null; created_by: string | null };
  set: { id: string; name: string; status: string; complete_at: string | null };
}

interface SnapshotRow { id: string; taken_at: string; files: { name?: string }[]; data: { drawingLines?: SnapshotDrawingLine[] }; stats: { errors?: number; warnings?: number } }

/** v0.2: the set's latest CAD snapshot and line notes, when it has one. */
async function loadSnapshot(supabase: SupabaseClient, setId: string): Promise<{ snap: SnapshotRow; notes: LineNote[] } | null> {
  const { data: snap, error } = await supabase.from('dw_snapshots')
    .select('id, taken_at, files, data, stats').eq('set_id', setId).order('taken_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(`dw_snapshots: ${error.message}`);
  if (!snap) return null;
  const { data: notes, error: nErr } = await supabase.from('dw_line_notes')
    .select('line_key, code, reason, replaces_item_key, note').eq('set_id', setId);
  if (nErr) throw new Error(`dw_line_notes: ${nErr.message}`);
  return { snap: snap as SnapshotRow, notes: (notes ?? []) as LineNote[] };
}

async function compare(ctx: Ctx): Promise<{ result: ScrubResult; snapshot: unknown[]; snapshotId: string | null }> {
  const { supabase, apiKey, project, set } = ctx;
  if (!project.dtools_project_id) throw new HttpError(400, 'Project is not linked to D-Tools yet — run a D-Tools sync first.');
  const [raw, typedLog, cad] = await Promise.all([
    dtoolsGet(apiKey, `/Subscribe/Projects?id=${encodeURIComponent(project.dtools_project_id)}`),
    loadLog(supabase, set.id),
    loadSnapshot(supabase, set.id),
  ]);
  const dtProject = raw?.Project ?? raw;
  const items: DtLine[] = dtProject?.Items ?? [];
  // v0.2: the latest CAD snapshot is the drawing; sets without one use the typed v0.1 log.
  const log: DrawingLog = cad
    ? snapshotToLog({
        lines: cad.snap.data?.drawingLines ?? [], takenAt: cad.snap.taken_at, setComplete: !!set.complete_at,
        notes: cad.notes, dtLines: items,
        base: { marks: typedLog.marks, decisions: typedLog.decisions, locationMap: typedLog.locationMap },
      }).log
    : typedLog;
  const locations = new Map<string, string>();
  for (const l of dtProject?.Locations ?? []) locations.set(String(l.Id), l.FullName || l.Name);
  const catalog = await loadCatalog(supabase, items, log);
  const result = runScrub(items, locations, catalog, log, {
    projectId: project.id,
    projectNumber: project.number ?? '',
    projectName: project.name ?? '',
    setId: set.id,
    setName: set.name,
    dtoolsProjectName: String(dtProject?.Name ?? ''),
    // Read only. Phase 2 re-checks it live right before publishing (spec §8).
    dtoolsApproved: typeof dtProject?.Approved === 'boolean' ? dtProject.Approved : null,
    ranAt: new Date().toISOString(),
    ranBy: ctx.userName,
    snapshot: cad ? {
      id: cad.snap.id, takenAt: cad.snap.taken_at, file: cad.snap.files?.[0]?.name ?? null,
      errors: Number(cad.snap.stats?.errors ?? 0), warnings: Number(cad.snap.stats?.warnings ?? 0),
    } : null,
    setComplete: !!set.complete_at,
  });
  // Snapshot: only the fields the scrub used, so runs stay small.
  const snapshot = productLines(items).map((l) => ({
    SIItemId: l.SIItemId, Manufacturer: l.Manufacturer, Model: l.Model, PartNumber: l.PartNumber,
    Description: l.Description, Quantity: l.Quantity, IsOfe: !!l.IsOfe,
    Location: locations.get(String(l.LocationId ?? '')) ?? null,
  }));
  return { result, snapshot, snapshotId: cad?.snap.id ?? null };
}

// ── Notifications (service role: the notifications table only lets admins insert) ──

async function notify(supabase: SupabaseClient, userIds: string[], n: { type: string; title: string; message: string; relatedId: string }) {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (ids.length === 0) return 0;
  const { data: prefs } = await supabase
    .from('notification_preferences').select('user_id, enabled').eq('type', n.type).in('user_id', ids);
  const off = new Set((prefs ?? []).filter((p) => p.enabled === false).map((p) => p.user_id));
  const rows = ids.filter((id) => !off.has(id)).map((user_id) => ({
    user_id, type: n.type, title: n.title, message: n.message, related_id: n.relatedId,
  }));
  if (rows.length === 0) return 0;
  const { error } = await supabase.from('notifications').insert(rows);
  if (error) console.warn('[drawing-scrub] notification insert failed:', error.message);
  return error ? 0 : rows.length;
}

const fmtQty = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, ''));

// ── Actions ─────────────────────────────────────────────────────────────────

async function actionRun(ctx: Ctx) {
  const { result, snapshot, snapshotId } = await compare(ctx);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: last } = await ctx.supabase
      .from('dw_scrub_runs').select('run_number').eq('set_id', ctx.set.id)
      .order('run_number', { ascending: false }).limit(1).maybeSingle();
    const runNumber = (last?.run_number ?? 0) + 1;
    const { data: run, error } = await ctx.supabase.from('dw_scrub_runs').insert({
      project_id: ctx.project.id, set_id: ctx.set.id, run_number: runNumber,
      run_by: ctx.userId, run_by_name: ctx.userName, status: 'draft',
      dtools_snapshot: snapshot, result, counts: result.counts, snapshot_id: snapshotId,
    }).select('id, set_id, run_number, run_at, run_by_name, status, counts, sent_at').single();
    if (!error) return { run, result };
    if (error.code !== '23505') throw new Error(`dw_scrub_runs: ${error.message}`);   // retry a run_number race
  }
  throw new Error('Could not number the scrub run — try again.');
}

async function loadRun(ctx: Ctx, runId: string) {
  const { data: run, error } = await ctx.supabase
    .from('dw_scrub_runs').select('id, set_id, run_number, status, result, counts').eq('id', runId).maybeSingle();
  if (error) throw new Error(`dw_scrub_runs: ${error.message}`);
  if (!run || run.set_id !== ctx.set.id) throw new HttpError(404, 'Scrub run not found for this set.');
  return run as { id: string; set_id: string; run_number: number; status: string; result: ScrubResult; counts: unknown };
}

/** User ids holding a project role, plus the legacy engineer field as a fallback. */
async function roleHolders(ctx: Ctx, role: 'pre_sales_engineer' | 'post_sales_engineer'): Promise<string[]> {
  const { data, error } = await ctx.supabase
    .from('project_member_roles').select('user_id').eq('project_id', ctx.project.id).eq('role_key', role);
  if (error) console.warn(`[drawing-scrub] ${role} lookup failed:`, error.message);
  const legacy = role === 'pre_sales_engineer' ? ctx.project.legacy_engineer_id : ctx.project.owner_id;
  return [...new Set([...(data ?? []).map((r) => r.user_id as string), ...(legacy ? [legacy] : [])])];
}

async function actionSend(ctx: Ctx, runId: string, force: boolean, continueWithoutPresales: boolean) {
  const canSend = ctx.isAdmin || (await roleHolders(ctx, 'post_sales_engineer')).includes(ctx.userId);
  if (!canSend) throw new HttpError(403, "Only the project's post-sales engineer or an admin can send the scrub to pre-sales.");
  const run = await loadRun(ctx, runId);
  if (run.status !== 'draft') throw new HttpError(409, `Run ${run.run_number} was already sent.`);
  const { data: latest } = await ctx.supabase
    .from('dw_scrub_runs').select('id').eq('set_id', ctx.set.id).order('run_number', { ascending: false }).limit(1).maybeSingle();
  if (latest?.id !== run.id) throw new HttpError(409, 'Only the latest run can be sent. Generate a new run first.');

  const r = run.result;
  const open = (r.discontinued ?? []).filter((d) => !d.resolved);
  if (open.length > 0) {
    throw new HttpError(409, `Resolve ${open.length} discontinued product${open.length === 1 ? '' : 's'} first (replace it, or add a keep note): ` +
      open.map((d) => `${d.manufacturer} ${d.model}`).join(', '));
  }
  if (!force && r.meta.snapshot && !r.meta.setComplete) {
    return { warning: "The set isn't marked complete, so D-Tools lines not on the drawings stay Pending. Send anyway?" };
  }
  if (!force && !r.meta.snapshot && r.meta.sheetsDone < r.meta.sheetsTotal) {
    return { warning: `${r.meta.sheetsTotal - r.meta.sheetsDone} of ${r.meta.sheetsTotal} sheets aren't marked done. D-Tools lines not on the drawings stay Pending. Send anyway?` };
  }

  // Who reviews it. None assigned: ask first (Continue / Assign / Cancel in the app).
  const presales = await roleHolders(ctx, 'pre_sales_engineer');
  if (presales.length === 0 && !continueWithoutPresales) return { noPresales: true };

  const now = new Date().toISOString();
  const changed = r.counts.changed;
  const { data: updated, error } = await ctx.supabase.from('dw_scrub_runs')
    .update({ status: changed > 0 ? 'sent' : 'complete', sent_at: now, sent_by: ctx.userId })
    .eq('id', run.id).select('id, set_id, run_number, run_at, run_by_name, status, counts, sent_at').single();
  if (error) throw new Error(`dw_scrub_runs: ${error.message}`);
  await ctx.supabase.from('dw_sets').update({ status: 'scrub_sent' }).eq('id', ctx.set.id);

  // The project's pre-sales engineers. With none (Continue), nobody is notified:
  // the run waits on the Pre-sales review tab for an admin.
  const notified = await notify(ctx.supabase, presales.filter((id) => id !== ctx.userId), {
    type: 'drawing_scrub_sent',
    title: `BoM scrub to review: ${ctx.project.number} ${ctx.project.name}`.trim(),
    message: `${ctx.userName} sent ${ctx.set.name} run ${run.run_number}: ${changed} changed, ${r.counts.pending} pending, ${r.counts.validated} validated. Open Drawings → Pre-sales review.`,
    relatedId: run.id,
  });
  return { run: updated, notified, noPresales: presales.length === 0 };
}

async function actionDecide(ctx: Ctx, runId: string, lineKey: string, decision: string, note: string | null) {
  const canReview = ctx.isAdmin || (await roleHolders(ctx, 'pre_sales_engineer')).includes(ctx.userId);
  if (!canReview) throw new HttpError(403, "Only the project's pre-sales engineer or an admin can review the scrub.");
  if (!['approved', 'rejected', 'needs_info'].includes(decision)) throw new HttpError(400, 'decision must be approved, rejected or needs_info');
  const run = await loadRun(ctx, runId);
  if (run.status === 'draft') throw new HttpError(409, 'This run has not been sent to pre-sales yet.');
  const line = (run.result.lines ?? []).find((l) => l.lineKey === lineKey);
  if (!line || line.category !== 'changed') throw new HttpError(404, 'That line is not a Changed line on this run.');

  const { data: prior } = await ctx.supabase
    .from('dw_scrub_decisions').select('id, wiki_decision_id').eq('set_id', ctx.set.id).eq('line_key', lineKey).maybeSingle();

  // The wiki keeps one decision per approved change (spec §7.7).
  let wikiId: string | null = prior?.wiki_decision_id ?? null;
  if (decision === 'approved') {
    const wiki = wikiDecision(ctx, run.run_number, line, note);
    if (wikiId) {
      const { error } = await ctx.supabase.from('wiki_decisions').update(wiki).eq('id', wikiId);
      if (error) console.warn('[drawing-scrub] wiki decision update failed:', error.message);
    } else {
      const { data, error } = await ctx.supabase.from('wiki_decisions').insert({ ...wiki, created_by: ctx.userId }).select('id').single();
      if (error) console.warn('[drawing-scrub] wiki decision insert failed:', error.message);
      wikiId = data?.id ?? null;
    }
  } else if (wikiId) {
    await ctx.supabase.from('wiki_decisions').delete().eq('id', wikiId);
    wikiId = null;
  }

  const { data: saved, error } = await ctx.supabase.from('dw_scrub_decisions').upsert({
    project_id: ctx.project.id, set_id: ctx.set.id, line_key: lineKey, run_id: run.id,
    decision, note: note?.trim() || null, drawing_qty: line.drawingQty, dtools_qty: line.dtoolsQty,
    decided_by: ctx.userId, decided_by_name: ctx.userName, decided_at: new Date().toISOString(),
    wiki_decision_id: wikiId,
  }, { onConflict: 'set_id,line_key' }).select('line_key, decision, note, drawing_qty, dtools_qty, decided_by_name, decided_at').single();
  if (error) throw new Error(`dw_scrub_decisions: ${error.message}`);

  // Run status: complete once every Changed line has a current decision.
  const { data: all } = await ctx.supabase
    .from('dw_scrub_decisions').select('line_key, drawing_qty, dtools_qty').eq('set_id', ctx.set.id);
  const byKey = new Map((all ?? []).map((d) => [d.line_key, d]));
  const changed = (run.result.lines ?? []).filter((l) => l.category === 'changed');
  const decided = changed.filter((l) => {
    const d = byKey.get(l.lineKey);
    return d && Number(d.drawing_qty) === l.drawingQty && Number(d.dtools_qty) === l.dtoolsQty;
  }).length;
  const status = decided === changed.length ? 'complete' : 'in_review';
  const { data: updated } = await ctx.supabase.from('dw_scrub_runs').update({ status }).eq('id', run.id)
    .select('id, set_id, run_number, run_at, run_by_name, status, counts, sent_at').single();

  // Rejected / needs info go back to the project's post-sales engineers.
  const postsales = decision === 'approved' ? [] : (await roleHolders(ctx, 'post_sales_engineer')).filter((id) => id !== ctx.userId);
  if (postsales.length > 0) {
    await notify(ctx.supabase, postsales, {
      type: 'drawing_scrub_decision',
      title: `Scrub line ${decision === 'rejected' ? 'rejected' : 'needs info'}: ${line.manufacturer} ${line.model}`,
      message: `${ctx.userName} on ${ctx.project.number} ${ctx.set.name} run ${run.run_number}${note ? `: ${note}` : '.'}`,
      relatedId: run.id,
    });
  }
  return { decision: saved, run: updated, decided, changed: changed.length };
}

function wikiDecision(ctx: Ctx, runNumber: number, l: ScrubLine, note: string | null) {
  const what = l.code === 'REP' && l.side === 'remove'
    ? `remove ${l.manufacturer} ${l.model} (replaced by ${(l.replacedBy ?? []).map((r) => `${r.manufacturer} ${r.model}`).join(', ')})`
    : `${l.manufacturer} ${l.model}`;
  const rationale = [
    `BoM scrub ${l.code}: ${what}. D-Tools ${fmtQty(l.dtoolsQty)} → drawings ${fmtQty(l.drawingQty)}.`,
    l.refTags.length ? `References: ${l.refTags.join(', ')}.` : '',
    l.placedIn.length ? `Placed in: ${l.placedIn.join(', ')}.` : '',
    l.replaces ? `Replaces ${l.replaces.manufacturer} ${l.replaces.model}${l.replaces.reason ? ` (${l.replaces.reason.replace('_', ' ')})` : ''}.` : '',
    l.ofeMismatch ?? '',
    l.engineerNote ? `Engineer note: ${l.engineerNote}` : '',
    note?.trim() ? `Pre-sales note: ${note.trim()}` : '',
    `Approved by ${ctx.userName} on ${ctx.set.name} run ${runNumber}.`,
  ].filter(Boolean).join('\n');
  return {
    project_id: ctx.project.id,
    room_id: null,
    kind: 'deviation_accepted',
    title: `Scrub ${l.code}: ${l.manufacturer} ${l.model}`.slice(0, 200),
    rationale,
    source_ref: l.sheets.length ? l.sheets.join(', ') : ctx.set.name,
    origin: 'human',
  };
}

// ── Handler ─────────────────────────────────────────────────────────────────

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders() });

  let body: {
    projectId?: string; setId?: string; action?: string; runId?: string; force?: boolean;
    continueWithoutPresales?: boolean; lineKey?: string; decision?: string; note?: string;
  };
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
  const { projectId, setId, action = 'preview' } = body;
  if (!projectId || !setId) return json({ error: 'projectId and setId required' }, 400);

  const apiKey = Deno.env.get('DTOOLS_API_KEY');
  if (!apiKey) return json({ error: 'DTOOLS_API_KEY not set' }, 500);
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer /, '');
  if (!jwt) return json({ error: 'Missing Authorization header' }, 401);
  const { data: { user }, error: authErr } = await supabase.auth.getUser(jwt);
  if (authErr || !user) return json({ error: 'Invalid or anonymous token' }, 401);
  const { data: profile } = await supabase.from('profiles').select('role, full_name, email').eq('id', user.id).maybeSingle();
  const isAdmin = profile?.role === 'admin';
  const userName = (profile?.full_name || '').trim() || profile?.email || user.email || '';

  try {
    const { data: project } = await supabase.from('projects')
      .select('id, number, name, dtools_project_id, owner_id, legacy_engineer_id, created_by').eq('id', projectId).maybeSingle();
    if (!project) return json({ error: 'Project not found' }, 404);
    const { data: set } = await supabase.from('dw_sets').select('id, project_id, name, status, complete_at').eq('id', setId).maybeSingle();
    if (!set || set.project_id !== projectId) return json({ error: 'Drawing set not found for this project' }, 404);

    // Anyone who can edit, send or review may compare.
    let involved = isAdmin || [project.owner_id, project.legacy_engineer_id, project.created_by].includes(user.id);
    if (!involved) {
      const { data: m } = await supabase.from('project_members').select('project_id').eq('project_id', projectId).eq('user_id', user.id).maybeSingle();
      involved = !!m;
    }
    if (!involved) return json({ error: 'Not on this project team' }, 403);

    const ctx: Ctx = { supabase, apiKey, userId: user.id, userName, isAdmin, project, set };
    switch (action) {
      case 'preview': return json((await compare(ctx)).result);
      case 'run':     return json(await actionRun(ctx));
      case 'send':
        if (!body.runId) return json({ error: 'runId required' }, 400);
        return json(await actionSend(ctx, body.runId, !!body.force, !!body.continueWithoutPresales));
      case 'decide':
        if (!body.runId || !body.lineKey || !body.decision) return json({ error: 'runId, lineKey and decision required' }, 400);
        return json(await actionDecide(ctx, body.runId, body.lineKey, body.decision, body.note ?? null));
      default:
        return json({ error: `Unknown action ${action}` }, 400);
    }
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error('[drawing-scrub]', err);
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
