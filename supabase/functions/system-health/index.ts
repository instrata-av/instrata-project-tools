// System Health — run the health checks and store each one's latest result.
// Spec: Product Spec/system-health-spec.md. Schema: add_system_health.sql.
//
// POST body { op: 'run', force?: boolean } | { op: 'test_alert' } (admin only)
//   Callers: an admin (JWT) from the page, or pg_cron 'system-health-tick' every
//   5 minutes with header x-system-health-secret (checked against Vault by
//   health_cron_secret_ok(); verify_jwt is off for this function for that reason).
//   Runs every enabled check that is due, grades it against health_checks'
//   thresholds, writes current_* back to health_checks, appends one row per check
//   to health_check_results (the 24 h strips), and returns all rows to admins.
//   force = true ignores min_interval_min (the page's "Run checks now").
//   After the run, alerts.ts opens, reminds and resolves alerts and posts them to
//   Teams and the bell (Phase 3).
//   test_alert sends a test card to Teams and a bell notification to the caller.
//
// Where the values come from:
//   • SQL checks  — public.health_collect_sql() reads tables the integrations
//                   already write to (webhook_inbox, engine_status, lf_*, vendor_*, …).
//   • HTTP checks — Fly /healthz for the sync engine, lead worker and MCP server;
//                   the sync engine's /status (x-internal-secret); one small D-Tools call.
//
// Grading: by default higher is worse (value >= crit → down, >= warn →
// degraded); direction 'lower_is_worse' flips it (credential days left).
// A null value is unknown. A check can also force a status (an
// HTTP check that got a 500 is down whatever its thresholds say).
//
// Function secrets used (all optional; a missing one reports that check as Unknown):
//   ENGINE_INTERNAL_SECRET   same value as the sync engine's ENGINE_INTERNAL_SECRET
//   DTOOLS_API_KEY           already set for the dtools-* functions
//   SYNC_ENGINE_URL / LEADFINDER_URL / MCP_SERVER_URL   override the *.fly.dev defaults

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { evaluateAlerts, notifyInApp, sendTeams, teamsCard, type Evaluated } from './alerts.ts';

type Status = 'healthy' | 'degraded' | 'down' | 'unknown';

interface CheckRow {
  key: string;
  group_key: string;
  label: string;
  sort_order: number;
  enabled: boolean;
  warn_threshold: number | null;
  crit_threshold: number | null;
  unit: string;
  biz_hours_only: boolean;
  min_interval_min: number;
  direction: 'higher_is_worse' | 'lower_is_worse';
  current_status: Status;
  status_since: string;
  consecutive_bad: number;
  consecutive_ok: number;
  notify: boolean;
  checked_at: string | null;
}

interface Result {
  key: string;
  value: number | null;
  display?: string | null;
  detail?: Record<string, unknown> | null;
  force?: Status;
}

const SYNC_ENGINE_URL = Deno.env.get('SYNC_ENGINE_URL') ?? 'https://instrata-sync-engine.fly.dev';
const LEADFINDER_URL = Deno.env.get('LEADFINDER_URL') ?? 'https://instrata-leadfinder.fly.dev';
const MCP_SERVER_URL = Deno.env.get('MCP_SERVER_URL') ?? 'https://instrata-project-tools-mcp.fly.dev';
const DTOOLS_BASE = 'https://api.d-tools.com/SI';
const HTTP_TIMEOUT_MS = 10_000;

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(), 'Content-Type': 'application/json' } });

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

// ── HTTP checks ─────────────────────────────────────────────────────────────

async function timedFetch(url: string, init: RequestInit = {}): Promise<{ res: Response; ms: number }> {
  const started = performance.now();
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  return { res, ms: Math.round(performance.now() - started) };
}

function describeFetchError(e: unknown): string {
  const msg = errText(e);
  return /timed? ?out|TimeoutError|aborted/i.test(msg) ? `No response in ${HTTP_TIMEOUT_MS / 1000} s` : msg;
}

