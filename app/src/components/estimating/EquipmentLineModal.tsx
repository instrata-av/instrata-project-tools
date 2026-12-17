// Edit one equipment line: everything the slim Equipment row leaves out.
// Fields save as they change (same as the rest of the estimate); the modal is
// just a bigger place to edit them. Previous / Next walk the estimate's lines.
import { useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle, ChevronLeft, ChevronRight, ExternalLink, FileUp, Loader2, PenLine, Trash2, X } from 'lucide-react';
import { QUOTE_ACCEPT, type EstItem, type EstItemLabor } from '../../lib/estimating/data';
import { LINE_ISSUE_LABEL, marginPct, round4, type LineIssue } from '../../lib/estimating/calc';
import { money } from '../../lib/estimating/format';
import { NumCell, TextCell } from './shared';

export interface LineOps {
  save: (item: EstItem, patch: Partial<EstItem>) => Promise<void>;
  setCost: (item: EstItem, cost: number | null) => void;
  setMargin: (item: EstItem, margin: number | null) => void;
  onFile: (item: EstItem, file: File | undefined) => Promise<void>;
  openFile: (path: string) => Promise<void>;
  move: (item: EstItem, locationId: string) => Promise<void>;
  remove: (item: EstItem) => Promise<void>;
}

function Field({ label, hint, children, wide }: { label: string; hint?: string; children: ReactNode; wide?: boolean }) {
  return (
    <label className={`block ${wide ? 'sm:col-span-2' : ''}`}>
      <span className="block text-[11px] font-medium text-fg-2 mb-1">{label}</span>
      {children}
      {hint && <span className="block text-[10.5px] text-fg-3 mt-0.5">{hint}</span>}
    </label>
  );
}

/** Multi-line text saved on blur. */
function TextAreaCell({ value, onCommit, disabled }: { value: string; onCommit: (v: string) => void; disabled: boolean }) {
  const [v, setV] = useState(value);
  const [focused, setFocused] = useState(false);
  return (
    <textarea className="input-sm w-full resize-y" rows={3} value={focused ? v : value} disabled={disabled}
      onFocus={() => { setV(value); setFocused(true); }}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => { setFocused(false); if (v !== value) onCommit(v); }} />
  );
}

function FlagRow({ checked, disabled, label, hint, onChange }: { checked: boolean; disabled: boolean; label: string; hint: string; onChange: (v: boolean) => void }) {
  return (
    <label className={`flex items-start gap-2.5 rounded-lg border px-3 py-2 ${checked ? 'border-orange/50 bg-orange/5' : 'border-border'} ${disabled ? 'opacity-60' : 'cursor-pointer'}`}>
      <input type="checkbox" className="accent-orange mt-0.5" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="block text-xs font-medium text-fg">{label}</span>
        <span className="block text-[10.5px] text-fg-3">{hint}</span>
      </span>
    </label>
  );
}

