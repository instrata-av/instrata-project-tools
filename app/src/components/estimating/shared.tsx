// Shared inputs for the estimate tabs: inline cells saved on blur, an
// hours/minutes field, and the ⓘ labor guideline popover.
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle, X } from 'lucide-react';
import { formatDuration, parseDuration } from '../../lib/estimating/format';
import type { GuideTable } from '../../lib/estimating/laborGuides';

// ── Inline cells: local while typing, saved on blur / Enter ──────────────────
export function TextCell({ value, onCommit, disabled, placeholder, invalid, className = '' }: {
  value: string; onCommit: (v: string) => void; disabled: boolean; placeholder?: string; invalid?: boolean; className?: string;
}) {
  const [v, setV] = useState(value);
  const [focused, setFocused] = useState(false);
  const shown = focused ? v : value;
  return (
    <input className={`input-sm w-full ${invalid ? 'ring-1 ring-status-danger-fg/60' : ''} ${className}`} value={shown} disabled={disabled} placeholder={placeholder}
      onFocus={() => { setV(value); setFocused(true); }}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => { setFocused(false); if (v !== value) onCommit(v); }}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setV(value); (e.target as HTMLInputElement).blur(); } }} />
  );
}

export function NumCell({ value, onCommit, disabled, decimals = 2, invalid, suffix, min = 0 }: {
  value: number | null; onCommit: (v: number | null) => void; disabled: boolean; decimals?: number; invalid?: boolean; suffix?: string; min?: number;
}) {
  const fmt = (n: number | null) => (n === null ? '' : String(Number(n.toFixed(decimals))));
  const [v, setV] = useState(fmt(value));
  const [focused, setFocused] = useState(false);
  return (
    <div className="relative">
      {/* Padding inline: .input-sm is unlayered CSS and beats Tailwind's pr-* utilities. */}
      <input className={`input-sm w-full text-right tabular-nums ${invalid ? 'ring-1 ring-status-danger-fg/60' : ''}`}
        style={suffix ? { paddingRight: '1.4rem' } : undefined}
        inputMode="decimal" value={focused ? v : fmt(value)} disabled={disabled}
        onFocus={() => { setV(fmt(value)); setFocused(true); }}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => {
          setFocused(false);
          const t = v.replace(/[$,%\s]/g, '');
          const n = t === '' ? null : Number(t);
          if (n !== null && (!Number.isFinite(n) || n < min)) return;
          if (n !== value) onCommit(n);
        }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      {suffix && <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-fg-3 pointer-events-none">{suffix}</span>}
    </div>
  );
}

export function Flag({ checked, onChange, disabled, title }: { checked: boolean; onChange: (v: boolean) => void; disabled: boolean; title: string }) {
  return <input type="checkbox" className="accent-orange" checked={checked} disabled={disabled} title={title} onChange={(e) => onChange(e.target.checked)} />;
}

/** Labor time in hours or minutes ("1h 30m", "90m", "1.5"); saved as hours on blur. */
export function DurationInput({ hours, onCommit, disabled, className = '' }: {
  hours: number; onCommit: (h: number) => void; disabled: boolean; className?: string;
}) {
  const [v, setV] = useState(formatDuration(hours));
  const [focused, setFocused] = useState(false);
  const [bad, setBad] = useState(false);
  return (
    <input className={`input-sm text-right tabular-nums ${bad ? 'ring-1 ring-status-danger-fg/60' : ''} ${className}`}
      value={focused ? v : formatDuration(hours)} disabled={disabled} placeholder="0h"
      title="Hours or minutes: 1.5, 1h 30m, 90m"
      onFocus={() => { setV(formatDuration(hours)); setFocused(true); setBad(false); }}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        setFocused(false);
        const h = v.trim() === '' ? 0 : parseDuration(v);
        if (h === null) { setBad(true); return; }
        setBad(false);
        if (Math.abs(h - hours) > 1e-9) onCommit(h);
      }}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
  );
}

/** Circle-question-mark button that opens one or more guideline tables. */
export function GuideTip({ guides, label = 'Labor quoting guidelines' }: { guides: GuideTable[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const a = btn.current?.getBoundingClientRect();
      const el = box.current;
      if (!a || !el) return;
      const w = el.offsetWidth, h = el.offsetHeight;
      el.style.left = `${Math.max(8, Math.min(a.left, window.innerWidth - w - 8))}px`;
      const below = a.bottom + 6;
      el.style.top = `${below + h > window.innerHeight - 8 ? Math.max(8, a.top - h - 6) : below}px`;
    };
    place();
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    document.addEventListener('mousedown', onDown);
    return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); document.removeEventListener('mousedown', onDown); };
  });
  return (
    <>
      <button ref={btn} type="button" className="text-fg-3 hover:text-accent align-middle" title={label} aria-label={label} onClick={() => setOpen((o) => !o)}>
        <HelpCircle size={14} />
      </button>
      {open && createPortal(
        <div ref={box} className="fixed z-[70] w-[440px] max-h-[70vh] overflow-auto bg-surface-2 border border-border rounded-lg shadow-xl p-3 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-accent">{label}</span>
            <button className="text-fg-3 hover:text-fg" onClick={() => setOpen(false)} aria-label="Close"><X size={13} /></button>
          </div>
          {guides.map((g) => (
            <div key={g.title}>
              <div className="text-[11px] font-semibold text-fg mb-1">{g.title}</div>
              <table className="w-full text-[11px]">
                <thead><tr className="text-fg-3">{g.head.map((h) => <th key={h} className="text-left font-medium pb-0.5 pr-2">{h}</th>)}</tr></thead>
                <tbody>
                  {g.rows.map((r, i) => (
                    <tr key={i} className="border-t border-border/60">{r.map((c, j) => <td key={j} className="py-0.5 pr-2 text-fg-2">{c}</td>)}</tr>
                  ))}
                </tbody>
              </table>
              {g.note && <p className="text-[10.5px] text-fg-3 mt-1 mb-0">{g.note}</p>}
            </div>
          ))}
          <p className="text-[10px] text-fg-3 m-0">From the AVSS bid pipeline labor rules. Guidelines only; adjust for the job.</p>
        </div>,
        document.body,
      )}
    </>
  );
}
