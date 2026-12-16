// Pre-sales review (spec §7.5): the Changed lines of the latest sent run, with
// approve / reject / needs info and a note per line. Rejected and needs-info
// lines go back to the post-sales engineer (notification). Approvals also land
// in the project wiki as decisions. Phase 2 moves the action into SI's change
// order; this view then shows the status read back from D-Tools.
import { useEffect, useMemo, useState } from 'react';
import { Check, X, HelpCircle, Loader2 } from 'lucide-react';
import {
  RUN_STATUS, decideScrubLine, fetchDecisions, fetchRunResult, fetchRuns, fmtWhen, withDecisions,
  type Decision, type DecisionRow, type ScrubLine, type ScrubResult, type ScrubRun,
} from '../../lib/drawingScrub';
import { useDrawings } from './useDrawingSet';
import { ScrubReport } from './ScrubReport';

export function PreSalesReviewTab() {
  const { projectId, set, perms, setError } = useDrawings();
  const [runs, setRuns] = useState<ScrubRun[] | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{ runId: string; result: ScrubResult } | null>(null);
  const [decisions, setDecisions] = useState<DecisionRow[]>([]);

  useEffect(() => {
    let live = true;
    Promise.all([fetchRuns(set.id), fetchDecisions(set.id)])
      .then(([r, d]) => {
        if (!live) return;
        const sent = r.filter((x) => x.status !== 'draft');
        setRuns(sent); setDecisions(d);
        setRunId((cur) => (cur && sent.some((x) => x.id === cur) ? cur : sent[0]?.id ?? null));
      })
      .catch((e) => { if (live) { setError(e instanceof Error ? e.message : String(e)); setRuns([]); } });
    return () => { live = false; };
  }, [set.id, setError]);

  useEffect(() => {
    if (!runId) return;
    let live = true;
    fetchRunResult(runId).then((r) => { if (live) setLoaded({ runId, result: r }); }).catch((e) => setError(e instanceof Error ? e.message : String(e)));
    return () => { live = false; };
  }, [runId, setError]);

  const result = loaded && loaded.runId === runId ? loaded.result : null;
  const shown = useMemo(() => (result ? withDecisions(result, decisions) : null), [result, decisions]);
  const run = runs?.find((r) => r.id === runId) ?? null;
  const changed = shown?.lines.filter((l) => l.category === 'changed') ?? [];
  const decided = changed.filter((l) => l.decision && !l.decision.lapsed).length;

  const decide = async (line: ScrubLine, decision: Decision, note: string | null) => {
    if (!runId) return;
    const out = await decideScrubLine(projectId, set.id, runId, line.lineKey, decision, note);
    setRuns((rs) => rs?.map((r) => (r.id === out.run.id ? out.run : r)) ?? rs);
    setDecisions(await fetchDecisions(set.id));
  };

  if (runs === null) return <div className="flex items-center gap-2 text-sm text-fg-2"><Loader2 size={14} className="animate-spin" /> Loading…</div>;
  if (runs.length === 0) {
    return <div className="bg-surface-2 border border-border rounded-xl p-6 text-sm text-fg-2">
      Nothing to review yet. The post-sales engineer sends a scrub run from the Scrub tab when the drawings are ready.
    </div>;
  }

  return (
    <div className="space-y-4">
      <div className="bg-surface-2 border border-border rounded-xl shadow-sm p-4 flex flex-wrap items-center gap-3">
        <select className="input-sm" value={runId ?? ''} onChange={(e) => setRunId(e.target.value)}>
          {runs.map((r) => <option key={r.id} value={r.id}>Run {r.runNumber} · sent {r.sentAt ? fmtWhen(r.sentAt) : ''}</option>)}
        </select>
        {run && <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${RUN_STATUS[run.status].cls}`}>{RUN_STATUS[run.status].label}</span>}
        <span className="text-sm text-fg-2">{decided} of {changed.length} changed line{changed.length === 1 ? '' : 's'} decided</span>
        {!perms.canReview && <span className="ml-auto text-xs text-fg-3">The project's pre-sales engineer or an admin reviews this. You can read it.</span>}
      </div>
      {shown && (
        <ScrubReport result={shown} only="changed"
          renderAction={perms.canReview ? (l) => <DecisionControls key={l.lineKey} line={l} onDecide={decide} /> : undefined} />
      )}
    </div>
  );
}

function DecisionControls({ line, onDecide }: { line: ScrubLine; onDecide: (l: ScrubLine, d: Decision, note: string | null) => Promise<void> }) {
  const [note, setNote] = useState(line.decision?.note ?? '');
  const [busy, setBusy] = useState<Decision | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const current = line.decision && !line.decision.lapsed ? line.decision.decision : null;
  const go = async (d: Decision) => {
    if (d !== 'approved' && !note.trim()) { setErr('Add a note so the engineer knows what to fix.'); return; }
    setBusy(d); setErr(null);
    try { await onDecide(line, d, note.trim() || null); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };
  const btn = (d: Decision, label: string, Icon: typeof Check, on: string) => (
    <button onClick={() => go(d)} disabled={!!busy} title={label}
      className={`flex items-center gap-1 text-[11px] px-2 py-1 rounded border ${current === d ? on : 'border-border text-fg-2 hover:border-accent'}`}>
      {busy === d ? <Loader2 size={11} className="animate-spin" /> : <Icon size={11} />} {label}
    </button>
  );
  return (
    <div className="space-y-1">
      <input className="input-sm w-full text-xs" placeholder="Note (required to reject or ask)" value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex gap-1">
        {btn('approved', 'Approve', Check, 'bg-status-success-bg text-status-success-fg border-transparent')}
        {btn('rejected', 'Reject', X, 'bg-status-danger-bg text-status-danger-fg border-transparent')}
        {btn('needs_info', 'Needs info', HelpCircle, 'bg-status-warn-bg text-status-warn-fg border-transparent')}
      </div>
      {err && <div className="text-[11px] text-status-danger-fg">{err}</div>}
    </div>
  );
}
