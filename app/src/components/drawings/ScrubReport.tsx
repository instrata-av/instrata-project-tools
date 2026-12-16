// The BoM scrub report (spec §6.3), shared by the Scrub and Pre-sales review
// tabs: discontinued products first (red), Changed grouped by code, Pending with
// why, Validated (collapsed) and Excluded.
import { Fragment, useState, type ReactNode } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, Info } from 'lucide-react';
import type { ScrubCode } from '../../lib/drawings';
import { fmtQty, type LineChange, type ScrubLine, type ScrubResult } from '../../lib/drawingScrub';
import { EXCLUDED_REASON, PENDING_REASON, SCRUB_CODES } from './scrubCodes';
import { CategoryChip, ScrubChip } from './ScrubChip';

const CODE_ORDER: ScrubCode[] = ['REP', 'ADD', 'REM', 'QTY', 'MISC', 'OFE', 'BBO', 'VAL'];
const CHANGE_TAG: Record<LineChange, { label: string; cls: string }> = {
  new:        { label: 'New',        cls: 'bg-orange/15 text-orange' },
  still_open: { label: 'Still open', cls: 'bg-status-neutral-bg text-status-neutral-fg' },
  resolved:   { label: 'Resolved',   cls: 'bg-status-success-bg text-status-success-fg' },
};
const DECISION = {
  approved:   { label: 'Approved',   cls: 'text-status-success-fg' },
  rejected:   { label: 'Rejected',   cls: 'text-status-danger-fg' },
  needs_info: { label: 'Needs info', cls: 'text-status-warn-fg' },
} as const;