/** Pass/fail: 0 = responded 200, 1 = anything else. */
async function checkUp(key: string, baseUrl: string): Promise<Result> {
  try {
    const { res, ms } = await timedFetch(`${baseUrl}/healthz`);
    await res.body?.cancel();
    if (!res.ok) return { key, value: 1, display: `HTTP ${res.status}`, detail: { url: baseUrl } };
    return { key, value: 0, display: `Up · ${ms} ms`, detail: { url: baseUrl, ms } };
  } catch (e) {
    return { key, value: 1, display: describeFetchError(e), detail: { url: baseUrl } };
  }
}

/** Sync engine /status: value = config drift findings; a failed call is Down. */
async function checkSyncStatus(): Promise<Result> {
  const key = 'sync.status';
  const secret = Deno.env.get('ENGINE_INTERNAL_SECRET');
  if (!secret) return { key, value: null, display: 'ENGINE_INTERNAL_SECRET not set on system-health' };
  try {
    const { res } = await timedFetch(`${SYNC_ENGINE_URL}/status`, { headers: { 'x-internal-secret': secret } });
    if (!res.ok) {
      await res.body?.cancel();
      return { key, value: null, force: 'down', display: `/status returned HTTP ${res.status}` };
    }
    const s = await res.json();
    const drift = Number(s?.drift?.findings ?? 0);
    return {
      key,
      value: drift,
      display: `Mode ${s?.mode ?? '?'} · ${drift === 0 ? 'no config drift' : `${drift} drift finding${drift === 1 ? '' : 's'}`}`,
      detail: {
        mode: s?.mode, schema: s?.schema, inbox: s?.inbox,
        last_drain: s?.jobs?.lastDrain, last_drift_check: s?.jobs?.lastDrift,
        blocked_columns: s?.drift?.blockedColumns,
      },
    };
  } catch (e) {
    return { key, value: null, force: 'down', display: describeFetchError(e) };
  }
}

/** D-Tools: the smallest authenticated call. value = response time in ms. */
async function checkDtools(): Promise<Result> {
  const key = 'dtools.ping';
  const apiKey = Deno.env.get('DTOOLS_API_KEY');
  if (!apiKey) return { key, value: null, display: 'DTOOLS_API_KEY not set on system-health' };
  try {
    const { res, ms } = await timedFetch(`${DTOOLS_BASE}/Subscribe/Projects?pageSize=1&pageNumber=1`, {
      headers: { 'X-DTSI-ApiKey': apiKey },
    });
    if (!res.ok) {
      const text = (await res.text().catch(() => '')).slice(0, 300);
      return { key, value: null, force: 'down', display: `HTTP ${res.status}`, detail: { response: text } };
    }
    await res.body?.cancel();
    return { key, value: ms, display: `Responding · ${ms} ms`, detail: { ms } };
  } catch (e) {
    return { key, value: null, force: 'down', display: describeFetchError(e) };
  }
}

const HTTP_CHECKS: Record<string, () => Promise<Result>> = {
  'sync.up': () => checkUp('sync.up', SYNC_ENGINE_URL),
  'sync.status': checkSyncStatus,
  'dtools.ping': checkDtools,
  'leads.up': () => checkUp('leads.up', LEADFINDER_URL),
  'mcp.up': () => checkUp('mcp.up', MCP_SERVER_URL),
};

// ── Business hours ──────────────────────────────────────────────────────────
// Weekdays 07:00–19:00 America/New_York, counted in 15-minute slots. Good to
// within 15 minutes, which is plenty for thresholds measured in hours.

const NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hourCycle: 'h23' });
const SLOT_MS = 15 * 60_000;
const MAX_BIZ_SPAN_MS = 30 * 24 * 3600_000;

function inBusinessHours(d: Date): boolean {
  const parts = NY.formatToParts(d);
  const weekday = parts.find((p) => p.type === 'weekday')?.value ?? '';
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? -1);
  return !['Sat', 'Sun'].includes(weekday) && hour >= 7 && hour < 19;
}

