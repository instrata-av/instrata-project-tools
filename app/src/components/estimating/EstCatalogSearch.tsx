// Inline catalog search for an estimate line (same behaviour as the Drawings
// log search: 2+ characters, 250 ms debounce, keyboard navigation, dropdown
// portaled to <body>), showing each product's cost, vendor and price date.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, PenLine, Search, X } from 'lucide-react';
import { searchCatalogPriced, type PricedCatalogHit } from '../../lib/estimating/data';

const money = (n: number | null) => (n === null ? '—' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD' }));

export function EstCatalogSearch({ onPick, onCustom, onClose }: {
  onPick: (hit: PricedCatalogHit) => void;
  onCustom: (typed: string) => void;
  onClose: () => void;
}) {
  const [term, setTerm] = useState('');
  const [hits, setHits] = useState<PricedCatalogHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.current?.getBoundingClientRect();
      const el = box.current;
      if (!a || !el) return;
      const w = el.offsetWidth, h = el.offsetHeight;
      el.style.left = `${Math.max(8, Math.min(a.left, window.innerWidth - w - 8))}px`;
      const below = a.bottom + 4;
      el.style.top = `${below + h > window.innerHeight - 8 ? Math.max(8, a.top - h - 4) : below}px`;
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
  });

  useEffect(() => {
    const t = term.trim();
    if (t.length < 2) return;
    let live = true;
    const timer = setTimeout(() => {
      setLoading(true);
      searchCatalogPriced(t, 20)
        .then((h) => { if (live) { setHits(h); setActive(0); setErr(null); } })
        .catch((e) => { if (live) setErr(e instanceof Error ? e.message : String(e)); })
        .finally(() => { if (live) setLoading(false); });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [term]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) onClose(); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onClose]);

  const searchable = term.trim().length >= 2;
  return <span ref={anchor} className="inline-block w-0 h-0">{createPortal(
    <div ref={box} className="fixed z-[60] w-[680px] bg-surface-2 border border-border rounded-lg shadow-xl">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-border">
        {loading ? <Loader2 size={14} className="animate-spin text-fg-3" /> : <Search size={14} className="text-fg-3" />}
        <input autoFocus value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search the catalog: manufacturer, model, part, description…"
          className="flex-1 bg-transparent text-sm text-fg focus:outline-none"
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            if (e.key === 'Enter' && searchable && hits[active]) { e.preventDefault(); onPick(hits[active]); }
          }} />
        <button onClick={onClose} className="text-fg-3 hover:text-fg" aria-label="Close"><X size={14} /></button>
      </div>
      {err && <div className="px-3 py-2 text-xs text-status-danger-fg">{err}</div>}
      <div className="max-h-80 overflow-auto">
        {(searchable ? hits : []).map((h, i) => (
          <button key={h.id} onMouseEnter={() => setActive(i)} onClick={() => onPick(h)}
            className={`w-full text-left px-3 py-1.5 grid grid-cols-[1fr_auto] gap-x-3 text-sm ${i === active ? 'bg-surface' : ''} ${h.discontinued ? 'text-status-danger-fg' : 'text-fg'}`}>
            <span className="truncate">
              <span className="font-semibold">{h.manufacturer}</span> <span>{h.modelNumber}</span>
              <span className="text-xs text-fg-2 ml-2">{h.description}</span>
              {h.discontinued && <span className="ml-2 text-[10px] font-bold uppercase bg-status-danger-bg px-1.5 rounded">Discontinued</span>}
            </span>
            <span className="text-xs tabular-nums text-fg-2 text-right">
              {money(h.cost)}{h.pricedFrom ? ` · ${h.pricedFrom}` : ''}{h.priceDate ? ` · ${h.priceDate}` : ''}
            </span>
          </button>
        ))}
        {!loading && searchable && hits.length === 0 && !err && (
          <div className="px-3 py-2 text-xs text-fg-3">No catalog match.</div>
        )}
      </div>
      <button className="w-full flex items-center gap-2 px-3 py-2 text-xs text-accent border-t border-border hover:bg-surface"
        onClick={() => onCustom(term.trim())}>
        <PenLine size={12} /> Not in the catalog? Add a custom product{term.trim() ? ` “${term.trim()}”` : ''} (all pricing fields and a quote file required)
      </button>
    </div>,
    document.body,
  )}</span>;
}
