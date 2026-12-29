// System Health alerts (Phase 3). Spec: Product Spec/system-health-spec.md §6.
//
// After each run, every check that ran and has notify = true is compared with its
// open alert (health_alerts, at most one per check):
//
//   no open alert, bad for alert_after_runs runs in a row  → open it
//       announced now, unless it's Degraded during quiet hours (then held: last_notified_at null)
//   open, held, and now outside quiet hours (or Down)      → announce it
//   open, Degraded → Down                                  → escalate, announce (ignores quiet hours)
//   open, Down → Degraded                                  → downgrade quietly
//   open, unacknowledged, last announced reminder_hours ago → remind (credentials: once a day)
//       Degraded reminders wait out quiet hours
//   open, healthy for resolve_after_runs runs in a row     → resolve; announce if it was announced
//   Unknown                                                → leave the alert as it is
//
// Everything announced in one run goes out as one Teams card and one bell
// notification per opted-in admin (notification_preferences type 'system_health').

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

export type Status = 'healthy' | 'degraded' | 'down' | 'unknown';

export interface Settings {
  alert_after_runs: number;
  resolve_after_runs: number;
  reminder_hours: number;
  quiet_enabled: boolean;
  quiet_start: string;   // 'HH:MM:SS', America/New_York
  quiet_end: string;
  teams_enabled: boolean;
}

export interface Evaluated {
  key: string;
  group_key: string;
  label: string;
  notify: boolean;
  status: Status;
  display: string;
  consecutive_bad: number;
  consecutive_ok: number;
}

interface AlertRow {
  id: string;
  check_key: string;
  severity: 'degraded' | 'down';
  opened_at: string;
  acknowledged_at: string | null;
  last_notified_at: string | null;
  notify_count: number;
}

type EventKind = 'opened' | 'escalated' | 'reminder' | 'resolved';
interface AlertEvent { kind: EventKind; check: Evaluated; alert: AlertRow; severity: 'degraded' | 'down' }

const GROUP_LABELS: Record<string, string> = {
  sync: 'Salesforce sync engine', monday: 'monday webhooks', dtools: 'D-Tools API', vendor: 'Vendor connections',
  leads: 'Lead engine', mcp: 'MCP server', platform: 'Platform', credentials: 'Credentials',
};

const APP_URL = (Deno.env.get('APP_ORIGIN') ?? 'https://instrata-project-tools.fly.dev') + '/system-health';

// ── Quiet hours ─────────────────────────────────────────────────────────────

const NY_TIME = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function isQuiet(now: Date, s: Settings): boolean {
  if (!s.quiet_enabled) return false;
  const parts = NY_TIME.formatToParts(now);
  const cur = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) * 60 + Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  const start = minutesOf(s.quiet_start);
  const end = minutesOf(s.quiet_end);
  return start <= end ? cur >= start && cur < end : cur >= start || cur < end;   // window may cross midnight
}

// ── Delivery ────────────────────────────────────────────────────────────────

