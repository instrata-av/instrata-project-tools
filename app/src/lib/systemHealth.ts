// System Health — client side. Spec: Product Spec/system-health-spec.md.
// Results live in public.health_checks (admins only); the system-health edge
// function runs the checks and writes them back.
//
// pg_cron 'system-health-tick' runs the checks every 5 minutes. The app only
// reads results (and runs them on "Run checks now"); it deliberately doesn't
// re-run stale checks itself, so a stopped schedule shows up as stale instead
// of being papered over.
import { useEffect, useState } from 'react';
import { supabase, isSupabaseConfigured } from './supabase';

export type HealthStatus = 'healthy' | 'degraded' | 'down' | 'unknown';

export interface HealthCheck {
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
  current_status: HealthStatus;
  current_value: number | null;
  current_display: string | null;
  current_detail: Record<string, unknown> | null;
  status_since: string;
  checked_at: string | null;
}

export interface HealthGroup {
  key: string;
  label: string;
  /** The check whose display is the card's headline. */
  headline: string;
  links: { label: string; href: string; external?: boolean }[];
}

export const HEALTH_GROUPS: HealthGroup[] = [
  {
    key: 'sync', label: 'Salesforce sync engine', headline: 'sync.last_sweep',
    links: [
      { label: 'Fly app', href: 'https://fly.io/apps/instrata-sync-engine/monitoring', external: true },
      { label: 'Coordinator', href: '/ops-queue' },
    ],
  },
  {
    key: 'monday', label: 'monday webhooks', headline: 'monday.engine_last_event',
    links: [{ label: 'Coordinator', href: '/ops-queue' }],
  },
  {
    key: 'dtools', label: 'D-Tools API', headline: 'dtools.ping',
    links: [],
  },
  {
    key: 'vendor', label: 'Vendor connections', headline: 'vendor.last_run',
    links: [{ label: 'Vendor Connections settings', href: '/settings' }],
  },
  {
    key: 'leads', label: 'Lead engine', headline: 'leads.daily_run',
    links: [
      { label: 'Fly app', href: 'https://fly.io/apps/instrata-leadfinder/monitoring', external: true },
      { label: 'Lead Finder', href: '/lead-finder?tab=log' },
    ],
  },
  {
    key: 'mcp', label: 'MCP server', headline: 'mcp.up',
    links: [{ label: 'Fly app', href: 'https://fly.io/apps/instrata-project-tools-mcp/monitoring', external: true }],
  },
];

export const HEALTH_DOT: Record<HealthStatus, string> = {
  healthy: '#16A34A', degraded: '#D97706', down: '#DC2626', unknown: '#9CA3AF',
};

const RANK: Record<HealthStatus, number> = { healthy: 0, unknown: 1, degraded: 2, down: 3 };

/** Worst status among the checks. Unknown only wins over Healthy. */
export function worstStatus(checks: Pick<HealthCheck, 'current_status' | 'enabled'>[]): HealthStatus {
  let worst: HealthStatus = 'healthy';
  for (const c of checks) if (c.enabled && RANK[c.current_status] > RANK[worst]) worst = c.current_status;
  return worst;
}

/** Three missed 5-minute ticks. */
export const STALE_MS = 15 * 60_000;

/** True when there are no results or the newest is older than STALE_MS. */
export function isStale(newest: Date | null): boolean {
  return !newest || Date.now() - newest.getTime() > STALE_MS;
}

export function newestCheck(checks: Pick<HealthCheck, 'checked_at'>[]): Date | null {
  let newest = 0;
  for (const c of checks) if (c.checked_at) newest = Math.max(newest, new Date(c.checked_at).getTime());
  return newest ? new Date(newest) : null;
}

export async function fetchHealthChecks(): Promise<HealthCheck[]> {
  const { data, error } = await supabase
    .from('health_checks')
    .select('key, group_key, label, sort_order, enabled, warn_threshold, crit_threshold, unit, biz_hours_only, min_interval_min, direction, current_status, current_value, current_display, current_detail, status_since, checked_at')
    .order('group_key')
    .order('sort_order');
  if (error) throw new Error(error.message);
  return (data ?? []) as HealthCheck[];
}

// One run at a time across the page and the sidebar.
let inFlight: Promise<HealthCheck[]> | null = null;

export function runHealthChecks(force = false): Promise<HealthCheck[]> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const { data, error } = await supabase.functions.invoke<{ checks?: HealthCheck[]; error?: string }>('system-health', {
      body: { op: 'run', force },
    });
    if (error) throw new Error(error.message);
    if (data?.error) throw new Error(data.error);
    window.dispatchEvent(new Event(HEALTH_UPDATED_EVENT));
    return data?.checks ?? [];
  })().finally(() => { inFlight = null; });
  return inFlight;
}

export const HEALTH_UPDATED_EVENT = 'system-health:updated';

/**
 * Sidebar dot: the overall status, or null when there are no fresh results.
 * Polls every 60 s while the tab is visible.
 */
