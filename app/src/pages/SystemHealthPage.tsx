// System Health — admin-only page: connection status cards, bug reports, and the
// alert rules (thresholds). Spec: Product Spec/system-health-spec.md.
// Tabs: ?tab=connections (default) | bugs | rules.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, ExternalLink, HelpCircle, Loader2, RefreshCw, XCircle } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { PageHeader } from '../components/ui';
import { BugReportsCard } from '../components/BugReportsCard';
import { isSupabaseConfigured } from '../lib/supabase';
import {
  HEALTH_DOT, HEALTH_GROUPS, HEALTH_UPDATED_EVENT, fetchHealthChecks, isStale, refreshIfStale, newestCheck, relTime, runHealthChecks, thresholdText, useOpenBugCount, worstStatus,
  type HealthCheck, type HealthGroup, type HealthStatus,
} from '../lib/systemHealth';

const TABS = [['connections', 'Connections'], ['bugs', 'Bug reports'], ['rules', 'Alert rules']] as const;
type Tab = (typeof TABS)[number][0];

const STATUS_META: Record<HealthStatus, { label: string; dot: string; chip: string }> = {
  healthy:  { label: 'Healthy',  dot: HEALTH_DOT.healthy, chip: 'bg-status-success-bg text-status-success-fg' },
  degraded: { label: 'Degraded', dot: HEALTH_DOT.degraded, chip: 'bg-status-warn-bg text-status-warn-fg' },
  down:     { label: 'Down',     dot: HEALTH_DOT.down, chip: 'bg-status-danger-bg text-status-danger-fg' },
  unknown:  { label: 'Unknown',  dot: HEALTH_DOT.unknown, chip: 'bg-status-neutral-bg text-status-neutral-fg' },
};

