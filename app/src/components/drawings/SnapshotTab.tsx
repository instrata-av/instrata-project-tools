// Snapshot tab (spec v0.2 §6): the drawing comes from CAD. Drop a DXF of the
// set; it's read in the browser (web worker), and the snapshot (tags,
// schedules, sheets, drawing BoM, CAD checks, changes since the last snapshot)
// is saved. The Scrub tab compares the latest snapshot with live D-Tools.
// Project Tools never numbers a tag.
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Upload, Loader2, AlertTriangle, AlertCircle, Info, Trash2, ChevronDown, ChevronRight, FileCheck2, CheckCircle2 } from 'lucide-react';
import { deleteSnapshot, fetchSnapshot, fetchSnapshots, readDxfSnapshot, saveSnapshot, type SnapshotRow } from '../../lib/cadSnapshots';
import type { CadCheck, DrawingLine } from '../../lib/cadSnapshot/snapshot';
import { fmtWhen } from '../../lib/drawingScrub';
import { useDrawings } from './useDrawingSet';
import { SetCompleteToggle } from './SetCompleteToggle';

const SEVERITY: Record<CadCheck['severity'], { icon: typeof AlertCircle; cls: string; label: string }> = {
  error: { icon: AlertCircle, cls: 'text-status-danger-fg', label: 'Fix in CAD' },
  warning: { icon: AlertTriangle, cls: 'text-status-warn-fg', label: 'Check' },
  info: { icon: Info, cls: 'text-fg-3', label: 'For information' },
};
const SOURCE_LABEL: Record<DrawingLine['source'], string> = { equipment: 'Equipment', mount: 'Mount', rack: 'Rack schedule', premade: 'Pre-made' };
const mb = (n: number) => `${(n / 1_048_576).toFixed(n > 10_485_760 ? 0 : 1)} MB`;
const natSort = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

