// System Health — admin-only page: connection status cards, bug reports, and the
// alert rules (thresholds). Spec: Product Spec/system-health-spec.md.
// Tabs: ?tab=connections (default) | bugs | rules.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, ExternalLink, HelpCircle, KeyRound, Loader2, RefreshCw, XCircle } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { PageHeader } from '../components/ui';
import { BugReportsCard } from '../components/BugReportsCard';
import { isSupabaseConfigured } from '../lib/supabase';
import {
  HEALTH_DOT, HEALTH_GROUPS, HEALTH_UPDATED_EVENT, fetchCredentials, fetchHealthChecks, fetchHourlyHistory, isStale, last24HoursFromNow,
  newestCheck, relTime, runHealthChecks, saveCredentialExpiry, thresholdText, useOpenBugCount, worstStatus,
  type CredentialExpiry, type HealthCheck, type HealthGroup, type HealthStatus, type HourlyHistory,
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
  const [history, setHistory] = useState<HourlyHistory>(new Map());
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openBugs = useOpenBugCount(isAdmin);

  const run = useCallback(async (force: boolean) => {
    setRunning(true);
    setError(null);
    try {
      setChecks(await runHealthChecks(force));
      setHistory(await fetchHourlyHistory().catch(() => new Map()));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }, []);

  // Load what's stored; pg_cron keeps it fresh. Re-read every minute while open.
  useEffect(() => {
    if (!isAdmin || !isSupabaseConfigured()) return;
    let cancelled = false;
    const load = async () => {
      try {
        const [stored, hist] = await Promise.all([fetchHealthChecks(), fetchHourlyHistory().catch(() => new Map() as HourlyHistory)]);
        if (cancelled) return;
        setChecks(stored);
        setHistory(hist);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    const interval = window.setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    window.addEventListener(HEALTH_UPDATED_EVENT, load);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener(HEALTH_UPDATED_EVENT, load);
    };
  }, [isAdmin]);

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
          : <ConnectionsTab checks={checks} history={history} newest={newest} running={running} onChanged={() => void run(false)} />
      )}
      {tab === 'bugs' && <BugReportsCard />}
      {tab === 'rules' && <RulesTab checks={checks} />}
    </div>
  );
}

// ── Connections ─────────────────────────────────────────────────────────────