export function SystemHealthPage() {
  const { isAdmin } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = (TABS.some(([k]) => k === params.get('tab')) ? params.get('tab') : 'connections') as Tab;

  const [checks, setChecks] = useState<HealthCheck[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openBugs = useOpenBugCount(isAdmin);

  const run = useCallback(async (force: boolean) => {
    setRunning(true);
    setError(null);
    try {
      setChecks(await runHealthChecks(force));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }, []);

  // Load what's stored, then refresh it if it's stale (Phase 1 has no cron).
  useEffect(() => {
    if (!isAdmin || !isSupabaseConfigured()) { setLoading(false); return; }
    let cancelled = false;
    (async () => {
      try {
        const stored = await fetchHealthChecks();
        if (cancelled) return;
        setChecks(stored);
        setLoading(false);
        if (stored.length && isStale(newestCheck(stored))) {
          setRunning(true);
          try { setChecks(await refreshIfStale(stored)); }
          catch (e) { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); }
          finally { if (!cancelled) setRunning(false); }
        }
      } catch (e) {
        if (!cancelled) { setError(e instanceof Error ? e.message : String(e)); setLoading(false); }
      }
    })();
    return () => { cancelled = true; };
  }, [isAdmin]);

  // Pick up runs the sidebar starts while this page is open.
  useEffect(() => {
    const onUpdate = () => { void fetchHealthChecks().then(setChecks).catch(() => {}); };
    window.addEventListener(HEALTH_UPDATED_EVENT, onUpdate);
    return () => window.removeEventListener(HEALTH_UPDATED_EVENT, onUpdate);
  }, []);

  if (!isAdmin) return <Navigate to="/" replace />;

  const go = (next: Tab) => setParams(next === 'connections' ? {} : { tab: next });
  const newest = newestCheck(checks);

  return (
    <div className="px-8 pt-7 pb-10 max-w-[1240px]">
      <PageHeader
        eyebrow="Admin"
        title="System Health"
        subtitle="Live status of every connection Project Tools depends on, plus bug reports from the team."
        actions={
          <button onClick={() => void run(true)} disabled={running} className="btn-secondary text-sm flex items-center gap-2 self-center">
            {running ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
            Run checks now
          </button>
        }
      />

      <div className="flex gap-1 mb-5 border-b border-border">
        {TABS.map(([k, label]) => (
          <button key={k} onClick={() => go(k)}
            className={`px-4 py-2.5 text-[14px] font-medium border-b-2 -mb-px ${tab === k ? 'border-orange text-accent' : 'border-transparent text-fg-2 hover:text-accent'}`}>
            {label}
            {k === 'bugs' && openBugs > 0 && <span className="ml-1.5 text-fg-2 font-normal">· {openBugs} open</span>}
          </button>
        ))}
      </div>

      {error && (
        <div className="mb-4 px-4 py-3 rounded-lg bg-status-danger-bg text-status-danger-fg text-sm">
          Couldn't run the checks: {error}
        </div>
      )}

      {tab === 'connections' && (
        loading
          ? <div className="flex items-center gap-2 text-fg-2 text-sm py-10"><Loader2 size={16} className="animate-spin" /> Loading…</div>
          : <ConnectionsTab checks={checks} newest={newest} running={running} />
      )}
      {tab === 'bugs' && <BugReportsCard />}
      {tab === 'rules' && <RulesTab checks={checks} />}
    </div>
  );
}

// ── Connections ─────────────────────────────────────────────────────────────

function ConnectionsTab({ checks, newest, running }: { checks: HealthCheck[]; newest: Date | null; running: boolean }) {
  const byGroup = useMemo(() => {
    const m = new Map<string, HealthCheck[]>();
    for (const c of checks) {
      if (!c.enabled) continue;
      m.set(c.group_key, [...(m.get(c.group_key) ?? []), c]);
    }
    return m;
  }, [checks]);

  if (!checks.length) {
    return (
      <div className="px-4 py-3 rounded-lg bg-status-warn-bg text-status-warn-fg text-sm">
        No health checks found. The <code className="font-mono">add_system_health.sql</code> migration hasn't been applied yet.
      </div>
    );
  }

  const stale = isStale(newest);
  const groupStatus = HEALTH_GROUPS.map((g) => worstStatus(byGroup.get(g.key) ?? []));
  const down = groupStatus.filter((s) => s === 'down').length;
  const degraded = groupStatus.filter((s) => s === 'degraded').length;
  const unknown = groupStatus.filter((s) => s === 'unknown').length;

  const overall: HealthStatus = down ? 'down' : degraded ? 'degraded' : unknown ? 'unknown' : 'healthy';
  const summary = down || degraded
    ? [down && `${down} connection${down === 1 ? '' : 's'} down`, degraded && `${degraded} degraded`].filter(Boolean).join(' · ')
    : unknown ? `${unknown} connection${unknown === 1 ? '' : 's'} can't be fully checked`
    : 'All systems healthy';
  const Icon = overall === 'healthy' ? CheckCircle2 : overall === 'down' ? XCircle : overall === 'unknown' ? HelpCircle : AlertTriangle;

  return (
    <>
      <div className={`flex items-center gap-3 px-4 py-3 rounded-lg mb-4 text-sm font-medium ${STATUS_META[overall].chip}`}>
        <Icon size={17} />
        <span>{summary}</span>
        <span className="ml-auto font-normal opacity-80">
          {running ? 'Checking…' : newest ? `Checked ${relTime(newest.toISOString())}` : 'Not checked yet'}
          {stale && !running && newest && ' (stale)'}
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {HEALTH_GROUPS.map((g, i) => (
          <ConnectionCard key={g.key} group={g} checks={byGroup.get(g.key) ?? []} status={groupStatus[i]} />
        ))}
      </div>

      <p className="text-xs text-fg-2 mt-4">
        Checks refresh every 10 minutes while an admin has Project Tools open. History, credential expiry dates and alerts come in later phases.
      </p>
    </>
  );
}

function StatusDot({ status, size = 9 }: { status: HealthStatus; size?: number }) {
  return (
    <span
      className="inline-block rounded-full flex-shrink-0"
      style={{ width: size, height: size, background: STATUS_META[status].dot }}
      title={STATUS_META[status].label}
    />
  );
}

function ConnectionCard({ group, checks, status }: { group: HealthGroup; checks: HealthCheck[]; status: HealthStatus }) {
  const [open, setOpen] = useState(status === 'down' || status === 'degraded');
  const headline = checks.find((c) => c.key === group.headline);
  const problems = checks.filter((c) => c.current_status === 'down' || c.current_status === 'degraded');
  const lead = problems[0] ?? headline;

  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden self-start">
      <button onClick={() => setOpen((o) => !o)} className="w-full flex items-start gap-3 px-4 py-3.5 text-left hover:bg-surface/60">
        <span className="mt-1.5"><StatusDot status={status} size={10} /></span>
        <span className="flex-1 min-w-0">
          <span className="flex items-center gap-2">
            <span className="text-[15px] font-semibold text-accent">{group.label}</span>
            <span className={`text-[11px] font-semibold px-1.5 py-0.5 rounded ${STATUS_META[status].chip}`}>{STATUS_META[status].label}</span>
          </span>
          <span className="block text-[13px] text-fg-2 mt-0.5 truncate">
            {lead ? `${lead.label}: ${lead.current_display ?? '—'}` : 'No checks'}
          </span>
        </span>
        {open ? <ChevronDown size={16} className="text-fg-2 mt-1" /> : <ChevronRight size={16} className="text-fg-2 mt-1" />}
      </button>

      {open && (
        <div className="border-t border-border">
          {checks.map((c) => <CheckRowView key={c.key} check={c} />)}
          {group.links.length > 0 && (
            <div className="flex flex-wrap gap-3 px-4 py-2.5 border-t border-border text-[12px]">
              {group.links.map((l) => l.external
                ? <a key={l.label} href={l.href} target="_blank" rel="noreferrer" className="text-fg-2 hover:text-accent inline-flex items-center gap-1">{l.label} <ExternalLink size={11} /></a>
                : <Link key={l.label} to={l.href} className="text-fg-2 hover:text-accent">{l.label}</Link>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CheckRowView({ check }: { check: HealthCheck }) {
  const d = check.current_detail ?? {};
  const extra = (['error', 'last_error', 'response'] as const).map((k) => d[k]).find((v) => typeof v === 'string') as string | undefined;
  const lastFailure = d.last_failure ? JSON.stringify(d.last_failure).slice(0, 300) : undefined;
  const connections = Array.isArray(d.connections) ? (d.connections as { connection: string; status: string | null; at: string | null; error: string | null }[]) : [];

  return (
    <div className="px-4 py-2.5 border-b border-border last:border-b-0">
      <div className="flex items-center gap-2.5">
        <StatusDot status={check.current_status} size={7} />
        <span className="text-[13px] text-accent flex-1 min-w-0 truncate">{check.label}</span>
        <span className="text-[13px] text-fg-2 text-right">{check.current_display ?? '—'}</span>
      </div>
      {connections.length > 0 && (
        <div className="ml-[17px] mt-1 text-[12px] text-fg-2">
          {connections.map((c) => (
            <div key={c.connection}>{c.connection}: {c.status ?? 'no runs'}{c.at ? ` · ${relTime(c.at)}` : ''}{c.error ? ` · ${c.error}` : ''}</div>
          ))}
        </div>
      )}
      {(extra || lastFailure) && (
        <div className="ml-[17px] mt-1 text-[12px] text-status-danger-fg break-words">{extra ?? lastFailure}</div>
      )}
      {check.current_status !== 'healthy' && check.current_status !== 'unknown' && (
        <div className="ml-[17px] mt-0.5 text-[11px] text-fg-2">
          {STATUS_META[check.current_status].label} since {relTime(check.status_since)}
        </div>
      )}
    </div>
  );
}

// ── Alert rules (read-only in Phase 1) ──────────────────────────────────────

function RulesTab({ checks }: { checks: HealthCheck[] }) {
  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden">
      <div className="px-5 py-3.5 border-b border-border text-sm text-fg-2">
        The thresholds each check is graded against. Editing them, and Teams alerts when a check goes bad, come in Phase 3.
      </div>
      <table className="w-full text-[13px]">
        <thead>
          <tr className="text-left text-fg-2 border-b border-border">
            <th className="px-5 py-2 font-medium">Connection</th>
            <th className="px-3 py-2 font-medium">Check</th>
            <th className="px-3 py-2 font-medium">Rule</th>
            <th className="px-5 py-2 font-medium text-right">Now</th>
          </tr>
        </thead>
        <tbody>
          {HEALTH_GROUPS.flatMap((g) => checks.filter((c) => c.group_key === g.key).map((c, i) => (
            <tr key={c.key} className="border-b border-border last:border-b-0">
              <td className="px-5 py-2 text-fg-2">{i === 0 ? g.label : ''}</td>
              <td className="px-3 py-2 text-accent">{c.label}</td>
              <td className="px-3 py-2 text-fg-2">{thresholdText(c)}</td>
              <td className="px-5 py-2 text-right"><StatusDot status={c.current_status} /></td>
            </tr>
          )))}
        </tbody>
      </table>
    </div>
  );
}