export function SnapshotTab({ onOpenScrub }: { onOpenScrub: () => void }) {
  const { set, perms, setError } = useDrawings();
  const ro = !perms.canEdit;
  const [history, setHistory] = useState<SnapshotRow[] | null>(null);
  const [shown, setShown] = useState<SnapshotRow | null>(null);
  const [reading, setReading] = useState<{ name: string; bytes: number; total: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [showLines, setShowLines] = useState(true);
  const [showSheets, setShowSheets] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async (selectId?: string) => {
    try {
      const h = await fetchSnapshots(set.id);
      setHistory(h);
      const id = selectId ?? h[0]?.id;
      setShown(id ? await fetchSnapshot(id) : null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); setHistory([]); }
  }, [set.id, setError]);
  useEffect(() => { void load(); }, [load]);

  const take = async (file: File) => {
    setNotice(null);
    if (/\.dwg$/i.test(file.name)) {
      setError('That\'s a DWG. For now, save it as DXF in AutoCAD (Save As → AutoCAD 2018 DXF), then drop the .dxf here. Reading DWG files directly is coming next.');
      return;
    }
    if (!/\.dxf$/i.test(file.name)) { setError('Drop a .dxf file (Save As → DXF in AutoCAD).'); return; }
    setReading({ name: file.name, bytes: 0, total: file.size });
    try {
      // The previous snapshot's references, for "what changed since".
      const latest = history?.[0] ? (shown?.id === history[0].id ? shown : await fetchSnapshot(history[0].id)) : null;
      const previous = latest?.data ? { takenAt: latest.takenAt, references: latest.data.references } : null;
      const snapshot = await readDxfSnapshot(file, previous, (p) => setReading({ name: file.name, ...p }));
      const saved = await saveSnapshot(set.id, snapshot, file);
      await load(saved.id);
      const s = snapshot.stats;
      setNotice(`Snapshot saved: ${s.references} references, ${s.uniqueTags} tagged items, ${s.drawingLines} BoM lines${s.errors ? `, ${s.errors} CAD error${s.errors === 1 ? '' : 's'} to fix` : ''}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReading(null);
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f && !ro && !reading) void take(f);
  };

  const remove = async (row: SnapshotRow) => {
    if (!window.confirm(`Delete the snapshot of ${fmtWhen(row.takenAt)}? Scrub runs made from it keep their results.`)) return;
    try { await deleteSnapshot(row.id); await load(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  const data = shown?.data ?? null;
  const lines = useMemo(() => [...(data?.drawingLines ?? [])].sort((a, b) =>
    Object.keys(SOURCE_LABEL).indexOf(a.source) - Object.keys(SOURCE_LABEL).indexOf(b.source) || natSort(a.ref, b.ref)), [data]);
  const isLatest = !!shown && history?.[0]?.id === shown.id;
  const diff = data?.diff;
  const diffEmpty = !diff || (!diff.added.length && !diff.removed.length && !diff.renamed.length && !diff.qtyChanged.length && !diff.productsChanged.length);

  return (
    <div className="space-y-4">
      {/* Take a snapshot */}
      <div className="bg-surface-2 border border-border rounded-xl shadow-sm p-4 flex flex-wrap items-center gap-4">
        <div
          onDragOver={(e) => { e.preventDefault(); if (!ro) setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDrop}
          onClick={() => !ro && !reading && input.current?.click()}
          className={`flex-1 min-w-[320px] rounded-xl border-2 border-dashed px-5 py-4 flex items-center gap-3 transition-colors ${
            ro ? 'border-border opacity-60' : dragOver ? 'border-orange bg-orange/5 cursor-copy' : 'border-border hover:border-accent cursor-pointer'}`}>
          {reading ? <Loader2 size={22} className="animate-spin text-accent shrink-0" /> : <Upload size={22} className="text-accent shrink-0" />}
          <div className="min-w-0 flex-1">
            {reading ? (
              <>
                <div className="text-sm font-semibold text-fg truncate">Reading {reading.name}…</div>
                <div className="h-1.5 rounded-full bg-surface mt-1.5 overflow-hidden">
                  <div className="h-full bg-accent transition-all" style={{ width: `${Math.min(100, Math.round((reading.bytes / Math.max(1, reading.total)) * 100))}%` }} />
                </div>
                <div className="text-[11px] text-fg-3 mt-1">{mb(reading.bytes)} of {mb(reading.total)} · read on this computer, only the results are saved</div>
              </>
            ) : (
              <>
                <div className="text-sm font-semibold text-fg">{ro ? 'Only the project team can take snapshots' : 'Drop the drawing set’s DXF here to take a snapshot'}</div>
                <div className="text-xs text-fg-3">In AutoCAD: <strong>Save As → AutoCAD 2018 DXF</strong>. Tags, schedules and sheets are read from it; nothing is typed in.</div>
              </>
            )}
          </div>
          <input ref={input} type="file" accept=".dxf,.dwg" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void take(f); }} />
        </div>
        <SetCompleteToggle />
      </div>

      {notice && (
        <div className="rounded-lg bg-status-success-bg text-status-success-fg text-sm px-4 py-2.5 flex items-center gap-2">
          <CheckCircle2 size={15} className="shrink-0" /><span className="flex-1">{notice}</span>
          <button className="text-xs font-semibold underline" onClick={onOpenScrub}>Open the scrub</button>
        </div>
      )}

      {history === null && <div className="flex items-center gap-2 text-sm text-fg-2"><Loader2 size={14} className="animate-spin" /> Loading snapshots…</div>}
      {history && history.length === 0 && !reading && (
        <div className="bg-surface-2 border border-border rounded-xl p-6 text-sm text-fg-2">
          No snapshot yet. The scrub compares the latest snapshot of the drawing with D-Tools, so take one whenever you want a check: mid-design or at the end.
        </div>
      )}

      {shown && data && (
        <>
          {/* Summary */}
          <div className="bg-surface-2 border border-border rounded-xl shadow-sm p-4">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-fg-2">
              <span className="flex items-center gap-1.5"><FileCheck2 size={14} className="text-accent" />
                <strong className="text-fg">{shown.files[0]?.name ?? 'Snapshot'}</strong></span>
              <span>Taken {fmtWhen(shown.takenAt)}{shown.takenByName ? ` by ${shown.takenByName}` : ''}</span>
              {!isLatest && <span className="font-semibold text-status-warn-fg">An older snapshot; the scrub uses the latest</span>}
            </div>
            <div className="grid grid-cols-6 gap-3 mt-3">
              <Tile value={data.sheets.length} label="Sheets" />
              <Tile value={data.stats.references} label="References" />
              <Tile value={data.stats.uniqueTags} label="Tagged items" />
              <Tile value={data.stats.drawingLines} label="BoM lines" />
              <Tile value={data.stats.errors} label="CAD errors" cls={data.stats.errors ? 'text-status-danger-fg' : 'text-fg-3'} />
              <Tile value={data.stats.warnings} label="To check" cls={data.stats.warnings ? 'text-status-warn-fg' : 'text-fg-3'} />
            </div>
          </div>

          {/* CAD checks */}
          {data.checks.length > 0 && (
            <Section title="CAD checks" sub="Fix these in the drawing, then take a new snapshot" count={data.checks.length}>
              <ul className="m-0 p-0 list-none divide-y divide-border-soft">
                {data.checks.map((c, i) => {
                  const s = SEVERITY[c.severity];
                  const Icon = s.icon;
                  return (
                    <li key={i} className="flex items-start gap-2 px-4 py-1.5 text-sm">
                      <Icon size={14} className={`shrink-0 mt-0.5 ${s.cls}`} />
                      <span className="flex-1">{c.message}</span>
                      <span className={`text-[11px] ${s.cls}`}>{s.label}</span>
                    </li>
                  );
                })}
              </ul>
            </Section>
          )}

          {/* Changes since the previous snapshot */}
          {diff && (
            <Section title="Changes since the previous snapshot" sub={diff.previousTakenAt ? fmtWhen(diff.previousTakenAt) : undefined}
              count={diff.added.length + diff.removed.length + diff.renamed.length + diff.qtyChanged.length + diff.productsChanged.length}>
              {diffEmpty ? <p className="text-sm text-fg-3 px-4 py-3 m-0">No reference changes.</p> : (
                <ul className="m-0 px-5 py-2 text-sm space-y-0.5">
                  {diff.renamed.map((r) => <li key={`rn${r.from}`}>Renumbered <strong>{r.from} → {r.to}</strong> (same products and IDs; notes follow the products)</li>)}
                  {diff.added.length > 0 && <li>Added <strong>{diff.added.join(', ')}</strong></li>}
                  {diff.removed.length > 0 && <li>Removed <strong>{diff.removed.join(', ')}</strong></li>}
                  {diff.qtyChanged.map((q) => <li key={`q${q.ref}`}><strong>{q.ref}</strong> tagged {q.from} → {q.to}</li>)}
                  {diff.productsChanged.map((p) => <li key={`p${p.ref}`}><strong>{p.ref}</strong> products {p.from.join(', ') || '—'} → {p.to.join(', ') || '—'}</li>)}
                </ul>
              )}
            </Section>
          )}

          {/* Drawing BoM */}
          <Section title="Drawing BoM" sub="What the scrub compares with D-Tools" count={lines.length}
            toggle={<button className="flex items-center gap-1 text-xs text-accent" onClick={() => setShowLines((s) => !s)}>
              {showLines ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{showLines ? 'Hide' : 'Show'}</button>}>
            {showLines && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm min-w-[860px]">
                  <thead><tr className="text-left text-[11px] uppercase tracking-wide text-fg-3 border-b border-border">
                    <th className="px-3 py-2 w-28">From</th><th className="px-3 py-2 w-16">Ref</th><th className="px-3 py-2">Product (as in CAD)</th>
                    <th className="px-3 py-2 w-36 text-right">Qty</th><th className="px-3 py-2 w-72">Rooms</th><th className="px-3 py-2 w-56">Remarks</th>
                  </tr></thead>
                  <tbody>
                    {lines.map((l, i) => (
                      <tr key={i} className="border-b border-border-soft align-top">
                        <td className="px-3 py-1.5 text-xs text-fg-2">{SOURCE_LABEL[l.source]}</td>
                        <td className="px-3 py-1.5 font-semibold">{l.ref}</td>
                        <td className="px-3 py-1.5">{l.product}{l.description && l.source !== 'mount' && <div className="text-xs text-fg-3 truncate max-w-[360px]">{l.description}</div>}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">
                          <strong>{l.qty}</strong>
                          {(l.source === 'equipment' || l.source === 'mount') && <span className="text-xs text-fg-3"> = {l.qtyEach !== 1 ? `${l.qtyEach} × ` : ''}{l.instances} tagged</span>}
                        </td>
                        <td className="px-3 py-1.5 text-xs text-fg-2">{Object.entries(l.rooms).sort((a, b) => natSort(a[0], b[0])).map(([r, n]) => (n > 1 ? `${r} ×${n}` : r)).join(', ') || '—'}</td>
                        <td className="px-3 py-1.5 text-xs text-fg-2">{l.remark ? `${l.remark.code === 'NOTE' ? '' : `${l.remark.code}: `}${l.remark.replaces ? `replaces ${l.remark.replaces} ` : ''}${l.remark.text}` : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>

          {/* Sheets and revisions */}
          <Section title="Sheets and revisions" count={data.sheets.length}
            toggle={<button className="flex items-center gap-1 text-xs text-accent" onClick={() => setShowSheets((s) => !s)}>
              {showSheets ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{showSheets ? 'Hide' : 'Show'}</button>}>
            {showSheets && (
              <div className="grid grid-cols-2 gap-4 p-4 text-sm">
                <table><tbody>{data.sheets.map((s) => (
                  <tr key={s.number}><td className="pr-4 py-0.5 font-semibold">{s.number}</td><td className="py-0.5 text-fg-2">{s.title}</td></tr>
                ))}</tbody></table>
                <table><tbody>{data.revisions.map((r) => (
                  <tr key={r.rev} className="align-top"><td className="pr-4 py-0.5 font-semibold">{r.rev}</td><td className="py-0.5 text-fg-2">{r.description}</td></tr>
                ))}</tbody></table>
              </div>
            )}
          </Section>
        </>
      )}

      {/* History */}
      {history && history.length > 0 && (
        <Section title="Snapshot history" count={history.length}>
          <table className="w-full text-sm"><tbody>
            {history.map((h) => (
              <tr key={h.id} className={`border-b border-border-soft ${shown?.id === h.id ? 'bg-surface' : ''}`}>
                <td className="px-4 py-1.5 w-48"><button className="text-accent hover:underline" onClick={() => void load(h.id)}>{fmtWhen(h.takenAt)}</button></td>
                <td className="px-3 py-1.5 text-xs text-fg-2">{h.files[0]?.name ?? ''}{h.takenByName ? ` · ${h.takenByName}` : ''}</td>
                <td className="px-3 py-1.5 text-xs text-fg-2 w-96">{h.stats.references ?? 0} references · {h.stats.drawingLines ?? 0} BoM lines
                  {h.stats.errors ? <span className="text-status-danger-fg"> · {h.stats.errors} error{h.stats.errors === 1 ? '' : 's'}</span> : null}</td>
                <td className="px-3 py-1.5 w-10">{!ro && <button className="text-fg-3 hover:text-status-danger-fg" title="Delete snapshot" onClick={() => remove(h)}><Trash2 size={14} /></button>}</td>
              </tr>
            ))}
          </tbody></table>
        </Section>
      )}
    </div>
  );
}

function Tile({ value, label, cls = 'text-fg' }: { value: number; label: string; cls?: string }) {
  return (
    <div className="bg-surface rounded-lg px-3 py-2">
      <div className={`text-xl font-bold tabular-nums ${cls}`}>{value}</div>
      <div className="text-[11px] text-fg-2">{label}</div>
    </div>
  );
}

function Section({ title, sub, count, toggle, children }: { title: string; sub?: string; count: number; toggle?: React.ReactNode; children: React.ReactNode }) {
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