export function ScrubReport({ result, changes, resolved, only, renderAction, renderNote }: {
  result: ScrubResult;
  /** New / Still open per lineKey (run history). */
  changes?: Map<string, LineChange>;
  /** Lines open on the previous run and gone now. */
  resolved?: ScrubLine[];
  /** Pre-sales review shows Changed only. */
  only?: 'changed';
  /** Review controls per Changed line. */
  renderAction?: (line: ScrubLine) => ReactNode;
  /** v0.2: the engineer's line note control (Changed and Pending lines). */
  renderNote?: (line: ScrubLine) => ReactNode;
}) {
  const { counts, meta } = result;
  const [showValidated, setShowValidated] = useState(false);
  const [openLoc, setOpenLoc] = useState<string | null>(null);
  const changed = result.lines.filter((l) => l.category === 'changed');
  const pending = result.lines.filter((l) => l.category === 'pending');
  const validated = result.lines.filter((l) => l.category === 'validated');
  const kept = result.lines.filter((l) => l.category === 'not_drawn_keep');
  const openDisc = result.discontinued.filter((d) => !d.resolved);

  const tag = (l: ScrubLine) => {
    const c = changes?.get(l.lineKey);
    return c ? <span className={`ml-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded ${CHANGE_TAG[c].cls}`}>{CHANGE_TAG[c].label}</span> : null;
  };
  const item = (l: ScrubLine) => (
    <div className="min-w-[12rem] max-w-[24rem]">
      <div className={`font-semibold text-[13px] ${l.discontinued ? 'text-status-danger-fg' : 'text-fg'}`}>
        {l.manufacturer} {l.model}{l.discontinued && <span className="ml-1.5 text-[10px] uppercase font-bold">discontinued</span>}
        {l.isOfe && <span className="ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded bg-status-neutral-bg text-status-neutral-fg" title="Owner furnished">OFE</span>}{tag(l)}
      </div>
      {l.description && <div className="text-xs text-fg-2 line-clamp-2" title={l.description}>{l.description}</div>}
    </div>
  );
  const detail = (l: ScrubLine) => (
    <div className="text-xs text-fg-2 space-y-0.5">
      {l.replaces && <div>Replaces <strong>{l.replaces.manufacturer} {l.replaces.model}</strong>{l.replaces.reason ? ` (${l.replaces.reason.replace('_', ' ')})` : ''}</div>}
      {l.replacedBy?.length ? <div>Replaced by <strong>{l.replacedBy.map((r) => `${r.manufacturer} ${r.model}`).join(', ')}</strong></div> : null}
      {l.ofeMismatch && <div>{l.ofeMismatch}</div>}
      {l.misc && <div>Misc allocation for {l.misc.location}: <strong className={l.misc.itemized > l.misc.allocated + 0.005 ? 'text-status-danger-fg' : ''}>
        ${l.misc.itemized.toFixed(2)}</strong> itemized of ${l.misc.allocated.toFixed(2)}
        {l.misc.items.length > 0 && <> ({l.misc.items.map((i) => `${i.manufacturer} ${i.model} ×${fmtQty(i.qty)}`).join(', ')})</>}</div>}
      {l.engineerNote && <div className="text-fg">“{l.engineerNote}”</div>}
    </div>
  );
  const locToggle = (l: ScrubLine) => l.perLocation?.length ? (
    <button className="text-[11px] text-accent hover:underline" onClick={() => setOpenLoc(openLoc === l.lineKey ? null : l.lineKey)}>
      {openLoc === l.lineKey ? 'Hide' : 'By location'}
    </button>
  ) : null;
  const locRows = (l: ScrubLine, span: number) => openLoc === l.lineKey && l.perLocation ? (
    <tr className="bg-surface/60"><td colSpan={span} className="px-6 py-2">
      <table className="text-xs"><tbody>
        {l.perLocation.map((p) => (
          <tr key={p.location} className={p.drawingQty !== p.dtoolsQty ? 'text-status-warn-fg font-semibold' : 'text-fg-2'}>
            <td className="pr-6 py-0.5">{p.location}</td><td className="pr-4 text-right tabular-nums">D-Tools {fmtQty(p.dtoolsQty)}</td>
            <td className="text-right tabular-nums">Drawings {fmtQty(p.drawingQty)}</td>
          </tr>
        ))}
      </tbody></table>
    </td></tr>
  ) : null;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="bg-surface-2 border border-border rounded-xl shadow-sm p-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-fg-2">
          <span><strong className="text-fg">{meta.setName}</strong> vs D-Tools “{meta.dtoolsProjectName || '—'}”</span>
          <span>Generated {new Date(meta.ranAt).toLocaleString()} by {meta.ranBy || '—'}</span>
          {meta.snapshot
            ? <>
                <span>Drawing snapshot <strong className="text-fg">{new Date(meta.snapshot.takenAt).toLocaleString()}</strong>{meta.snapshot.file ? ` · ${meta.snapshot.file}` : ''}
                  {meta.snapshot.errors > 0 && <span className="text-status-danger-fg"> · {meta.snapshot.errors} CAD error{meta.snapshot.errors === 1 ? '' : 's'}</span>}</span>
                <span>Set complete <strong className="text-fg">{meta.setComplete ? 'yes' : 'no'}</strong></span>
              </>
            : <span>Sheets done <strong className="text-fg">{meta.sheetsDone} of {meta.sheetsTotal}</strong></span>}
          <span>{meta.perLocation ? 'Project totals, with a per-location breakdown' : 'Project totals'}</span>
          {meta.dtoolsApproved !== undefined && (
            <span className={`font-semibold px-2 py-0.5 rounded-full ${meta.dtoolsApproved ? 'bg-status-success-bg text-status-success-fg' : 'bg-status-warn-bg text-status-warn-fg'}`}>
              D-Tools: {meta.dtoolsApproved ? 'Approved' : meta.dtoolsApproved === false ? 'not Approved' : 'approval unknown'}
            </span>
          )}
        </div>
        <div className="grid grid-cols-5 gap-3 mt-3">
          <Tile value={counts.changed} label="Changed" cls="text-status-warn-fg" />
          <Tile value={counts.pending} label="Pending" cls="text-status-info-fg" />
          <Tile value={counts.validated} label="Validated" cls="text-status-success-fg" />
          <Tile value={counts.not_drawn_keep} label="Excluded" cls="text-fg-2" />
          <Tile value={counts.discontinuedOpen} label="Discontinued to resolve" cls={counts.discontinuedOpen ? 'text-status-danger-fg' : 'text-fg-3'} />
        </div>
        {Object.keys(counts.byCode).length > 0 && (
          <div className="flex flex-wrap gap-2 mt-3">
            {CODE_ORDER.filter((c) => counts.byCode[c]).map((c) => (
              <span key={c} className="flex items-center gap-1 text-xs text-fg-2"><ScrubChip code={c} /> {counts.byCode[c]}</span>
            ))}
          </div>
        )}
      </div>

      {result.warnings.length > 0 && only !== 'changed' && (
        <div className="rounded-lg bg-status-warn-bg text-status-warn-fg text-xs px-4 py-2.5 space-y-0.5">
          {result.warnings.map((w) => <div key={w} className="flex gap-2"><Info size={13} className="shrink-0 mt-0.5" />{w}</div>)}
        </div>
      )}

      {openDisc.length > 0 && (
        <div className="rounded-xl border border-status-danger-fg/40 bg-status-danger-bg px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-status-danger-fg"><AlertTriangle size={15} /> Discontinued: resolve before sending</div>
          <ul className="mt-1.5 mb-0 pl-5 text-xs text-status-danger-fg">
            {openDisc.map((d) => (
              <li key={d.catalogProductId}>{d.manufacturer} {d.model} ({[d.onDrawings && 'on the drawings', d.inDtools && 'in D-Tools'].filter(Boolean).join(', ')}). {meta.snapshot ? 'Replace it in CAD (note it as REP), or add a KEEP note' : 'Replace it in the log, or add a keep note'}.</li>
            ))}
          </ul>
        </div>
      )}

      {/* Changed */}
      <Section title="Changed" sub="Goes to pre-sales" count={changed.length}>
        {changed.length === 0 ? <Empty>No changes: the drawings match D-Tools.</Empty> : (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-[11px] uppercase tracking-wide text-fg-3 border-b border-border">
              <th className="px-3 py-2 w-16">Code</th><th className="px-3 py-2 w-20">Refs</th><th className="px-3 py-2">Item</th>
              <th className="px-3 py-2 w-28 text-right">D-Tools → Drawings</th><th className="px-3 py-2 w-32">Sheets</th>
              <th className="px-3 py-2 w-40">Rooms / typicals</th><th className="px-3 py-2 w-64">Detail</th><th className="px-3 py-2 w-64">Pre-sales</th>
            </tr></thead>
            <tbody>
              {CODE_ORDER.flatMap((code) => changed.filter((l) => l.code === code)).map((l) => (
                <Fragment key={l.lineKey}>
                  <tr className="border-b border-border-soft align-top">
                    <td className="px-3 py-2"><ScrubChip code={l.code} />{l.side && <div className="text-[10px] text-fg-3 mt-0.5">{l.side === 'add' ? 'add' : 'remove'}</div>}</td>
                    <td className="px-3 py-2 text-xs text-fg-2">{l.refTags.join(', ') || '—'}</td>
                    <td className="px-3 py-2">{item(l)}</td>
                    <td className="px-3 py-2 text-right tabular-nums font-semibold">{fmtQty(l.dtoolsQty)} → {fmtQty(l.drawingQty)}<div>{locToggle(l)}</div></td>
                    <td className="px-3 py-2 text-xs text-fg-2">{l.sheets.join(', ') || '—'}</td>
                    <td className="px-3 py-2 text-xs text-fg-2">{l.placedIn.join(', ') || l.dtoolsLocations.join(', ') || '—'}</td>
                    <td className="px-3 py-2">{detail(l)}{renderNote?.(l)}</td>
                    <td className="px-3 py-2">
                      {l.decision && (
                        <div className={`text-xs mb-1 ${l.decision.lapsed ? 'text-fg-3' : DECISION[l.decision.decision].cls}`}>
                          <strong>{DECISION[l.decision.decision].label}</strong>{l.decision.lapsed ? ' (quantity changed since; review again)' : ''}
                          {l.decision.decidedBy ? ` · ${l.decision.decidedBy}` : ''}
                          {l.decision.note && <div className="text-fg-2">“{l.decision.note}”</div>}
                        </div>
                      )}
                      {renderAction?.(l)}
                      {!l.decision && !renderAction && <span className="text-xs text-fg-3">Not reviewed</span>}
                    </td>
                  </tr>
                  {locRows(l, 8)}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      {only !== 'changed' && <>
        <Section title="Pending" sub="Not ready to compare yet" count={pending.length}>
          {pending.length === 0 ? <Empty>Nothing pending.</Empty> : (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-[11px] uppercase tracking-wide text-fg-3 border-b border-border">
                <th className="px-3 py-2 w-20">Refs</th><th className="px-3 py-2">Item</th><th className="px-3 py-2 w-20 text-right">D-Tools</th>
                <th className="px-3 py-2 w-20 text-right">Drawings</th><th className="px-3 py-2 w-16">Code</th><th className="px-3 py-2 w-80">Why</th>
                {renderNote && <th className="px-3 py-2 w-64">Note</th>}
              </tr></thead>
              <tbody>
                {pending.map((l) => (
                  <tr key={l.lineKey} className="border-b border-border-soft align-top">
                    <td className="px-3 py-2 text-xs text-fg-2">{l.refTags.join(', ') || '—'}</td>
                    <td className="px-3 py-2">{item(l)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtQty(l.dtoolsQty)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtQty(l.drawingQty)}</td>
                    <td className="px-3 py-2"><ScrubChip code={l.code} /></td>
                    <td className="px-3 py-2 text-xs text-fg-2">{
                      meta.snapshot && l.pendingReason === 'sheets_not_done'
                        ? (l.drawingQty > 0 ? 'Fewer on the drawings than in D-Tools; the set isn\'t marked complete yet' : 'Not on the drawings; the set isn\'t marked complete yet')
                        : PENDING_REASON[l.pendingReason ?? ''] ?? '—'}</td>
                    {renderNote && <td className="px-3 py-2">{renderNote(l)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>

        {resolved && resolved.length > 0 && (
          <Section title="Resolved since the last run" count={resolved.length}>
            <ul className="m-0 px-5 py-2 text-xs text-fg-2">
              {resolved.map((l) => <li key={l.lineKey}><CategoryChip category={l.category} /> {l.manufacturer} {l.model} {l.code ? `(${SCRUB_CODES[l.code].label})` : ''}</li>)}
            </ul>
          </Section>
        )}

        <Section title="Validated" count={validated.length}
          toggle={<button className="flex items-center gap-1 text-xs text-accent" onClick={() => setShowValidated((s) => !s)}>
            {showValidated ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{showValidated ? 'Hide' : 'Show'}</button>}>
          {showValidated && (validated.length === 0 ? <Empty>Nothing validated yet.</Empty> : (
            <table className="w-full text-sm"><tbody>
              {validated.map((l) => (
                <Fragment key={l.lineKey}>
                  <tr className="border-b border-border-soft">
                    <td className="px-3 py-1.5 w-16"><ScrubChip code={l.code} /></td>
                    <td className="px-3 py-1.5 w-20 text-xs text-fg-2">{l.refTags.join(', ') || '—'}</td>
                    <td className="px-3 py-1.5">{item(l)}</td>
                    <td className="px-3 py-1.5 w-24 text-right tabular-nums">{fmtQty(l.drawingQty)} {locToggle(l)}</td>
                    <td className="px-3 py-1.5 w-40 text-xs text-fg-2">{l.sheets.join(', ')}</td>
                  </tr>
                  {locRows(l, 5)}
                </Fragment>
              ))}
            </tbody></table>
          ))}
        </Section>

        {result.laborSummary && result.laborSummary.lines > 0 && (
          <p className="text-xs text-fg-3 m-0">Labor is never drawn: {result.laborSummary.lines} labor lines ({fmtQty(result.laborSummary.hours)} hours) are left out.</p>
        )}
        {result.unplaced && result.unplaced.length > 0 && (
          <p className="text-xs text-status-warn-fg m-0">Not fully placed yet: {result.unplaced.map((u) => `${u.tag ?? 'Misc'} ${fmtQty(u.placed)} of ${fmtQty(u.target)}`).join(', ')}.</p>
        )}
        {kept.length > 0 && (
          <Section title="Excluded from the comparison" sub="S&H, Technical Services, misc allocations, kept lines" count={kept.length}>
            <table className="w-full text-sm"><tbody>
              {kept.map((l) => (
                <tr key={l.lineKey} className="border-b border-border-soft">
                  <td className="px-3 py-1.5">{item(l)}</td>
                  <td className="px-3 py-1.5 w-24 text-right tabular-nums">{fmtQty(l.dtoolsQty)}</td>
                  <td className="px-3 py-1.5 w-96 text-xs text-fg-2">
                    {EXCLUDED_REASON[l.excluded ?? 'keep'] ?? 'Kept, not drawn'}{l.engineerNote ? ` · ${l.engineerNote}` : ''}
                  </td>
                </tr>
              ))}
            </tbody></table>
          </Section>
        )}
      </>}
    </div>
  );
}

function Tile({ value, label, cls }: { value: number; label: string; cls: string }) {
  return (
    <div className="bg-surface rounded-lg px-3 py-2">
      <div className={`text-xl font-bold tabular-nums ${cls}`}>{value}</div>
      <div className="text-[11px] text-fg-2">{label}</div>
    </div>
  );
}

function Section({ title, sub, count, toggle, children }: { title: string; sub?: string; count: number; toggle?: ReactNode; children: ReactNode }) {
  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-border">
        <h3 className="text-sm font-semibold text-accent m-0">{title}</h3>
        <span className="text-xs text-fg-3">{count}</span>
        {sub && <span className="text-xs text-fg-3">· {sub}</span>}
        <div className="ml-auto">{toggle}</div>
      </div>
      {children}
    </div>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-sm text-fg-3 px-4 py-3 m-0">{children}</p>;