function businessHoursSince(from: Date, now: Date): number {
  if (now.getTime() - from.getTime() > MAX_BIZ_SPAN_MS) return (now.getTime() - from.getTime()) / 3600_000;
  let slots = 0;
  for (let t = from.getTime(); t < now.getTime(); t += SLOT_MS) if (inBusinessHours(new Date(t))) slots++;
  return slots / 4;
}

// ── Grading and display ─────────────────────────────────────────────────────

function grade(row: CheckRow, value: number | null): Status {
  if (value === null || Number.isNaN(value)) return 'unknown';
  const hit = (threshold: number | null) => threshold !== null
    && (row.direction === 'lower_is_worse' ? value <= Number(threshold) : value >= Number(threshold));
  if (hit(row.crit_threshold)) return 'down';
  if (hit(row.warn_threshold)) return 'degraded';
  return 'healthy';
}

function ago(at: Date, now: Date): string {
  const min = Math.max(0, Math.round((now.getTime() - at.getTime()) / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = min / 60;
  if (h < 48) return `${h < 10 ? h.toFixed(1).replace(/\.0$/, '') : Math.round(h)} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

function defaultDisplay(row: CheckRow, value: number | null, detail: Record<string, unknown> | null | undefined, now: Date): string {
  const at = typeof detail?.at === 'string' ? new Date(detail.at) : null;
  if (at && !Number.isNaN(at.getTime())) {
    const status = typeof detail?.status === 'string' ? detail.status : null;
    return status ? `${status.charAt(0).toUpperCase()}${status.slice(1)} · ${ago(at, now)}` : ago(at, now);
  }
  if (value === null) return 'No data';
  const rounded = Math.abs(value) >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return row.unit ? `${rounded} ${row.unit}` : String(rounded);
}

// ── Run ─────────────────────────────────────────────────────────────────────

async function collectSql(supabase: SupabaseClient): Promise<Map<string, Result>> {
  const out = new Map<string, Result>();
  const { data, error } = await supabase.rpc('health_collect_sql');
  if (error) throw new Error(`health_collect_sql: ${error.message}`);
  for (const r of (data ?? []) as Result[]) {
    out.set(r.key, { key: r.key, value: r.value === null ? null : Number(r.value), display: r.display, detail: r.detail });
  }
  return out;
}

async function opRun(supabase: SupabaseClient, force: boolean, returnRows: boolean) {
  const now = new Date();
  const { data: rows, error } = await supabase.from('health_checks').select('*').order('group_key').order('sort_order');
  if (error) return json({ error: error.message }, 500);
  const checks = (rows ?? []) as CheckRow[];

  const due = checks.filter((c) => {
    if (!c.enabled) return false;
    if (force || !c.min_interval_min || !c.checked_at) return true;
    return now.getTime() - new Date(c.checked_at).getTime() >= c.min_interval_min * 60_000;
  });

  // SQL checks and HTTP checks in parallel. If the collector itself fails, its
  // checks report Unknown with the reason rather than failing the run.
  let sqlError: string | null = null;
  const [sqlResults, httpResults] = await Promise.all([
    collectSql(supabase).catch((e) => { sqlError = errText(e); return new Map<string, Result>(); }),
    Promise.all(due.filter((c) => HTTP_CHECKS[c.key]).map((c) => HTTP_CHECKS[c.key]())),
  ]);
  const results = new Map(sqlResults);
  for (const r of httpResults) results.set(r.key, r);

  const checkedAt = now.toISOString();
  const runId = crypto.randomUUID();
  const history: { check_key: string; run_id: string; status: Status; value: number | null; checked_at: string }[] = [];
  const evaluated: Evaluated[] = [];
  await Promise.all(due.map(async (row) => {
    const r: Result = results.get(row.key)
      ?? { key: row.key, value: null, display: sqlError ? 'Check failed' : 'Not implemented yet', detail: sqlError ? { error: sqlError } : null };

    let gradedValue = r.value;
    const detail = { ...(r.detail ?? {}) } as Record<string, unknown>;
    if (row.biz_hours_only && typeof detail.at === 'string' && r.value !== null) {
      gradedValue = Math.round(businessHoursSince(new Date(detail.at), now) * 100) / 100;
      detail.business_hours = gradedValue;
    }
    const status = r.force ?? grade(row, gradedValue);
    const bad = status === 'degraded' || status === 'down';
    history.push({ check_key: row.key, run_id: runId, status, value: r.value, checked_at: checkedAt });
    const display = r.display ?? defaultDisplay(row, r.value, detail, now);
    const consecutiveBad = bad ? row.consecutive_bad + 1 : 0;
    const consecutiveOk = status === 'healthy' ? (row.consecutive_ok ?? 0) + 1 : 0;
    evaluated.push({
      key: row.key, group_key: row.group_key, label: row.label, notify: row.notify !== false,
      status, display, consecutive_bad: consecutiveBad, consecutive_ok: consecutiveOk,
    });

    const { error: upErr } = await supabase.from('health_checks').update({
      current_status: status,
      current_value: r.value,
      current_display: display,
      current_detail: Object.keys(detail).length ? detail : null,
      status_since: status === row.current_status ? row.status_since : checkedAt,
      consecutive_bad: consecutiveBad,
      consecutive_ok: consecutiveOk,
      checked_at: checkedAt,
    }).eq('key', row.key);
    if (upErr) console.error('[system-health] update failed', row.key, upErr.message);
  }));

  if (history.length) {
    const { error: histErr } = await supabase.from('health_check_results').insert(history);
    if (histErr) console.error('[system-health] history insert failed', histErr.message);
  }

  // Alerts never fail the run: a problem here is logged and the results stand.
  let alerts: { events: number; teams: string | null } | { error: string } = { events: 0, teams: null };
  try {
    alerts = await evaluateAlerts(supabase, evaluated, now);
  } catch (e) {
    alerts = { error: errText(e) };
    console.error('[system-health] alert evaluation failed', alerts.error);
  }

  if (!returnRows) return json({ checkedAt, ran: due.length, alerts });
  const { data: after } = await supabase.from('health_checks').select('*').order('group_key').order('sort_order');
  return json({ checkedAt, ran: due.length, alerts, checks: after ?? [] });
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders() });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  let body: { op?: string; force?: boolean } = {};
  try { body = await req.json(); } catch { /* empty body */ }

  // pg_cron: secret header, checked against Vault.
  const cronSecret = req.headers.get('x-system-health-secret');
  if (cronSecret) {
    const { data: ok } = await supabase.rpc('health_cron_secret_ok', { p_secret: cronSecret });
    if (ok !== true) return json({ error: 'Forbidden' }, 403);
    if (body.op !== 'run') return json({ error: `Unknown op: ${body.op}` }, 400);
    return opRun(supabase, false, false);
  }

  // Everything else: signed-in admins only.
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer /, '');
  if (!jwt) return json({ error: 'Missing Authorization header' }, 401);
  const { data: { user }, error: authErr } = await supabase.auth.getUser(jwt);
  if (authErr || !user) return json({ error: 'Invalid session' }, 401);
  const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).maybeSingle();
  if (profile?.role !== 'admin') return json({ error: 'Admins only' }, 403);

  switch (body.op) {
    case 'run':
      return opRun(supabase, body.force === true, true);
    case 'test_alert': {
      const title = 'System Health: test alert';
      const line = 'This is a test from the Alert rules tab. If you can read this, System Health alerts will reach this chat.';
      const teams = await sendTeams(supabase, teamsCard(title, [line], 'default'));
      const inApp = await notifyInApp(supabase, title, line, null, user.id);
      return json({ teams, inApp: inApp > 0 });
    }
    default:
      return json({ error: `Unknown op: ${body.op}` }, 400);
  }
});
