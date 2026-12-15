// Setup wizard, step 3: Misc (spec §7.0). Each D-Tools misc line (allocation)
// with the location step 1 maps it to. ✓ makes a misc group in that location at
// Generate; ✗ keeps that allocation out of the scrub for that location only.
// Decisions live on the set (dw_sets.setup.misc) until Generate writes them.
import { useMemo, useState } from 'react';
import { Check, X, Loader2, CheckCheck } from 'lucide-react';
import { natSort } from '../../lib/drawings';
import { fmtQty, type MiscAllocation, type ScrubResult } from '../../lib/drawingScrub';
import { useDrawings } from './useDrawingSet';
import { defaultMiscTypical, miscKey } from './setupPlan';

const up = (s: string | null | undefined) => String(s ?? '').trim().toUpperCase();
const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export function SetupMiscStep({ preview, loading }: { preview: ScrubResult | null; loading: boolean }) {
  const { data, perms, set, patchSet } = useDrawings();
  const ro = !perms.canEdit;
  const [busy, setBusy] = useState(false);
  const allocations = useMemo(() => [...(preview?.miscAllocations ?? [])].sort((a, b) => natSort(a.location, b.location)), [preview]);
  const typicals = useMemo(() => [...data.typicals].sort((a, b) => natSort(a.code, b.code)), [data.typicals]);
  const decisions = set.setup?.misc ?? {};

  const decide = async (a: MiscAllocation, status: 'verified' | 'excluded' | null, typicalId?: string | null) => {
    setBusy(true);
    try {
      const misc = { ...(set.setup?.misc ?? {}) };
      if (status === null) delete misc[miscKey(a)];
      else misc[miscKey(a)] = { status, typicalId: typicalId !== undefined ? typicalId : misc[miscKey(a)]?.typicalId ?? defaultMiscTypical(a, data.typicals) };
      await patchSet({ setup: { ...(set.setup ?? {}), misc } });
    } finally { setBusy(false); }
  };

  /** ✓ every open allocation that maps to a location, in one save. */
  const openMapped = allocations.filter((a) => !a.claimedByRefId && !decisions[miscKey(a)] && defaultMiscTypical(a, data.typicals));
  const verifyMapped = async () => {
    setBusy(true);
    try {
      const misc = { ...(set.setup?.misc ?? {}) };
      for (const a of openMapped) misc[miscKey(a)] = { status: 'verified', typicalId: defaultMiscTypical(a, data.typicals) };
      await patchSet({ setup: { ...(set.setup ?? {}), misc } });
    } finally { setBusy(false); }
  };

  if (!preview && loading) return <div className="flex items-center gap-2 text-sm text-fg-2 py-6"><Loader2 size={14} className="animate-spin" /> Reading D-Tools misc lines…</div>;

  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden">
      <div className="flex items-center gap-3 px-4 py-3 border-b border-border">
        <div className="flex-1">
          <h3 className="text-sm font-semibold text-accent m-0">Step 3 · Misc <span className="text-fg-3 font-normal">{allocations.length}</span></h3>
          <p className="text-xs text-fg-3 m-0 mt-0.5">Each D-Tools misc line, mapped to its location. ✓ creates a misc group there at Generate (itemize against the allocation in the log); ✗ leaves it out for that location.</p>
        </div>
        {busy && <Loader2 size={14} className="animate-spin text-fg-3" />}
        {!ro && <button className="btn-secondary text-xs py-1.5 px-3 disabled:opacity-50" disabled={busy || openMapped.length === 0} onClick={verifyMapped}
          title="✓ every misc line that maps to a location"><CheckCheck size={12} /> Verify all mapped {openMapped.length ? `(${openMapped.length})` : ''}</button>}
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-[11px] uppercase tracking-wide text-fg-3 border-b border-border">
            <th className="px-3 py-2 w-20">Verify</th><th className="px-3 py-2">D-Tools location</th><th className="px-3 py-2 w-16 text-right">Qty</th>
            <th className="px-3 py-2 w-28 text-right">Allocation</th><th className="px-3 py-2 w-72">Misc group in</th>
          </tr>
        </thead>
        <tbody>
          {allocations.map((a) => {
            const d = decisions[miscKey(a)];
            const claimed = a.claimedByRefId ? data.refs.find((r) => r.id === a.claimedByRefId) : null;
            const typicalId = d?.typicalId ?? defaultMiscTypical(a, data.typicals);
            return (
              <tr key={miscKey(a)} className={`border-b border-border-soft ${!d && !claimed ? 'bg-status-warn-bg/20' : d?.status === 'excluded' ? 'opacity-60' : ''}`}>
                <td className="px-3 py-1.5">
                  {claimed ? <span className="text-[11px] text-status-success-fg">Done</span> : (
                    <div className="flex items-center gap-1">
                      <button disabled={ro || busy || !typicalId} title={typicalId ? 'Make a misc group here' : 'Pick a location first'}
                        onClick={() => decide(a, d?.status === 'verified' ? null : 'verified')}
                        className={`p-1 rounded border ${d?.status === 'verified' ? 'bg-status-success-bg text-status-success-fg border-status-success-fg/40' : 'border-border text-fg-3 hover:text-status-success-fg'}`}><Check size={14} /></button>
                      <button disabled={ro || busy} title="Leave this allocation out"
                        onClick={() => decide(a, d?.status === 'excluded' ? null : 'excluded')}
                        className={`p-1 rounded border ${d?.status === 'excluded' ? 'bg-status-danger-bg text-status-danger-fg border-status-danger-fg/40' : 'border-border text-fg-3 hover:text-status-danger-fg'}`}><X size={14} /></button>
                    </div>
                  )}
                </td>
                <td className="px-3 py-1.5 text-[13px]">{a.location}<div className="text-[11px] text-fg-3">{a.manufacturer} {a.model}</div></td>
                <td className="px-3 py-1.5 text-right tabular-nums">{fmtQty(a.qty)}</td>
                <td className="px-3 py-1.5 text-right tabular-nums">{usd(a.amount)}</td>
                <td className="px-3 py-1.5">
                  {claimed ? <span className="text-xs text-fg-2">{claimed.description}</span> : (
                    <select className="input-sm text-xs w-full" value={typicalId ?? ''} disabled={ro || busy || d?.status === 'excluded'}
                      onChange={(e) => decide(a, d?.status ?? 'verified', e.target.value || null)}>
                      <option value="">Pick a location…</option>
                      {typicals.map((t) => <option key={t.id} value={t.id}>{t.code} · {t.name}{up(t.dtoolsLocation) === up(a.location) ? ' (mapped)' : ''}</option>)}
                    </select>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {allocations.length === 0 && <p className="text-sm text-fg-3 px-4 py-3 m-0">No misc lines in D-Tools for this project.</p>}
    </div>
  );
}