export function teamsCard(title: string, lines: string[], color: 'attention' | 'warning' | 'good' | 'default') {
  return {
    type: 'message',
    attachments: [{
      contentType: 'application/vnd.microsoft.card.adaptive',
      contentUrl: null,
      content: {
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
        type: 'AdaptiveCard',
        version: '1.4',
        body: [
          { type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium', color, wrap: true },
          ...lines.map((text) => ({ type: 'TextBlock', text, wrap: true, spacing: 'Small' })),
        ],
        actions: [{ type: 'Action.OpenUrl', title: 'Open System Health', url: APP_URL }],
      },
    }],
  };
}

export async function sendTeams(supabase: SupabaseClient, card: unknown): Promise<string> {
  const { data: url, error } = await supabase.rpc('health_teams_url');
  if (error) return `error: ${error.message}`;
  if (!url) return 'not configured';
  try {
    const res = await fetch(String(url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(card),
      signal: AbortSignal.timeout(10_000),
    });
    const text = (await res.text().catch(() => '')).slice(0, 200);
    return res.ok ? 'sent' : `error: HTTP ${res.status}${text ? ` ${text}` : ''}`;
  } catch (e) {
    return `error: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** Bell notifications for admins who opted in (or just `onlyUser`). */
export async function notifyInApp(supabase: SupabaseClient, title: string, message: string, relatedId: string | null, onlyUser?: string): Promise<number> {
  let userIds: string[];
  if (onlyUser) {
    userIds = [onlyUser];
  } else {
    const { data } = await supabase
      .from('notification_preferences')
      .select('user_id, profiles!inner(role)')
      .eq('type', 'system_health')
      .eq('enabled', true)
      .eq('profiles.role', 'admin');
    userIds = ((data ?? []) as { user_id: string }[]).map((r) => r.user_id);
  }
  if (!userIds.length) return 0;
  const { error } = await supabase.from('notifications').insert(
    userIds.map((user_id) => ({ user_id, type: 'system_health', title, message, related_id: relatedId })),
  );
  if (error) console.error('[system-health] notification insert failed', error.message);
  return error ? 0 : userIds.length;
}

// ── Evaluation ──────────────────────────────────────────────────────────────

function durationSince(iso: string, now: Date): string {
  const min = Math.max(1, Math.round((now.getTime() - new Date(iso).getTime()) / 60_000));
  if (min < 60) return `${min} min`;
  const h = min / 60;
  if (h < 48) return `${Math.round(h * 10) / 10} h`;
  return `${Math.round(h / 24)} days`;
}

function eventLine(e: AlertEvent, now: Date): string {
  const where = `${GROUP_LABELS[e.check.group_key] ?? e.check.group_key}: ${e.check.label}`;
  const sev = e.severity === 'down' ? 'DOWN' : 'DEGRADED';
  switch (e.kind) {
    case 'opened':    return `${sev}: ${where} (${e.check.display})`;
    case 'escalated': return `Now DOWN: ${where} (${e.check.display})`;
    case 'reminder':  return `Still ${sev} after ${durationSince(e.alert.opened_at, now)}: ${where} (${e.check.display})`;
    case 'resolved':  return `Resolved after ${durationSince(e.alert.opened_at, now)}: ${where} (${e.check.display})`;
  }
}

export async function evaluateAlerts(supabase: SupabaseClient, evaluated: Evaluated[], now: Date): Promise<{ events: number; teams: string | null }> {
  const { data: settingsRow } = await supabase.from('health_settings').select('*').eq('id', 1).maybeSingle();
  if (!settingsRow) return { events: 0, teams: null };
  const s = settingsRow as Settings;
  const quiet = isQuiet(now, s);
  const nowIso = now.toISOString();

  const keys = evaluated.map((c) => c.key);
  const { data: openRows } = await supabase.from('health_alerts').select('*').is('resolved_at', null).in('check_key', keys);
  const open = new Map(((openRows ?? []) as AlertRow[]).map((a) => [a.check_key, a]));

  const events: AlertEvent[] = [];
  for (const c of evaluated) {
    const alert = open.get(c.key);
    const bad = c.status === 'degraded' || c.status === 'down';

    if (!alert) {
      if (!c.notify || !bad || c.consecutive_bad < s.alert_after_runs) continue;
      const severity = c.status as 'degraded' | 'down';
      const announce = severity === 'down' || !quiet;
      const { data: created, error } = await supabase.from('health_alerts').insert({
        check_key: c.key, severity, opened_at: nowIso,
        last_notified_at: announce ? nowIso : null, notify_count: announce ? 1 : 0, last_display: c.display,
      }).select('*').single();
      if (error) { console.error('[system-health] alert insert failed', c.key, error.message); continue; }
      if (announce) events.push({ kind: 'opened', check: c, alert: created as AlertRow, severity });
      continue;
    }

    if (c.status === 'healthy') {
      if (c.consecutive_ok < s.resolve_after_runs) continue;
      await supabase.from('health_alerts').update({ resolved_at: nowIso, last_display: c.display }).eq('id', alert.id);
      if (alert.last_notified_at) events.push({ kind: 'resolved', check: c, alert, severity: alert.severity });
      continue;
    }
    if (!bad || !c.notify) continue;   // unknown, or alerts turned off for this check: hold

    const severity = c.status as 'degraded' | 'down';
    let kind: EventKind | null = null;
    if (severity === 'down' && alert.severity === 'degraded') {
      kind = 'escalated';
    } else if (severity === 'degraded' && alert.severity === 'down') {
      await supabase.from('health_alerts').update({ severity, last_display: c.display }).eq('id', alert.id);
      continue;
    } else if (!alert.last_notified_at) {
      if (severity === 'down' || !quiet) kind = 'opened';            // held by quiet hours until now
    } else if (!alert.acknowledged_at) {
      const everyH = c.group_key === 'credentials' ? 24 : s.reminder_hours;
      const due = now.getTime() - new Date(alert.last_notified_at).getTime() >= everyH * 3600_000;
      if (due && (severity === 'down' || !quiet)) kind = 'reminder';
    }
    if (!kind) continue;
    await supabase.from('health_alerts').update({
      severity, last_notified_at: nowIso, notify_count: alert.notify_count + 1, last_display: c.display,
    }).eq('id', alert.id);
    events.push({ kind, check: c, alert, severity });
  }

  if (!events.length) return { events: 0, teams: null };

  const anyDown = events.some((e) => e.kind !== 'resolved' && e.severity === 'down');
  const allResolved = events.every((e) => e.kind === 'resolved');
  const title = allResolved
    ? `System Health: ${events.length === 1 ? 'alert resolved' : `${events.length} alerts resolved`}`
    : `System Health: ${events.filter((e) => e.kind !== 'resolved').length} alert${events.filter((e) => e.kind !== 'resolved').length === 1 ? '' : 's'}`;
  const lines = events.map((e) => eventLine(e, now));
  const color = allResolved ? 'good' : anyDown ? 'attention' : 'warning';

  const teams = s.teams_enabled ? await sendTeams(supabase, teamsCard(title, lines, color)) : 'disabled';
  if (teams.startsWith('error')) console.error('[system-health] Teams post failed:', teams);
  await notifyInApp(supabase, title, lines.join('\n'), events.length === 1 ? events[0].alert.id : null);
  return { events: events.length, teams };
}
