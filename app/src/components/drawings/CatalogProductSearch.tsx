// Catalog search for the drawing log: search_catalog (manufacturer, model, part,
// aliases, description) plus the discontinued flag, which search_catalog doesn't
// return. Discontinued products show in red so the engineer can replace them.
// The dropdown is portaled to <body> and placed under its anchor, so the log
// grid's scroll container doesn't clip it.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search, Loader2, X } from 'lucide-react';
import { searchCatalogProducts, type CatalogHit } from '../../lib/drawings';

export function CatalogProductSearch({ initial = '', onPick, onClose, placeholder = 'Search the catalog: manufacturer, model, description…' }: {
  initial?: string;
  onPick: (hit: CatalogHit) => void;
  onClose: () => void;
  placeholder?: string;
}) {
  const [term, setTerm] = useState(initial);
  const [hits, setHits] = useState<CatalogHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);

  // Place the dropdown under the anchor (above it near the bottom of the window).
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.current?.getBoundingClientRect();
      const el = box.current;
      if (!a || !el) return;
      const w = el.offsetWidth, h = el.offsetHeight;
      const left = Math.max(8, Math.min(a.left, window.innerWidth - w - 8));
      const below = a.bottom + 4;
      el.style.left = `${left}px`;
      el.style.top = `${below + h > window.innerHeight - 8 ? Math.max(8, a.top - h - 4) : below}px`;
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
  });

  const searchable = term.trim().length >= 2;
  useEffect(() => {
    const t = term.trim();
    if (t.length < 2) return;
    let live = true;
    const timer = setTimeout(() => {
      setLoading(true);
      searchCatalogProducts(t, 20)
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

  return <span ref={anchor}>{createPortal(
    <div ref={box} className="fixed z-[60] w-[560px] bg-surface-2 border border-border rounded-lg shadow-xl">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-border">
        {loading ? <Loader2 size={14} className="animate-spin text-fg-3" /> : <Search size={14} className="text-fg-3" />}
        <input autoFocus value={term} onChange={(e) => setTerm(e.target.value)} placeholder={placeholder}
          className="flex-1 bg-transparent text-sm text-fg focus:outline-none"
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            if (e.key === 'Enter' && hits[active]) { e.preventDefault(); onPick(hits[active]); }
          }} />
        <button onClick={onClose} className="text-fg-3 hover:text-fg" aria-label="Close"><X size={14} /></button>
      </div>
      {err && <div className="px-3 py-2 text-xs text-status-danger-fg">{err}</div>}
      <div className="max-h-72 overflow-auto">
        {(searchable ? hits : []).map((h, i) => (
          <button key={h.id} onMouseEnter={() => setActive(i)} onClick={() => onPick(h)}
            className={`w-full text-left px-3 py-1.5 flex items-baseline gap-2 text-sm ${i === active ? 'bg-surface' : ''} ${h.discontinued ? 'text-status-danger-fg' : 'text-fg'}`}>
            <span className="font-semibold shrink-0">{h.manufacturer}</span>
            <span className="shrink-0">{h.modelNumber}</span>
            <span className="text-xs text-fg-2 truncate">{h.description}</span>
            {h.discontinued && <span className="ml-auto shrink-0 text-[10px] font-bold uppercase bg-status-danger-bg px-1.5 rounded">Discontinued</span>}
          </button>
        ))}
        {!loading && term.trim().length >= 2 && hits.length === 0 && !err && (
          <div className="px-3 py-2 text-xs text-fg-3">No catalog match. Close this and type the manufacturer and model by hand; the row is marked “not in catalog”.</div>
        )}
      </div>
    </div>,
    document.body,
  )}</span>;
}