export function EquipmentLineModal({
  item, locationLabel, issues, labor, totalQty, multiplier, extPrice, rooms, ro, busy, ops,
  position, onPrev, onNext, onClose, onOpenLabor,
}: {
  item: EstItem; locationLabel: string; issues: LineIssue[]; labor: EstItemLabor[];
  totalQty: number | null; multiplier: number; extPrice: number;
  rooms: { id: string; label: string }[]; ro: boolean; busy: boolean; ops: LineOps;
  position: string; onPrev?: () => void; onNext?: () => void; onClose: () => void; onOpenLabor?: () => void;
}) {
  const custom = item.role === 'custom';
  const dis = ro || busy;
  const need = (k: LineIssue) => issues.includes(k);
  const m = item.unitCost !== null && item.unitPrice !== null ? marginPct({ cost: item.unitCost, price: item.unitPrice }) : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      // Alt+arrows step between lines without stealing arrow keys from the fields.
      if (e.altKey && e.key === 'ArrowLeft' && onPrev) onPrev();
      if (e.altKey && e.key === 'ArrowRight' && onNext) onNext();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, onPrev, onNext]);

  return (
    <div className="fixed inset-0 z-50 bg-black/30 flex items-start sm:items-center justify-center p-4 overflow-y-auto"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="bg-surface-2 border border-border rounded-xl shadow-xl w-full max-w-2xl my-auto" role="dialog" aria-modal="true" aria-label="Edit equipment line">
        {/* Header */}
        <div className="flex items-start gap-3 px-5 pt-4 pb-3 border-b border-border">
          <div className="min-w-0 flex-1">
            <div className="text-[11px] text-fg-3 truncate">{locationLabel}</div>
            <h3 className="text-sm font-semibold text-accent m-0 truncate flex items-center gap-1.5">
              {custom && <span title="Custom product (not in the catalog)"><PenLine size={13} className="text-orange shrink-0" /></span>}
              {[item.manufacturer, item.model].filter(Boolean).join(' ') || 'New custom product'}
            </h3>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <span className="text-[11px] text-fg-3 tabular-nums mr-1">{position}</span>
            <button className="p-1 rounded text-fg-2 hover:text-accent disabled:opacity-30" disabled={!onPrev} onClick={onPrev} title="Previous line (Alt+←)" aria-label="Previous line"><ChevronLeft size={16} /></button>
            <button className="p-1 rounded text-fg-2 hover:text-accent disabled:opacity-30" disabled={!onNext} onClick={onNext} title="Next line (Alt+→)" aria-label="Next line"><ChevronRight size={16} /></button>
            <button className="p-1 ml-1 rounded text-fg-3 hover:text-fg" onClick={onClose} aria-label="Close"><X size={16} /></button>
          </div>
        </div>

        <div className="px-5 py-4 space-y-5 max-h-[calc(100vh-12rem)] overflow-y-auto">
          {issues.length > 0 && (
            <div className="rounded-lg border border-status-danger-fg/30 bg-status-danger-fg/5 px-3 py-2">
              <div className="text-xs font-semibold text-status-danger-fg flex items-center gap-1.5"><AlertTriangle size={13} /> Fails auto-review until fixed</div>
              <ul className="m-0 mt-1 pl-5 text-[11.5px] text-fg-2 list-disc">
                {issues.map((x) => <li key={x}>{LINE_ISSUE_LABEL[x]}</li>)}
              </ul>
            </div>
          )}

          {/* Product */}
          <section className="space-y-3">
            <h4 className="text-[10px] font-semibold uppercase tracking-wide text-fg-3 m-0">Product</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Manufacturer"><TextCell value={item.manufacturer} disabled={dis} invalid={need('missing_manufacturer')} onCommit={(v) => void ops.save(item, { manufacturer: v.trim() })} /></Field>
              <Field label="Model"><TextCell value={item.model} disabled={dis} invalid={need('missing_model')} onCommit={(v) => void ops.save(item, { model: v.trim() })} /></Field>
              <Field label="Part #"><TextCell value={item.partNumber ?? ''} disabled={dis} onCommit={(v) => void ops.save(item, { partNumber: v.trim() || null })} /></Field>
              <div />
              <Field label="Description" wide><TextAreaCell value={item.description} disabled={dis} onCommit={(v) => void ops.save(item, { description: v })} /></Field>
            </div>
          </section>

          {/* Pricing */}
          <section className="space-y-3">
            <h4 className="text-[10px] font-semibold uppercase tracking-wide text-fg-3 m-0">Pricing</h4>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <Field label={multiplier > 1 ? 'Qty per room' : 'Qty'} hint={multiplier > 1 && totalQty !== null ? `× ${multiplier} rooms = ${totalQty}` : undefined}>
                <NumCell value={item.qty} decimals={2} disabled={dis} onCommit={(v) => v !== null && void ops.save(item, { qty: v })} />
              </Field>
              <Field label="Unit cost" hint={item.isOfe ? 'OFE: $0' : undefined}>
                <NumCell value={item.isOfe ? 0 : item.unitCost} disabled={dis || item.isOfe} invalid={need('missing_cost')} onCommit={(v) => ops.setCost(item, v)} />
              </Field>
              <Field label="Margin">
                <NumCell value={item.isOfe ? null : m} suffix="%" disabled={dis || item.isOfe || item.unitCost === null} min={-1000} onCommit={(v) => ops.setMargin(item, v)} />
              </Field>
              <Field label="Unit price">
                <NumCell value={item.isOfe ? 0 : item.unitPrice} disabled={dis || item.isOfe} invalid={need('missing_price')} onCommit={(v) => void ops.save(item, { unitPrice: v === null ? null : round4(v) })} />
              </Field>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <Field label="Priced from" wide>
                <TextCell value={item.pricedFrom ?? ''} disabled={dis} invalid={need('missing_priced_from')} placeholder={custom ? 'Vendor' : ''} onCommit={(v) => void ops.save(item, { pricedFrom: v.trim() || null })} />
              </Field>
              <Field label="Priced date">
                <input type="date" className={`input-sm w-full ${need('missing_priced_on') ? 'ring-1 ring-status-danger-fg/60' : ''}`} value={item.pricedOn ?? ''} disabled={dis}
                  onChange={(e) => void ops.save(item, { pricedOn: e.target.value || null })} />
              </Field>
              <div className="flex flex-col justify-end">
                <span className="block text-[11px] font-medium text-fg-2 mb-1">Ext. price</span>
                <span className="text-sm font-semibold text-fg tabular-nums py-1.5">{money(extPrice)}</span>
              </div>
            </div>
          </section>

          {/* Flags */}
          <section className="space-y-2">
            <h4 className="text-[10px] font-semibold uppercase tracking-wide text-fg-3 m-0">Line settings</h4>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <FlagRow checked={item.isOfe} disabled={dis} label="Owner-furnished (OFE)" hint="$0 cost and price; install labor still applies." onChange={(v) => void ops.save(item, { isOfe: v })} />
              <FlagRow checked={item.excludeFromCalcs} disabled={dis} label="Exclude from calcs" hint="Kept out of Misc, S&H and Premier Protect." onChange={(v) => void ops.save(item, { excludeFromCalcs: v })} />
              <FlagRow checked={item.isOptional} disabled={dis} label="Optional" hint="On the quote if wanted; held out of subtotals." onChange={(v) => void ops.save(item, { isOptional: v })} />
            </div>
          </section>

          {/* Labor + quote */}
          <section className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <h4 className="text-[10px] font-semibold uppercase tracking-wide text-fg-3 m-0">Labor</h4>
              {labor.length > 0 ? (
                <ul className="m-0 p-0 list-none text-xs text-fg space-y-0.5">
                  {labor.map((l) => <li key={l.id}>{l.laborType} <span className="text-fg-2 tabular-nums">{+(l.hoursPerUnit).toFixed(2)} h / unit</span></li>)}
                </ul>
              ) : item.noLabor ? <p className="text-xs text-fg-3 m-0">No labor needed.</p>
                : <p className="text-xs text-status-danger-fg m-0">No labor quoted.</p>}
              {onOpenLabor && <button className="text-[11px] text-accent hover:underline" onClick={() => { onClose(); onOpenLabor(); }}>Edit on the Labor tab</button>}
            </div>
            <div className="space-y-1.5">
              <h4 className="text-[10px] font-semibold uppercase tracking-wide text-fg-3 m-0">Quote file</h4>
              {item.attachmentPath ? (
                <div className="flex items-center gap-2">
                  <button className="text-xs text-accent hover:underline flex items-center gap-1 min-w-0" onClick={() => void ops.openFile(item.attachmentPath!)} title={item.attachmentName ?? ''}>
                    <ExternalLink size={12} className="shrink-0" /> <span className="truncate">{item.attachmentName ?? 'Quote'}</span>
                  </button>
                  {!ro && (
                    <label className={`text-[11px] text-fg-2 hover:text-accent flex items-center gap-1 shrink-0 ${busy ? 'opacity-50 pointer-events-none' : 'cursor-pointer'}`}>
                      {busy ? <Loader2 size={11} className="animate-spin" /> : <FileUp size={11} />} Replace
                      <input type="file" accept={QUOTE_ACCEPT} className="hidden" disabled={busy} onChange={(e) => { void ops.onFile(item, e.target.files?.[0]); e.target.value = ''; }} />
                    </label>
                  )}
                </div>
              ) : custom ? (
                <label className={`text-xs flex items-center gap-1 ${need('missing_quote') ? 'text-status-danger-fg' : 'text-accent'} ${dis ? 'opacity-50 pointer-events-none' : 'cursor-pointer hover:underline'}`}>
                  {busy ? <Loader2 size={12} className="animate-spin" /> : <FileUp size={12} />} Upload quote PDF or portal screenshot
                  <input type="file" accept={QUOTE_ACCEPT} className="hidden" disabled={dis} onChange={(e) => { void ops.onFile(item, e.target.files?.[0]); e.target.value = ''; }} />
                </label>
              ) : <p className="text-xs text-fg-3 m-0">Catalog product: no file needed.</p>}
              {custom && item.attachmentPath && item.approvalStatus === 'pending' && <p className="text-[11px] text-amber-700 m-0">Needs manager approval.</p>}
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center gap-2 px-5 py-3 border-t border-border">
          {!ro && rooms.length > 0 && (
            <select className="input-sm" style={{ fontSize: 12, padding: '0.3rem 0.5rem' }} value="" title="Move to another location"
              onChange={(e) => e.target.value && void ops.move(item, e.target.value)}>
              <option value="">Move to…</option>
              {rooms.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
          )}
          {!ro && (
            <button className="text-xs text-fg-2 hover:text-status-danger-fg flex items-center gap-1" onClick={() => void ops.remove(item)}>
              <Trash2 size={12} /> Delete line
            </button>
          )}
          <button className="btn-primary text-xs py-1.5 px-4 ml-auto" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
