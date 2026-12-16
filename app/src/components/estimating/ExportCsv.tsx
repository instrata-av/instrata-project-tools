// "Export to D-Tools" button: builds the D-Tools import CSV from the estimate
// (lib/estimating/dtoolsCsv.ts) and downloads it. Import it into a blank
// project created from the business unit's template.
import { useMemo, useState } from 'react';
import { Download, FileSpreadsheet, X } from 'lucide-react';
import { buildDtoolsCsv } from '../../lib/estimating/dtoolsCsv';
import { useEstimate } from './useEstimate';

export function ExportCsvButton({ blockers }: { blockers: number }) {
  const { estimate, data, result } = useEstimate();
  const [open, setOpen] = useState(false);
  const [includeShipping, setIncludeShipping] = useState(false);
  const built = useMemo(() => {
    if (!open || !estimate.rates) return null;
    return buildDtoolsCsv(
      data.locations.map((l) => ({ id: l.id, parentId: l.parentId, typicalCount: l.typicalCount, kind: l.kind, name: l.name })),
      data.items,
      data.labor,
      estimate.rates,
      result,
      { includeShipping },
    );
  }, [open, data, estimate.rates, result, includeShipping]);

  const download = () => {
    if (!built) return;
    const blob = new Blob([built.csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    const safe = `${estimate.estimateNumber} ${estimate.projectName}`.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
    a.href = URL.createObjectURL(blob);
    a.download = `${safe || 'estimate'} - D-Tools import.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  return (
    <>
      <button className="btn-secondary text-xs py-1.5 px-3" onClick={() => setOpen(true)} title="Download a D-Tools import file">
        <FileSpreadsheet size={12} /> Export to D-Tools
      </button>
      {open && (
        <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div className="bg-surface-2 border border-border rounded-xl shadow-xl w-full max-w-lg p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-accent m-0">Export to D-Tools (CSV)</h3>
              <button className="text-fg-3 hover:text-fg" onClick={() => setOpen(false)} aria-label="Close"><X size={15} /></button>
            </div>
            <p className="text-xs text-fg-2 m-0">
              Create a blank project in D-Tools from the {estimate.businessUnit ?? 'business unit'} template, then import this file into it.
              The file uses the bid pipeline's 24-column import format.
            </p>
            {blockers > 0 && (
              <p className="text-xs text-status-danger-fg m-0">{blockers} item{blockers === 1 ? '' : 's'} still fail auto-review. You can export, but fix them before the estimate goes for review.</p>
            )}
            <label className="flex items-start gap-2 text-xs text-fg-2">
              <input type="checkbox" className="accent-orange mt-0.5" checked={includeShipping} onChange={(e) => setIncludeShipping(e.target.checked)} />
              <span>Include S&amp;H lines. Leave off when the D-Tools template calculates S&amp;H itself (the usual case).</span>
            </label>
            {built && (
              <>
                <div className="text-xs text-fg-2">{built.rows} rows.</div>
                {built.notes.length > 0 && (
                  <ul className="text-[11px] text-fg-3 list-disc pl-4 m-0 space-y-0.5">{built.notes.map((n) => <li key={n}>{n}</li>)}</ul>
                )}
              </>
            )}
            <div className="flex justify-end gap-2 pt-2 border-t border-border">
              <button className="btn-secondary text-sm" onClick={() => setOpen(false)}>Cancel</button>
              <button className="btn-primary text-sm" onClick={download} disabled={!built}><Download size={14} /> Download CSV</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
