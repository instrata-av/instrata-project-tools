// Scrub tab (spec §7.4; v0.2 §7): generate a run from the latest CAD snapshot
// (any time; undrawn D-Tools lines stay Pending until the set is marked
// complete), run history with New / Still open / Resolved per line, line notes
// on Changed and Pending lines (keyed by product), send to pre-sales (blocked
// while discontinued products are open), and the PDF. Nothing is written to D-Tools.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Play, Send, FileDown, Loader2, Eye, ShieldAlert } from 'lucide-react';
import type { SetStatus } from '../../lib/drawings';
import {
  RUN_STATUS, diffRuns, fetchDecisions, fetchRunResult, fetchRuns, fmtWhen, generateScrubRun, previewScrub, sendScrubRun, withDecisions,
  type DecisionRow, type ScrubResult, type ScrubRun,
} from '../../lib/drawingScrub';
import { exportScrubPDF } from '../../utils/exportScrubPDF';
import { NoPresalesDialog } from './NoPresalesDialog';
import { LineNoteControl } from './LineNoteControl';
import { SetCompleteToggle } from './SetCompleteToggle';
import { fetchLineNotes, productKey, type LineNoteRow } from '../../lib/cadSnapshots';
import { useDrawings } from './useDrawingSet';
import { ScrubReport } from './ScrubReport';

