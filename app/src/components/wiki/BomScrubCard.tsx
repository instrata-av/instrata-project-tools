// BoM Scrub card on the Project Wiki (spec §7.7): the latest scrub run's counts,
// status and date, with a link to the report. Approved scrub changes also land
// in the wiki as decisions (kind deviation_accepted), written by the
// drawing-scrub function, so wiki search finds them.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PencilRuler, ChevronRight } from 'lucide-react';
import { fetchLatestProjectRun, fmtWhen, RUN_STATUS, type ScrubRun } from '../../lib/drawingScrub';

export function BomScrubCard({ projectId }: { projectId: string }) {
  const navigate = useNavigate();
  const [run, setRun] = useState<(ScrubRun & { setName: string }) | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    fetchLatestProjectRun(projectId).then((r) => { if (live) setRun(r); }).catch(() => { if (live) setRun(null); });
    return () => { live = false; };
  }, [projectId]);

  if (run === undefined) return null;
  const open = () => navigate(`/projects/${projectId}/drawings?tab=scrub${run ? `&set=${run.setId}&run=${run.id}` : ''}`);

  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm">
      <div className="px-5 py-3.5 border-b border-border flex items-center justify-between">
        <div className="flex items-center gap-2">
          <PencilRuler size={15} className="text-accent" />
          <h2 className="text-base font-semibold text-accent m-0">BoM Scrub</h2>
        </div>
        <button className="text-xs text-accent hover:underline flex items-center gap-0.5" onClick={open}>
          {run ? 'Open report' : 'Open Drawings'} <ChevronRight size={13} />
        </button>
      </div>
      <div className="px-5 py-3.5">
        {!run ? (
          <p className="text-sm text-fg-3 m-0">No scrub yet. Post-sales generates it from the drawing log.</p>
        ) : (
          <>
            <div className="flex items-center gap-2 text-xs text-fg-2">
              <span>{run.setName} · run {run.runNumber} · {fmtWhen(run.runAt)}</span>
              <span className={`px-2 py-0.5 rounded-full font-semibold ${RUN_STATUS[run.status].cls}`}>{RUN_STATUS[run.status].label}</span>
            </div>
            <div className="grid grid-cols-3 gap-2 mt-2.5">
              <Stat n={run.counts.changed} label="Changed" cls="text-status-warn-fg" />
              <Stat n={run.counts.pending} label="Pending" cls="text-status-info-fg" />
              <Stat n={run.counts.validated} label="Validated" cls="text-status-success-fg" />
            </div>
            {run.counts.discontinuedOpen > 0 && (
              <p className="text-xs text-status-danger-fg mt-2 mb-0">{run.counts.discontinuedOpen} discontinued product{run.counts.discontinuedOpen === 1 ? '' : 's'} to resolve.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Stat({ n, label, cls }: { n: number; label: string; cls: string }) {
  return (
    <div className="bg-surface rounded-lg px-2.5 py-1.5">
      <div className={`text-lg font-bold tabular-nums ${cls}`}>{n}</div>
      <div className="text-[11px] text-fg-2">{label}</div>
    </div>
  );
}
