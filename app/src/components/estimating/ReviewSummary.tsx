// Review chip in the estimate header: how many things fail auto-review and how
// many need manager approval, with a list that jumps to the right tab.
import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, UserCheck } from 'lucide-react';
import { reviewEstimate, type ReviewItem, type ReviewTab } from '../../lib/estimating/review';
import { locationPath } from '../../lib/estimating/tree';
import { useEstimate } from './useEstimate';

export function ReviewSummary({ onOpenTab }: { onOpenTab: (tab: ReviewTab) => void }) {
  const { estimate, data } = useEstimate();
  const [open, setOpen] = useState(false);
  const flags = useMemo(() => {
    const byId = new Map(data.locations.map((l) => [l.id, l]));
    const labor = new Map<string, number>();
    for (const l of data.labor) labor.set(l.itemId, (labor.get(l.itemId) ?? 0) + 1);
    const items: ReviewItem[] = data.items.map((i) => {
      const loc = byId.get(i.locationId);
      return { ...i, locationName: loc ? locationPath(loc, byId) : '' };
    });
    return reviewEstimate(items, labor, estimate.rates);
  }, [data, estimate.rates]);
  const fix = flags.filter((f) => f.level === 'fix');
  const approve = flags.filter((f) => f.level === 'approve');

  return (
    <div className="relative">
      <button onClick={() => setOpen((o) => !o)}
        className={`flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full border ${
          fix.length ? 'border-status-danger-fg/40 text-status-danger-fg bg-status-danger-bg'
            : approve.length ? 'border-amber-400 text-amber-800 bg-amber-50' : 'border-status-success-fg/40 text-status-success-fg bg-status-success-bg'}`}>
        {fix.length ? <AlertTriangle size={12} /> : approve.length ? <UserCheck size={12} /> : <CheckCircle2 size={12} />}
        {fix.length || approve.length
          ? [fix.length ? `${fix.length} to fix` : '', approve.length ? `${approve.length} need approval` : ''].filter(Boolean).join(' · ')
          : 'Passes auto-review'}
        <ChevronDown size={12} />
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-[440px] max-h-[60vh] overflow-auto bg-surface-2 border border-border rounded-lg shadow-xl p-2 text-xs">
          {[['Fails auto-review', fix], ['Needs manager approval', approve]].map(([title, list]) => (list as typeof flags).length > 0 && (
            <div key={title as string} className="mb-2">
              <div className="px-2 py-1 text-[10px] uppercase tracking-wide text-fg-3 font-semibold">{title as string}</div>
              {(list as typeof flags).map((f, i) => (
                <button key={i} className="w-full text-left px-2 py-1 rounded hover:bg-surface" onClick={() => { onOpenTab(f.tab); setOpen(false); }}>
                  <span className={`font-medium ${f.level === 'fix' ? 'text-status-danger-fg' : 'text-amber-800'}`}>{f.label}</span>
                  <span className="text-fg-2"> · {f.detail}</span>
                </button>
              ))}
            </div>
          ))}
          {flags.length === 0 && <div className="px-2 py-2 text-fg-2">Nothing to fix and nothing needing approval.</div>}
          <div className="px-2 pt-1 border-t border-border text-[10px] text-fg-3">Manager approvals are recorded in the review flow (coming in a later phase).</div>
        </div>
      )}
    </div>
  );
}