export function useHealthSummary(enabled: boolean): HealthStatus | null {
  const [status, setStatus] = useState<HealthStatus | null>(null);

  useEffect(() => {
    if (!enabled || !isSupabaseConfigured()) return;
    let cancelled = false;
    const tick = async () => {
      if (document.hidden) return;
      try {
        const checks = await fetchHealthChecks();
        if (cancelled) return;
        setStatus(isStale(newestCheck(checks)) ? null : worstStatus(checks));
      } catch {
        if (!cancelled) setStatus(null);
      }
    };
    void tick();
    const interval = window.setInterval(() => void tick(), 60_000);
    const onEvent = () => void tick();
    window.addEventListener('focus', onEvent);
    window.addEventListener(HEALTH_UPDATED_EVENT, onEvent);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener('focus', onEvent);
      window.removeEventListener(HEALTH_UPDATED_EVENT, onEvent);
    };
  }, [enabled]);

  return enabled ? status : null;
}

export function relTime(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

// Pass/fail and outcome-level checks read better in words than as thresholds.
const RULE_TEXT: Record<string, string> = {
  'sync.up': 'Down when /healthz does not answer',
  'leads.up': 'Down when /healthz does not answer',
  'mcp.up': 'Down when /healthz does not answer',
  'sync.status': 'Degraded on config drift; down when /status fails',
  'monday.webhooks_registered': 'Down when the Pre-Sales webhooks are missing',
  'vendor.last_run': 'Degraded when the last run had errors; down when it failed',
  'vendor.stuck': 'Down when a run stops heartbeating for 15 min',
  'leads.daily_run': 'Degraded when partial or none in 26 h; down when failed or none in 50 h',
};

export function thresholdText(c: Pick<HealthCheck, 'key' | 'warn_threshold' | 'crit_threshold' | 'unit' | 'biz_hours_only' | 'direction'>): string {
  if (RULE_TEXT[c.key]) return RULE_TEXT[c.key];
  if (c.direction === 'lower_is_worse') {
    const parts: string[] = [];
    if (c.warn_threshold !== null) parts.push(`degraded ${c.warn_threshold} ${c.unit || 'units'} before expiry`);
    if (c.crit_threshold !== null) parts.push(`down ${c.crit_threshold} ${c.unit || 'units'} before`);
    return parts.length ? parts.join(', ') : 'Informational';
  }
  const u = c.unit ? ` ${c.unit}` : '';
  const parts: string[] = [];
  if (c.warn_threshold !== null) parts.push(`degraded at ${c.warn_threshold}${u}`);
  if (c.crit_threshold !== null) parts.push(`down at ${c.crit_threshold}${u}`);
  if (!parts.length) return 'Informational';
  return parts.join(', ') + (c.biz_hours_only ? ' (business hours)' : '');
}

/** Open + in-progress bug reports (System Health tab label, dashboard link). */
export function useOpenBugCount(enabled: boolean): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!enabled || !isSupabaseConfigured()) return;
    supabase
      .from('bug_reports')
      .select('id', { count: 'exact', head: true })
      .in('status', ['open', 'in_progress'])
      .then(({ count: n }) => setCount(n ?? 0));
  }, [enabled]);
  return count;
}

// ── 24 h history ────────────────────────────────────────────────────────────

/** group_key → (hour start ISO → worst status that hour). */
export type HourlyHistory = Map<string, Map<string, HealthStatus>>;

export async function fetchHourlyHistory(): Promise<HourlyHistory> {
  const { data, error } = await supabase.rpc('health_group_hourly_24h');
  if (error) throw new Error(error.message);
  const out: HourlyHistory = new Map();
  for (const r of (data ?? []) as { group_key: string; hour: string; worst: HealthStatus }[]) {
    const g = out.get(r.group_key) ?? new Map<string, HealthStatus>();
    g.set(new Date(r.hour).toISOString(), r.worst);
    out.set(r.group_key, g);
  }
  return out;
}

/** The last 24 hour starts, oldest first (the current hour last). */
export function last24HoursFromNow(): string[] {
  const top = new Date();
  top.setMinutes(0, 0, 0);
  return Array.from({ length: 24 }, (_, i) => new Date(top.getTime() - (23 - i) * 3600_000).toISOString());
}

// ── Credential expiries ─────────────────────────────────────────────────────

export interface CredentialExpiry {
  key: string;
  label: string;
  used_by: string;
  expires: boolean;
  expires_at: string | null;   // YYYY-MM-DD
  warn_days: number;
  crit_days: number;
  notes: string;
  updated_at: string;
}

export async function fetchCredentials(): Promise<CredentialExpiry[]> {
  const { data, error } = await supabase
    .from('credential_expiries')
    .select('key, label, used_by, expires, expires_at, warn_days, crit_days, notes, updated_at')
    .order('label');
  if (error) throw new Error(error.message);
  return (data ?? []) as CredentialExpiry[];
}

/** expires = false marks the credential as never expiring (the date is cleared). */
export async function saveCredentialExpiry(key: string, expires: boolean, expiresAt: string | null, userId: string | null): Promise<void> {
  const { error } = await supabase
    .from('credential_expiries')
    .update({ expires, expires_at: expires ? expiresAt : null, updated_by: userId, updated_at: new Date().toISOString() })
    .eq('key', key);
  if (error) throw new Error(error.message);
}
