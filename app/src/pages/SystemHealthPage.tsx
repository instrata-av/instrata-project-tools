// System Health — admin-only page: connection status cards, bug reports, and the
// alert rules (thresholds). Spec: Product Spec/system-health-spec.md.
// Tabs: ?tab=connections (default) | bugs | rules.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, Bell, CheckCircle2, ChevronDown, ChevronRight, ExternalLink, HelpCircle, KeyRound, Loader2, RefreshCw, Send, XCircle } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { PageHeader } from '../components/ui';
import { BugReportsCard } from '../components/BugReportsCard';
import { isSupabaseConfigured } from '../lib/supabase';
import {
  HEALTH_DOT, HEALTH_GROUPS, HEALTH_UPDATED_EVENT, acknowledgeAlert, fetchCredentials, fetchHealthChecks, fetchHealthSettings,
  fetchHourlyHistory, fetchMyAlertPref, fetchRecentAlerts, fetchTeamsConfigured, hasFixedRule, isStale, last24HoursFromNow,
  newestCheck, relTime, runHealthChecks, saveCheckRule, saveCredentialExpiry, saveHealthSettings, saveMyAlertPref, sendTestAlert,
  thresholdText, useOpenBugCount, worstStatus,
  type CredentialExpiry, type HealthAlert, type HealthCheck, type HealthGroup, type HealthSettings, type HealthStatus, type HourlyHistory,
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
      {tab === 'rules' && <RulesTab checks={checks} onSaved={() => void fetchHealthChecks().then(setChecks).catch(() => {})} />}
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

      <AlertsList checks={checks} refreshKey={newest?.getTime() ?? 0} />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {HEALTH_GROUPS.map((g, i) => (
          <ConnectionCard key={g.key} group={g} checks={byGroup.get(g.key) ?? []} status={groupStatus[i]} hours={history.get(g.key)} />
        ))}
      </div>

      <CredentialsCard checks={creds} onChanged={onChanged} />

      <p className="text-xs text-fg-2 mt-4">
        Checks run every 5 minutes. Each bar is one hour, colored by the worst result that hour. Alert settings are on the Alert rules tab.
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

// ── Alert rules ─────────────────────────────────────────────────────────────

function RulesTab({ checks, onSaved }: { checks: HealthCheck[]; onSaved: () => void }) {
  return (
    <>
      <AlertSettingsCard />
      <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden mt-4">
        <div className="px-5 py-3.5 border-b border-border text-sm text-fg-2">
          What each check is graded against, and whether it alerts. Pass/fail checks have fixed rules; credential warning
          windows are set on the credential itself.
        </div>
        <table className="w-full text-[13px]">
          <thead>
            <tr className="text-left text-fg-2 border-b border-border">
              <th className="px-5 py-2 font-medium">Connection</th>
              <th className="px-3 py-2 font-medium">Check</th>
              <th className="px-3 py-2 font-medium">Rule</th>
              <th className="px-3 py-2 font-medium text-center">Alerts</th>
              <th className="px-3 py-2 font-medium text-center">On</th>
              <th className="px-5 py-2 font-medium text-right">Now</th>
            </tr>
          </thead>
          <tbody>
            {[...HEALTH_GROUPS, { key: 'credentials', label: 'Credentials' }].flatMap((g) => checks.filter((c) => c.group_key === g.key).map((c, i) => (
              <RuleRow key={c.key} check={c} groupLabel={i === 0 ? g.label : ''} onSaved={onSaved} />
            )))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function RuleRow({ check, groupLabel, onSaved }: { check: HealthCheck; groupLabel: string; onSaved: () => void }) {
  const editable = !hasFixedRule(check.key) && check.group_key !== 'credentials';
  const [editing, setEditing] = useState(false);
  const [warn, setWarn] = useState('');
  const [crit, setCrit] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const patch = async (p: Parameters<typeof saveCheckRule>[1]) => {
    setBusy(true);
    setError(null);
    try { await saveCheckRule(check.key, p); onSaved(); setEditing(false); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const saveThresholds = () => {
    const w = warn.trim() === '' ? null : Number(warn);
    const c = crit.trim() === '' ? null : Number(crit);
    if ((w !== null && !Number.isFinite(w)) || (c !== null && !Number.isFinite(c))) { setError('Enter numbers, or leave blank'); return; }
    if (w !== null && c !== null && w > c) { setError('Degraded must be at or below Down'); return; }
    void patch({ warn_threshold: w, crit_threshold: c });
  };

  const u = check.unit ? ` ${check.unit}` : '';
  return (
    <tr className="border-b border-border last:border-b-0 align-top">
      <td className="px-5 py-2 text-fg-2">{groupLabel}</td>
      <td className="px-3 py-2 text-accent">{check.label}</td>
      <td className="px-3 py-2 text-fg-2">
        {editing ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <label htmlFor={`w-${check.key}`}>Degraded at</label>
            <input id={`w-${check.key}`} value={warn} onChange={(e) => setWarn(e.target.value)} inputMode="decimal" className="input text-[13px] py-0.5 w-20" />
            <label htmlFor={`c-${check.key}`}>{u ? `${u.trim()}, down at` : 'down at'}</label>
            <input id={`c-${check.key}`} value={crit} onChange={(e) => setCrit(e.target.value)} inputMode="decimal" className="input text-[13px] py-0.5 w-20" />
            <span>{u.trim()}</span>
            <button onClick={saveThresholds} disabled={busy} className="btn-primary text-[12px] py-0.5 px-2">Save</button>
            <button onClick={() => { setEditing(false); setError(null); }} className="btn-secondary text-[12px] py-0.5 px-2">Cancel</button>
          </div>
        ) : (
          <span>
            {thresholdText(check)}
            {editable && (
              <button
                onClick={() => { setWarn(check.warn_threshold?.toString() ?? ''); setCrit(check.crit_threshold?.toString() ?? ''); setEditing(true); }}
                className="ml-2 text-[12px] underline underline-offset-2 hover:text-accent"
              >
                Edit
              </button>
            )}
          </span>
        )}
        {error && <div className="text-status-danger-fg text-[12px] mt-1" aria-live="polite">{error}</div>}
      </td>
      <td className="px-3 py-2 text-center">
        <input type="checkbox" aria-label={`Alert on ${check.label}`} checked={check.notify} disabled={busy}
          onChange={(e) => void patch({ notify: e.target.checked })} />
      </td>
      <td className="px-3 py-2 text-center">
        <input type="checkbox" aria-label={`Run ${check.label}`} checked={check.enabled} disabled={busy}
          onChange={(e) => void patch({ enabled: e.target.checked })} />
      </td>
      <td className="px-5 py-2 text-right"><StatusDot status={check.current_status} /></td>
    </tr>
  );
}

function AlertSettingsCard() {
  const { user } = useAuth();
  const [settings, setSettings] = useState<HealthSettings | null>(null);
  const [teamsReady, setTeamsReady] = useState<boolean | null>(null);
  const [mine, setMine] = useState(false);
  const [draft, setDraft] = useState<HealthSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void Promise.all([fetchHealthSettings(), fetchTeamsConfigured(), fetchMyAlertPref(user.id)])
      .then(([s, t, m]) => { if (!cancelled) { setSettings(s); setDraft(s); setTeamsReady(t); setMine(m); } })
      .catch((e) => { if (!cancelled) setMessage({ tone: 'error', text: e instanceof Error ? e.message : String(e) }); });
    return () => { cancelled = true; };
  }, [user]);

  if (!settings || !draft) {
    return message ? <div className="px-4 py-3 rounded-lg bg-status-danger-bg text-status-danger-fg text-sm">{message.text}</div> : null;
  }

  const dirty = JSON.stringify(settings) !== JSON.stringify(draft);
  const set = <K extends keyof HealthSettings>(k: K, v: HealthSettings[K]) => setDraft({ ...draft, [k]: v });
  const hhmm = (t: string) => t.slice(0, 5);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const { alert_after_runs, resolve_after_runs, reminder_hours, quiet_enabled, quiet_start, quiet_end, teams_enabled } = draft;
      await saveHealthSettings({ alert_after_runs, resolve_after_runs, reminder_hours, quiet_enabled, quiet_start, quiet_end, teams_enabled }, user?.id ?? null);
      setSettings(draft);
      setMessage({ tone: 'ok', text: 'Saved.' });
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const toggleMine = async (v: boolean) => {
    if (!user) return;
    setMine(v);
    try { await saveMyAlertPref(user.id, v); }
    catch (e) { setMine(!v); setMessage({ tone: 'error', text: e instanceof Error ? e.message : String(e) }); }
  };

  const test = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await sendTestAlert();
      const teams = r.teams === 'sent' ? 'Teams: sent' : r.teams === 'not configured' ? 'Teams: not set up yet' : `Teams: ${r.teams}`;
      setMessage({ tone: r.teams.startsWith('error') ? 'error' : 'ok', text: `${teams}. Bell: ${r.inApp ? 'sent to you' : 'not sent'}.` });
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const num = (k: 'alert_after_runs' | 'resolve_after_runs' | 'reminder_hours', min: number, max: number) => (
    <input
      id={`set-${k}`}
      type="number"
      min={min}
      max={max}
      step={1}
      value={draft[k]}
      onChange={(e) => set(k, Math.max(min, Math.min(max, Math.round(Number(e.target.value) || min))))}
      className="input text-[13px] py-0.5 w-16"
    />
  );

  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden">
      <div className="flex items-center gap-3 px-5 py-3.5 border-b border-border">
        <Bell size={16} className="text-fg-2" />
        <span className="text-[15px] font-semibold text-accent">Alerts</span>
        <span className="ml-auto flex items-center gap-2">
          <button onClick={() => void test()} disabled={busy} className="btn-secondary text-[12px] py-1 px-2.5 flex items-center gap-1.5">
            <Send size={13} /> Send test alert
          </button>
          <button onClick={() => void save()} disabled={busy || !dirty} className="btn-primary text-[12px] py-1 px-2.5 disabled:opacity-50">
            Save
          </button>
        </span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-3 px-5 py-4 text-[13px] text-fg-2">
        <div className="flex items-center gap-2">
          <input id="set-teams" type="checkbox" checked={draft.teams_enabled} onChange={(e) => set('teams_enabled', e.target.checked)} />
          <label htmlFor="set-teams">Post alerts to Teams</label>
          <span className={`text-[11px] font-semibold px-1.5 py-0.5 rounded ${teamsReady ? STATUS_META.healthy.chip : STATUS_META.unknown.chip}`}>
            {teamsReady ? 'Workflow URL set' : 'Workflow URL not set'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <input id="set-mine" type="checkbox" checked={mine} onChange={(e) => void toggleMine(e.target.checked)} />
          <label htmlFor="set-mine">Send me alerts in the bell</label>
          <span className="text-[11px]">(just you; saves right away)</span>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="set-alert_after_runs">Alert after</label>{num('alert_after_runs', 1, 12)}
          <span>bad runs in a row (runs are 5 min apart)</span>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="set-resolve_after_runs">Resolve after</label>{num('resolve_after_runs', 1, 12)}
          <span>healthy runs in a row</span>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="set-reminder_hours">Remind every</label>{num('reminder_hours', 1, 168)}
          <span>hours until acknowledged (credentials: daily)</span>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <input id="set-quiet" type="checkbox" checked={draft.quiet_enabled} onChange={(e) => set('quiet_enabled', e.target.checked)} />
          <label htmlFor="set-quiet">Hold Degraded alerts from</label>
          <input aria-label="Quiet hours start" type="time" value={hhmm(draft.quiet_start)} disabled={!draft.quiet_enabled}
            onChange={(e) => set('quiet_start', e.target.value)} className="input text-[13px] py-0.5 w-auto disabled:opacity-50" />
          <span>to</span>
          <input aria-label="Quiet hours end" type="time" value={hhmm(draft.quiet_end)} disabled={!draft.quiet_enabled}
            onChange={(e) => set('quiet_end', e.target.value)} className="input text-[13px] py-0.5 w-auto disabled:opacity-50" />
          <span>ET (Down always goes out)</span>
        </div>
      </div>
      {message && (
        <div aria-live="polite" className={`px-5 py-2 border-t border-border text-[13px] ${message.tone === 'ok' ? 'text-status-success-fg' : 'text-status-danger-fg'}`}>
          {message.text}
        </div>
      )}
      {settings.watchdog_notified_at && (
        <div className="px-5 py-2 border-t border-border text-[13px] text-status-danger-fg">
          The watchdog reported the automatic checks stopped ({relTime(settings.watchdog_notified_at)}).
        </div>
      )}
    </div>
  );
}

// ── Open alerts ─────────────────────────────────────────────────────────────

function AlertsList({ checks, refreshKey }: { checks: HealthCheck[]; refreshKey: number }) {
  const { user } = useAuth();
  const [alerts, setAlerts] = useState<HealthAlert[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetchRecentAlerts()
      .then((a) => { if (!cancelled) setAlerts(a); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, [refreshKey, tick]);

  const ack = async (id: string) => {
    try { await acknowledgeAlert(id, user?.id ?? null); setTick((t) => t + 1); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  if (!alerts.length && !error) return null;
  const label = (key: string) => {
    const c = checks.find((x) => x.key === key);
    const g = [...HEALTH_GROUPS, { key: 'credentials', label: 'Credentials' }].find((x) => x.key === c?.group_key);
    return c ? `${g?.label ?? c.group_key}: ${c.label}` : key;
  };

  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden mb-4">
      <div className="px-4 py-3 border-b border-border text-[14px] font-semibold text-accent">Alerts (open, and resolved in the last 24 h)</div>
      {error && <div className="px-4 py-2 text-[13px] text-status-danger-fg">{error}</div>}
      {alerts.map((a) => {
        const status: HealthStatus = a.resolved_at ? 'healthy' : a.severity;
        return (
          <div key={a.id} className="flex items-center gap-2.5 px-4 py-2.5 border-b border-border last:border-b-0 text-[13px]">
            <StatusDot status={status} size={8} />
            <span className="text-accent flex-1 min-w-0 truncate">{label(a.check_key)}</span>
            <span className="text-fg-2 hidden md:inline truncate max-w-[260px]">{a.last_display}</span>
            <span className="text-fg-2 whitespace-nowrap">
              {a.resolved_at
                ? `Resolved ${relTime(a.resolved_at)}`
                : `${STATUS_META[a.severity].label} since ${relTime(a.opened_at)}${a.last_notified_at ? '' : ' · held (quiet hours)'}`}
            </span>
            {!a.resolved_at && (a.acknowledged_at
              ? <span className="text-[12px] text-fg-2 whitespace-nowrap">Acknowledged</span>
              : <button onClick={() => void ack(a.id)} className="btn-secondary text-[12px] py-0.5 px-2">Acknowledge</button>)}
          </div>
        );
      })}
    </div>
  );
}