export function ScrubTab({ onSetStatus }: { onSetStatus: (s: SetStatus) => void }) {
  const { projectId, set, perms, dtoolsLinked, setError } = useDrawings();
  const [params, setParams] = useSearchParams();
  const [runs, setRuns] = useState<ScrubRun[] | null>(null);
  const [result, setResult] = useState<ScrubResult | null>(null);
  const [prev, setPrev] = useState<ScrubResult | null>(null);
  const [decisions, setDecisions] = useState<DecisionRow[]>([]);
  const [busy, setBusy] = useState<'run' | 'send' | 'pdf' | 'preview' | 'load' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState(false);
  const [askPresales, setAskPresales] = useState(false);
  const [notes, setNotes] = useState<LineNoteRow[]>([]);

  const runId = params.get('run') ?? runs?.[0]?.id ?? null;
  const selected = runs?.find((r) => r.id === runId) ?? null;
  const setRunId = (id: string) => { setPreviewMode(false); setParams((p) => { p.set('run', id); return p; }, { replace: true }); };

  const loadRuns = useCallback(async () => {
    try {
      const [r, d, n] = await Promise.all([fetchRuns(set.id), fetchDecisions(set.id), fetchLineNotes(set.id)]);
      setRuns(r); setDecisions(d); setNotes(n);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); setRuns([]); }
  }, [set.id, setError]);
  useEffect(() => { void loadRuns(); }, [loadRuns]);

  // The selected run's report, and the one before it for New / Still open / Resolved.
  useEffect(() => {
    if (!selected || previewMode) return;
    let live = true;
    setBusy('load');
    const before = runs?.find((r) => r.runNumber === selected.runNumber - 1);
    Promise.all([fetchRunResult(selected.id), before ? fetchRunResult(before.id) : Promise.resolve(null)])
      .then(([cur, p]) => { if (live) { setResult(cur); setPrev(p); } })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => { if (live) setBusy(null); });
    return () => { live = false; };
  }, [selected, runs, previewMode, setError]);

  const shown = useMemo(() => (result ? withDecisions(result, decisions) : null), [result, decisions]);
  // Run 1 has nothing to compare with, so no New / Still open tags.
  const diff = useMemo(() => (shown && !previewMode && prev ? diffRuns(shown, prev) : null), [shown, prev, previewMode]);
  const isLatest = !!selected && runs?.[0]?.id === selected.id;

  const generate = async () => {
    setBusy('run'); setNotice(null);
    try {
      const { run } = await generateScrubRun(projectId, set.id);
      await loadRuns();
      setRunId(run.id);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };

  const preview = async () => {
    setBusy('preview'); setNotice(null);
    try { const r = await previewScrub(projectId, set.id); setPreviewMode(true); setResult(r); setPrev(null); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };

  const send = async (force = false, continueWithoutPresales = false) => {
    if (!selected) return;
    if (!force && !continueWithoutPresales && result?.meta.dtoolsApproved === false && !window.confirm(
      "This D-Tools project isn't marked Approved. Sending only notifies pre-sales (nothing is written to D-Tools), " +
      'but the change order push will be refused until the project is Approved in D-Tools. Send to pre-sales anyway?')) return;
    setBusy('send'); setNotice(null);
    try {
      const out = await sendScrubRun(projectId, set.id, selected.id, { force, continueWithoutPresales });
      if (out.kind === 'warning') {
        if (window.confirm(out.warning)) { setBusy(null); await send(true, continueWithoutPresales); }
        return;
      }
      if (out.kind === 'no_presales') { setAskPresales(true); return; }
      onSetStatus('scrub_sent');
      await loadRuns();
      setNotice(out.noPresales
        ? 'Sent without a reviewer: nobody was notified. It waits on the Pre-sales review tab for an admin to review.'
        : out.notified > 0
          ? `Sent. ${out.notified} ${out.notified === 1 ? 'person was' : 'people were'} notified to review it.`
          : 'Sent. Nobody was notified: the pre-sales engineer is you, or has these notifications turned off.');
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy((b) => (b === 'send' ? null : b)); }
  };

  const pdf = async () => {
    if (!shown) return;
    setBusy('pdf');
    try { await exportScrubPDF(shown, selected && !previewMode ? { runNumber: selected.runNumber, status: selected.status, sentAt: selected.sentAt } : undefined); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };

  const canRun = perms.canEdit || perms.canSend;
  const notesByKey = useMemo(() => new Map(notes.map((n) => [n.lineKey, n])), [notes]);
  const dtoolsProducts = useMemo(() => {
    const seen = new Map<string, string>();
    for (const l of shown?.lines ?? []) if (l.dtoolsQty > 0) seen.set(productKey(l.manufacturer, l.model), `${l.manufacturer} ${l.model}`);
    return [...seen].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [shown]);
  /** A note changed: reload notes and show the live comparison so its effect is visible. */
  const afterNote = async () => {
    try { setNotes(await fetchLineNotes(set.id)); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    await preview();
  };
  const renderNote = shown?.meta.snapshot ? (l: (typeof shown.lines)[number]) => (
    <LineNoteControl key={`${l.lineKey}:${notesByKey.get(productKey(l.manufacturer, l.model))?.updatedAt ?? ''}`}
      setId={set.id} line={l} note={notesByKey.get(productKey(l.manufacturer, l.model))} dtoolsProducts={dtoolsProducts}
      readOnly={!perms.canEdit} onSaved={() => void afterNote()} onError={setError} />
  ) : undefined;
  const discOpen = (result?.counts.discontinuedOpen ?? 0) > 0;

  return (
    <div className="space-y-4">
      <div className="bg-surface-2 border border-border rounded-xl shadow-sm p-4 flex flex-wrap items-center gap-3">
        {canRun && (
          <button className="btn-primary text-sm" onClick={generate} disabled={!!busy || !dtoolsLinked}
            title={dtoolsLinked ? 'Compare the latest drawing snapshot with the live D-Tools project and save a run' : 'Link the project to D-Tools first'}>
            {busy === 'run' ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />} Generate scrub report
          </button>
        )}
        <button className="btn-secondary text-sm" onClick={preview} disabled={!!busy || !dtoolsLinked} title="Compare now without saving a run">
          {busy === 'preview' ? <Loader2 size={14} className="animate-spin" /> : <Eye size={14} />} Live preview
        </button>
        {runs && runs.length > 0 && (
          <select className="input-sm" value={previewMode ? '' : runId ?? ''} onChange={(e) => e.target.value && setRunId(e.target.value)}>
            {previewMode && <option value="">Live preview (not saved)</option>}
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                Run {r.runNumber} · {fmtWhen(r.runAt)} · {RUN_STATUS[r.status].label} · {r.counts.changed} changed, {r.counts.pending} pending
              </option>
            ))}
          </select>
        )}
        {selected && !previewMode && <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${RUN_STATUS[selected.status].cls}`}>{RUN_STATUS[selected.status].label}</span>}
        <div className="ml-auto flex items-center gap-2">
          <SetCompleteToggle onChanged={() => void preview()} />
          {perms.canSend && selected && !previewMode && selected.status === 'draft' && isLatest && (
            <button className="btn-orange text-sm disabled:opacity-50" onClick={() => send(false)} disabled={!!busy || discOpen}
              title={discOpen ? 'Resolve the discontinued products first' : 'Notify pre-sales to review the Changed lines'}>
              {busy === 'send' ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Send to pre-sales
            </button>
          )}
          {shown && (
            <button className="btn-secondary text-sm" onClick={pdf} disabled={!!busy}>
              {busy === 'pdf' ? <Loader2 size={14} className="animate-spin" /> : <FileDown size={14} />} Export PDF
            </button>
          )}
        </div>
      </div>

      {notice && <div className="rounded-lg bg-status-success-bg text-status-success-fg text-sm px-4 py-2.5">{notice}</div>}
      {askPresales && (
        <NoPresalesDialog projectId={projectId}
          onCancel={() => setAskPresales(false)}
          onContinue={() => { setAskPresales(false); void send(true, true); }}
          onAssigned={() => { setAskPresales(false); void send(true); }} />
      )}
      {shown && shown.meta.dtoolsApproved === false && (
        <div className="flex items-start gap-2 rounded-lg border border-status-warn-fg/30 bg-status-warn-bg text-status-warn-fg text-sm px-4 py-2.5">
          <ShieldAlert size={16} className="shrink-0 mt-0.5" />
          <div>
            <strong>D-Tools project “{shown.meta.dtoolsProjectName}” isn't marked Approved</strong>
            {previewMode ? '' : ` (as of run ${selected?.runNumber ?? ''})`}. This scrub writes nothing to D-Tools, but changes can only go back to
            D-Tools as a change order once the project is Approved there. Unapproved projects delete lines immediately, with no change order to review.
            Ask pre-sales to mark it Approved in D-Tools, then generate a new run.
          </div>
        </div>
      )}
      {shown && shown.meta.dtoolsApproved === null && (
        <div className="rounded-lg bg-status-neutral-bg text-status-neutral-fg text-xs px-4 py-2">
          D-Tools didn't report whether this project is Approved. Check it in D-Tools before any change order.
        </div>
      )}
      {!dtoolsLinked && <p className="text-sm text-fg-2">This project isn't linked to D-Tools yet. Link and sync it from the project overview, then generate the scrub.</p>}
      {selected && !previewMode && selected.status === 'draft' && !isLatest && <p className="text-xs text-fg-3">An older draft. Only the latest run can be sent.</p>}
      {selected && !previewMode && selected.status === 'draft' && isLatest && !perms.canSend && (
        <p className="text-xs text-fg-3">The project's post-sales engineer or an admin sends the scrub to pre-sales.</p>
      )}

      {busy === 'load' && !shown && <div className="flex items-center gap-2 text-sm text-fg-2"><Loader2 size={14} className="animate-spin" /> Loading the run…</div>}
      {runs && runs.length === 0 && !previewMode && (
        <div className="bg-surface-2 border border-border rounded-xl p-6 text-sm text-fg-2">
          No scrub runs yet. Take a snapshot of the drawing on the Snapshot tab, then generate a run any time:
          D-Tools lines not on the drawings stay Pending until the set is marked complete.
        </div>
      )}
      {shown && <ScrubReport result={shown} changes={diff?.change} resolved={diff?.resolved} renderNote={renderNote} />}
    </div>
  );
}
