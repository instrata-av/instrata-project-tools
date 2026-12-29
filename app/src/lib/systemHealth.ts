// System Health — client side. Spec: Product Spec/system-health-spec.md.
// Results live in public.health_checks (admins only); the system-health edge
// function runs the checks and writes them back.
//
// Phase 1 has no cron yet, so the sidebar hook keeps results fresh while an
// admin has the app open: if the newest result is older than STALE_MS it asks
// the function for a (non-forced) run. Phase 2's pg_cron tick replaces that.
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

export const STALE_MS = 10 * 60_000;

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
    .select('key, group_key, label, sort_order, enabled, warn_threshold, crit_threshold, unit, biz_hours_only, min_interval_min, current_status, current_value, current_display, current_detail, status_since, checked_at')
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

// Automatic (non-forced) runs happen at most once per 5 minutes per browser tab,
// so a run that can't produce fresh results (e.g. migration not applied) can't loop.
const AUTO_RUN_GAP_MS = 5 * 60_000;
let lastAutoRun = 0;

/** Run the checks if the stored results are stale; otherwise return them unchanged. */
export async function refreshIfStale(checks: HealthCheck[]): Promise<HealthCheck[]> {
  if (!checks.length || !isStale(newestCheck(checks))) return checks;
  if (Date.now() - lastAutoRun < AUTO_RUN_GAP_MS) return checks;
  lastAutoRun = Date.now();
  return runHealthChecks(false);
}

/**
 * Sidebar dot: the overall status, or null when there are no fresh results.
 * Polls every 60 s while the tab is visible; runs the checks when they're stale.
 */
export function useHealthSummary(enabled: boolean): HealthStatus | null {
  const [status, setStatus] = useState<HealthStatus | null>(null);

  useEffect(() => {
    if (!enabled || !isSupabaseConfigured()) return;
    let cancelled = false;
    const tick = async () => {
      if (document.hidden) return;
      try {
        const checks = await refreshIfStale(await fetchHealthChecks());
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

export function thresholdText(c: Pick<HealthCheck, 'key' | 'warn_threshold' | 'crit_threshold' | 'unit' | 'biz_hours_only'>): string {
  if (RULE_TEXT[c.key]) return RULE_TEXT[c.key];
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
