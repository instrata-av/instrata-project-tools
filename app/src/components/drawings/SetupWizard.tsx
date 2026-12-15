// Setup wizard (round 3, spec §7.0): Locations → BoM → Misc → Verify / Generate.
// A new set opens here (status 'setup'); after Generate the Setup button
// reopens it to map new D-Tools locations and lines (Generate only adds).
// Every step reads the live D-Tools project through the drawing-scrub
// function's preview (GET-only to D-Tools).
import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, RefreshCw, Loader2, X } from 'lucide-react';
import { previewScrub, type ScrubResult } from '../../lib/drawingScrub';
import { useDrawings } from './useDrawingSet';
import { SetupLocationsStep } from './SetupLocationsStep';
import { SetupMiscStep } from './SetupMiscStep';
import { openMisc } from './setupPlan';
import { SetupGenerateStep } from './SetupGenerateStep';
import { BomLinesModal } from './BomLinesModal';

const STEPS = ['Locations', 'BoM', 'Misc', 'Verify & Generate'] as const;

export function SetupWizard({ onDone, onClose }: { onDone: () => void; onClose?: () => void }) {
  const { projectId, set, data, perms, patchSet, dtoolsLinked } = useDrawings();
  const ro = !perms.canEdit;
  const [step, setStepState] = useState(() => Math.min(4, Math.max(1, set.setup?.step ?? 1)));
  // D-Tools is read again on entering each step (step 1's mapping changes what
  // the later steps see: folded and excluded locations) and on Refresh. The last
  // result stays on screen while the next read runs.
  const [nonce, setNonce] = useState(0);
  const [result, setResult] = useState<{ nonce: number; preview: ScrubResult | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!dtoolsLinked) return;
    let live = true;
    previewScrub(projectId, set.id)
      .then((r) => { if (live) setResult({ nonce, preview: r, error: null }); })
      .catch((e) => { if (live) setResult((prev) => ({ nonce, preview: prev?.preview ?? null, error: e instanceof Error ? e.message : String(e) })); });
    return () => { live = false; };
  }, [nonce, projectId, set.id, dtoolsLinked]);
  const preview = result?.preview ?? null;
  const error = result?.error ?? null;
  const loading = dtoolsLinked && result?.nonce !== nonce;
  const refresh = () => setNonce((n) => n + 1);

  const go = (n: number) => {
    setStepState(n);
    refresh();
    if (!ro) void patchSet({ setup: { ...(set.setup ?? {}), step: n } });
  };

  const pendingLocations = data.locationMap.filter((r) => r.status === 'pending').length;
  const anyVerified = data.locationMap.some((r) => r.status === 'verified') || data.typicals.length > 0;
  const openMiscCount = openMisc(preview, set.setup?.misc).length;
  const blocker =
    step === 1 ? (!data.locationMap.length && !data.typicals.length ? 'Waiting for D-Tools locations.'
      : pendingLocations ? `✓ or ✗ the ${pendingLocations} location${pendingLocations === 1 ? '' : 's'} still to verify.`
      : !anyVerified ? 'Verify at least one location.' : null)
    : step === 3 ? (loading && !preview ? 'Reading D-Tools…' : openMiscCount ? `✓ or ✗ the ${openMiscCount} misc line${openMiscCount === 1 ? '' : 's'} still open.` : null)
    : null;

  return (
    <div className="space-y-4">
      {/* Stepper */}
      <div className="flex flex-wrap items-center gap-2 bg-surface-2 border border-border rounded-xl px-4 py-3">
        <div className="mr-2">
          <div className="text-sm font-semibold text-accent">Set up {set.name}</div>
          <div className="text-[11px] text-fg-3">{set.generatedAt ? `Last generated ${new Date(set.generatedAt).toLocaleString()}. Generate again only adds.` : 'Nothing is placed until Generate.'}</div>
        </div>
        <ol className="flex flex-wrap items-center gap-1 m-0 p-0 list-none">
          {STEPS.map((label, i) => {
            const n = i + 1;
            const state = n < step ? 'done' : n === step ? 'current' : 'next';
            return (
              <li key={label} className="flex items-center gap-1">
                {i > 0 && <span className="w-4 h-px bg-border" />}
                <button onClick={() => n < step && go(n)} disabled={n >= step}
                  className={`flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full border ${
                    state === 'current' ? 'border-orange text-accent font-semibold bg-surface'
                      : state === 'done' ? 'border-status-success-fg/40 text-status-success-fg hover:bg-status-success-bg' : 'border-border text-fg-3'}`}>
                  <span className="tabular-nums">{state === 'done' ? <Check size={11} /> : n}</span> {label}
                </button>
              </li>
            );
          })}
        </ol>
        <div className="ml-auto flex items-center gap-2">
          <button className="btn-secondary text-xs py-1.5 px-3" onClick={refresh} disabled={loading || !dtoolsLinked} title="Re-read D-Tools">
            {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />} Refresh
          </button>
          {onClose && <button className="btn-secondary text-xs py-1.5 px-3" onClick={onClose} title="Back to the log without generating"><X size={12} /> Close</button>}
        </div>
      </div>

      {!dtoolsLinked && <p className="text-sm text-fg-2">This project isn't linked to D-Tools yet. Link and sync it from the project overview, then come back.</p>}
      {error && <p className="text-sm text-status-danger-fg m-0">{error}</p>}

      {step === 1 && <SetupLocationsStep preview={preview} loading={loading} />}
      {step === 2 && <BomLinesModal embedded preview={preview} loading={loading} error={error} onRefresh={refresh} />}
      {step === 3 && <SetupMiscStep preview={preview} loading={loading} />}
      {step === 4 && <SetupGenerateStep preview={preview} loading={loading} onGenerated={onDone} />}

      {/* Back / Next */}
      <div className="flex items-center gap-3 pt-1">
        {step > 1 && <button className="btn-secondary text-sm" onClick={() => go(step - 1)}><ArrowLeft size={14} /> Back</button>}
        <div className="flex-1" />
        {blocker && <span className="text-xs text-fg-3">{blocker}</span>}
        {step < 4 && <button className="btn-primary text-sm disabled:opacity-50" disabled={!!blocker} onClick={() => go(step + 1)}>Next <ArrowRight size={14} /></button>}
      </div>
    </div>
  );
}
