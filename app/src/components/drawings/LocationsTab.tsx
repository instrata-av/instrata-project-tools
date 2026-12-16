// Locations tab (spec v0.2 §6.3): the optional one-time mapping of D-Tools
// locations to drawing locations, reused from the v0.1 setup wizard's step 1.
// Its main job in v0.2 is excluding locations that are never drawn (labor,
// technical services); project totals need no mapping.
import { useEffect, useState } from 'react';
import { RefreshCw, Loader2 } from 'lucide-react';
import { previewScrub, type ScrubResult } from '../../lib/drawingScrub';
import { useDrawings } from './useDrawingSet';
import { SetupLocationsStep } from './SetupLocationsStep';

export function LocationsTab() {
  const { projectId, set, dtoolsLinked } = useDrawings();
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
  const loading = dtoolsLinked && result?.nonce !== nonce;

  if (!dtoolsLinked) return <p className="text-sm text-fg-2">This project isn't linked to D-Tools yet. Link and sync it from the project overview.</p>;
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 text-xs text-fg-3">
        <span className="flex-1">Optional. The scrub compares project totals without it; ✗ locations that are never drawn (labor, technical services) to leave their lines out.</span>
        <button className="btn-secondary text-xs py-1.5 px-3" onClick={() => setNonce((n) => n + 1)} disabled={loading}>
          {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />} Refresh
        </button>
      </div>
      {result?.error && <p className="text-sm text-status-danger-fg m-0">{result.error}</p>}
      <SetupLocationsStep preview={result?.preview ?? null} loading={loading} />
    </div>
  );
}