function ConnectionsTab({ checks, history, newest, running, onChanged }: {
  checks: HealthCheck[]; history: HourlyHistory; newest: Date | null; running: boolean; onChanged: () => void;
}) {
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
  const creds = byGroup.get('credentials') ?? [];
  const credsDue = creds.filter((c) => c.current_status === 'down' || c.current_status === 'degraded').length;

  const connOverall: HealthStatus = down ? 'down' : degraded ? 'degraded' : unknown ? 'unknown' : 'healthy';
  const credOverall = worstStatus(creds);
  const overall: HealthStatus = [connOverall, credOverall].includes('down') ? 'down'
    : [connOverall, credOverall].includes('degraded') ? 'degraded'
    : connOverall === 'unknown' ? 'unknown' : 'healthy';
  const summary = [
    down && `${down} connection${down === 1 ? '' : 's'} down`,
    degraded && `${degraded} degraded`,
    !down && !degraded && unknown && `${unknown} connection${unknown === 1 ? '' : 's'} can't be fully checked`,
    credsDue && `${credsDue} credential${credsDue === 1 ? '' : 's'} expiring`,
  ].filter(Boolean).join(' · ') || 'All systems healthy';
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

      {stale && !running && (
        <div className="flex items-start gap-2.5 px-4 py-3 rounded-lg mb-4 text-sm bg-status-warn-bg text-status-warn-fg">
          <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
          <span>
            {newest ? `No automatic check since ${relTime(newest.toISOString())}.` : 'No checks have run yet.'}{' '}
            The checks should run every 5 minutes. Check that the <code className="font-mono">system-health-tick</code> cron job is
            running and the Vault secret <code className="font-mono">system_health_function_url</code> exists.
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {HEALTH_GROUPS.map((g, i) => (
          <ConnectionCard key={g.key} group={g} checks={byGroup.get(g.key) ?? []} status={groupStatus[i]} hours={history.get(g.key)} />
        ))}
      </div>

      <CredentialsCard checks={creds} onChanged={onChanged} />

      <p className="text-xs text-fg-2 mt-4">
        Checks run every 5 minutes. Each bar is one hour, colored by the worst result that hour. Alerts come in Phase 3.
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

function HourStrip({ hours }: { hours: Map<string, HealthStatus> | undefined }) {
  const slots = last24HoursFromNow();
  return (
    <div className="flex gap-[2px] mt-2" aria-label="Last 24 hours">
      {slots.map((h) => {
        const s = hours?.get(h);
        const label = `${new Date(h).toLocaleTimeString('en-US', { hour: 'numeric' })}: ${s ? STATUS_META[s].label : 'no data'}`;
        return (
          <span
            key={h}
            title={label}
            className="flex-1 h-3 rounded-[2px]"
            style={s ? { background: STATUS_META[s].dot, opacity: s === 'healthy' ? 0.55 : 1 } : { border: '1px solid var(--color-border)' }}
          />
        );
      })}
    </div>
  );
}

function ConnectionCard({ group, checks, status, hours }: {
  group: HealthGroup; checks: HealthCheck[]; status: HealthStatus; hours: Map<string, HealthStatus> | undefined;
}) {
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
          <HourStrip hours={hours} />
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

// ── Credentials ─────────────────────────────────────────────────────────────

function CredentialsCard({ checks, onChanged }: { checks: HealthCheck[]; onChanged: () => void }) {
  const { user } = useAuth();
  const [rows, setRows] = useState<CredentialExpiry[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [draftNoExpiry, setDraftNoExpiry] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchCredentials()
      .then((r) => { if (!cancelled) setRows(r); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, []);

  const save = async (key: string) => {
    setSaving(true);
    setError(null);
    try {
      await saveCredentialExpiry(key, !draftNoExpiry, draft || null, user?.id ?? null);
      setRows(await fetchCredentials());
      setEditing(null);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  if (!rows.length && !error) return null;
  const status = worstStatus(checks);

  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden mt-3">
      <div className="flex items-center gap-3 px-4 py-3.5 border-b border-border">
        <KeyRound size={16} className="text-fg-2" />
        <span className="text-[15px] font-semibold text-accent">Credentials and expiries</span>
        <span className={`text-[11px] font-semibold px-1.5 py-0.5 rounded ${STATUS_META[status].chip}`}>{STATUS_META[status].label}</span>
        <span className="ml-auto text-[12px] text-fg-2">Dates are entered by hand; secret values are never stored here.</span>
      </div>
      {error && <div className="px-4 py-2 text-[13px] text-status-danger-fg">{error}</div>}
      {rows.map((r) => {
        const check = checks.find((c) => c.key === `cred.${r.key}`);
        const s = check?.current_status ?? 'unknown';
        return (
          <div key={r.key} className="px-4 py-2.5 border-b border-border last:border-b-0">
            <div className="flex items-center gap-2.5">
              <StatusDot status={s} size={7} />
              <span className="text-[13px] text-accent">{r.label}</span>
              <span className="text-[12px] text-fg-2">· {r.used_by}</span>
              <span className="ml-auto text-[13px] text-fg-2">{check?.current_display ?? '—'}</span>
              {editing !== r.key && (
                <button
                  onClick={() => { setEditing(r.key); setDraft(r.expires_at ?? ''); setDraftNoExpiry(!r.expires); }}
                  className="text-[12px] text-fg-2 hover:text-accent underline underline-offset-2"
                >
                  {!r.expires ? 'Edit' : r.expires_at ? 'Change date' : 'Set date'}
                </button>
              )}
            </div>
            {editing === r.key && (
              <div className="ml-[17px] mt-2 flex items-center gap-2">
                <label htmlFor={`exp-${r.key}`} className={`text-[12px] ${draftNoExpiry ? 'text-fg-2/50' : 'text-fg-2'}`}>Expires on</label>
                <input
                  id={`exp-${r.key}`}
                  type="date"
                  value={draft}
                  disabled={draftNoExpiry}
                  onChange={(e) => setDraft(e.target.value)}
                  className="input text-[13px] py-1 w-auto disabled:opacity-50"
                />
                <label className="flex items-center gap-1.5 text-[12px] text-fg-2 ml-1">
                  <input type="checkbox" checked={draftNoExpiry} onChange={(e) => setDraftNoExpiry(e.target.checked)} />
                  Doesn't expire
                </label>
                <button onClick={() => void save(r.key)} disabled={saving} className="btn-primary text-[12px] py-1 px-2.5">
                  {saving ? 'Saving…' : 'Save'}
                </button>
                <button onClick={() => setEditing(null)} className="btn-secondary text-[12px] py-1 px-2.5">Cancel</button>
              </div>
            )}
            {r.notes && <div className="ml-[17px] mt-1 text-[12px] text-fg-2">{r.notes}</div>}
          </div>
        );
      })}
    </div>
  );
}

// ── Alert rules (read-only except credential windows) ──────────────────────────────────────

function RulesTab({ checks }: { checks: HealthCheck[] }) {
  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden">
      <div className="px-5 py-3.5 border-b border-border text-sm text-fg-2">
        The thresholds each check is graded against. Credential warning windows are set per credential; editing the rest, and Teams alerts when a check goes bad, come in Phase 3.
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
          {[...HEALTH_GROUPS, { key: 'credentials', label: 'Credentials' }].flatMap((g) => checks.filter((c) => c.group_key === g.key).map((c, i) => (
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
