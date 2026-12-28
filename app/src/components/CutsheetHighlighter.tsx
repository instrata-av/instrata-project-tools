// In-app cutsheet viewer for the highlight layer. Two ways to highlight:
//   * drag on a page to draw a box (click a box to remove it);
//   * search the sheet's text (spec §10.2): step through the matches, skip
//     any that are wrong, then Highlight all (or Highlight this).
// Boxes are saved on the submittal line as you go, in 0-1 page coordinates,
// and printed onto a copy of the sheet at export. The file is never changed.
// Long sheets render page by page as they scroll into view.

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  X, Loader2, ZoomIn, ZoomOut, Highlighter, AlertTriangle, Trash2, Search, ChevronUp, ChevronDown, Ban, Check,
} from 'lucide-react';
import type { PDFDocumentLoadingTask, PDFPageProxy, PageViewport } from 'pdfjs-dist';
import type { CutsheetHighlights, HighlightBox, SubmittalItem } from '../types';
import { fetchCutsheetSource } from '../utils/cutsheetSource';
import { withBoxes } from '../utils/cutsheetHighlights';
import {
  buildPageText, canvasMeasure, isCovered, modelSuggestions, searchPages,
  type MatchBox, type PageText, type PageTextItem, type SearchMatch,
} from '../utils/pdfSearch';

interface Props {
  item: SubmittalItem;
  /** Every line on this cutsheet file (spec §10.3), item included. Each line
   *  owns its highlights; a picker chooses which line you're highlighting. */
  group?: SubmittalItem[];
  projectId: string;
  editable: boolean;
  /** Why it's read-only, shown in the toolbar. */
  readOnlyReason?: string;
  onSave: (lineId: string, highlights: CutsheetHighlights | null) => void;
  onClose: () => void;
}

// Loaded on first open only: pdf.js is large and most visits never need it.
async function loadPdfJs() {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  // ?v=2: browsers cached this file when nginx served it with the wrong type
  // (Dec 28). The query gives it a fresh cache entry; bump it if that recurs.
  pdfjs.GlobalWorkerOptions.workerSrc = `${worker.default}?v=2`;
  return pdfjs;
}

const ZOOMS = [0.75, 1, 1.25, 1.5, 2];
const BASE_WIDTH = 820;

/** A match's state for display. */
type MatchState = 'open' | 'current' | 'skipped' | 'done';

export function CutsheetHighlighter({ item, group: groupProp, projectId, editable, readOnlyReason, onSave, onClose }: Props) {
  const group = groupProp && groupProp.length ? groupProp : [item];
  const [activeId, setActiveId] = useState(item.id);
  const active = group.find((g) => g.id === activeId) ?? item;
  const [pages, setPages] = useState<PDFPageProxy[] | null>(null);
  const [fileRef, setFileRef] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoomIdx, setZoomIdx] = useState(1);
  const [boxes, setBoxes] = useState<HighlightBox[]>(item.cutsheetHighlights?.boxes ?? []);
  const [storedRef, setStoredRef] = useState<string | undefined>(item.cutsheetHighlights?.fileRef);

  // Search state.
  const [query, setQuery] = useState('');
  const [exact, setExact] = useState(false);
  const [matches, setMatches] = useState<SearchMatch[] | null>(null);
  const [searchedFor, setSearchedFor] = useState('');
  const [current, setCurrent] = useState(0);
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [reading, setReading] = useState<{ done: number; total: number } | null>(null);
  const [noText, setNoText] = useState(false);
  const textRef = useRef<PageText[] | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let task: PDFDocumentLoadingTask | null = null;
    let cancelled = false;
    (async () => {
      try {
        const [{ bytes, fileRef: ref }, pdfjs] = await Promise.all([
          fetchCutsheetSource(item, projectId, 'submittal_highlight'),
          loadPdfJs(),
        ]);
        if (cancelled) return;
        // pdf.js takes ownership of the buffer; hand it a copy.
        task = pdfjs.getDocument({ data: bytes.slice() });
        const doc = await task.promise;
        const loaded = await Promise.all(Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1)));
        if (cancelled) return;
        setFileRef(ref);
        setPages(loaded);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
      void task?.destroy();
    };
    // Load once per open; the item's source doesn't change while it's open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Esc in the search box clears the search instead of closing.
      if (e.key === 'Escape' && document.activeElement !== inputRef.current) onClose();
    };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [onClose]);

  const stale = !!fileRef && boxes.length > 0 && storedRef !== undefined && storedRef !== fileRef;
  // The other lines' highlights on this file, shown lighter for context.
  const otherBoxes = fileRef
    ? group.filter((g) => g.id !== active.id && g.cutsheetHighlights?.fileRef === fileRef)
      .flatMap((g) => g.cutsheetHighlights!.boxes)
    : [];
  const switchLine = (id: string) => {
    const next = group.find((g) => g.id === id);
    if (!next) return;
    setActiveId(id);
    setBoxes(next.cutsheetHighlights?.boxes ?? []);
    setStoredRef(next.cutsheetHighlights?.fileRef);
  };
  const offPage = pages ? boxes.filter((b) => b.page > pages.length).length : 0;
  const canDraw = editable && !!fileRef && !stale;

  const save = (next: HighlightBox[]) => {
    if (!fileRef) return;
    setBoxes(next);
    setStoredRef(next.length ? fileRef : undefined);
    onSave(active.id, withBoxes(fileRef, next));
  };

  const keepStale = () => save(boxes.filter((b) => !pages || b.page <= pages.length));
  const clearAll = () => {
    if (!window.confirm(`Remove all ${boxes.length} highlight${boxes.length === 1 ? '' : 's'} from this line?`)) return;
    save([]);
  };

  // ── Search ──────────────────────────────────────────────────────────────
  /** Read every page's text once per open (progress shown on long sheets). */
  const readText = async (): Promise<PageText[]> => {
    if (textRef.current) return textRef.current;
    if (!pages) return [];
    const out: PageText[] = [];
    setReading({ done: 0, total: pages.length });
    for (let i = 0; i < pages.length; i++) {
      const tc = await pages[i].getTextContent();
      const items = tc.items.filter((x): x is typeof x & PageTextItem => 'str' in x);
      out.push(buildPageText(i + 1, pages[i].view, items));
      if (i % 5 === 4 || i === pages.length - 1) setReading({ done: i + 1, total: pages.length });
    }
    setReading(null);
    textRef.current = out;
    setNoText(out.every((p) => !p.text.trim()));
    return out;
  };

  const jumpTo = (m: SearchMatch | undefined) => {
    if (!m) return;
    // The match outline is in the page overlay, which renders before the page
    // image does; scroll it to the middle of the view.
    requestAnimationFrame(() => {
      const el = scrollRef.current?.querySelector(`[data-match="${CSS.escape(m.id)}"]`);
      el?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
    });
  };

  const runSearch = async (q: string, exactNow = exact) => {
    const text = q.trim();
    setQuery(q);
    if (!text) { setMatches(null); setSearchedFor(''); return; }
    const pagesText = await readText();
    const found = searchPages(pagesText, text, { exact: exactNow, measure: canvasMeasure() });
    setMatches(found);
    setSearchedFor(text);
    setCurrent(0);
    setSkipped(new Set());
    jumpTo(found[0]);
  };

  const step = (dir: 1 | -1) => {
    if (!matches?.length) return;
    const next = (current + dir + matches.length) % matches.length;
    setCurrent(next);
    jumpTo(matches[next]);
  };

  const onSearchKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (matches && query.trim() === searchedFor) step(e.shiftKey ? -1 : 1);
      else void runSearch(query);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (query || matches) { setQuery(''); setMatches(null); setSearchedFor(''); }
      else inputRef.current?.blur();
    }
  };

  const covered = (m: SearchMatch) => m.boxes.every((b) => isCovered(b, boxes));
  const stateOf = (m: SearchMatch, i: number): MatchState =>
    covered(m) ? 'done' : skipped.has(m.id) ? 'skipped' : i === current ? 'current' : 'open';

  const toHighlights = (list: SearchMatch[]): HighlightBox[] => {
    const added: HighlightBox[] = [];
    for (const m of list) {
      for (const b of m.boxes) {
        if (isCovered(b, [...boxes, ...added])) continue;
        added.push({ ...b, source: 'search' });
      }
    }
    return added;
  };
  const highlightOne = () => {
    const m = matches?.[current];
    if (!m || !canDraw) return;
    save([...boxes, ...toHighlights([m])]);
    setSkipped((s) => { const n = new Set(s); n.delete(m.id); return n; });
  };
  const highlightAll = () => {
    if (!matches || !canDraw) return;
    save([...boxes, ...toHighlights(matches.filter((m) => !skipped.has(m.id)))]);
  };
  const toggleSkip = (m: SearchMatch | undefined) => {
    if (!m) return;
    setSkipped((s) => { const n = new Set(s); if (n.has(m.id)) n.delete(m.id); else n.add(m.id); return n; });
  };

  const suggestions = modelSuggestions([active.model, ...group.filter((g) => g.id !== active.id).map((g) => g.model)]);
  const pendingCount = matches ? matches.filter((m) => !skipped.has(m.id) && !covered(m)).length : 0;
  const doneCount = matches ? matches.filter(covered).length : 0;
  const currentMatch = matches?.[current];
  const zoom = ZOOMS[zoomIdx];

  return createPortal(
    <div className="fixed inset-0 z-50 flex flex-col" style={{ background: '#4a4f5c' }} role="dialog" aria-label="Cutsheet highlights">
      <div className="flex items-center gap-3 px-4 py-2.5 bg-surface-2 border-b border-border shadow">
        <Highlighter size={16} className="text-orange shrink-0" />
        <div className="min-w-0">
          <div className="text-sm font-semibold text-accent truncate flex items-center gap-2">
            {group.length > 1 ? (
              <label className="inline-flex items-center gap-1.5">
                <span className="text-xs font-normal text-text-secondary">Highlighting for</span>
                <select
                  value={active.id}
                  onChange={(e) => switchLine(e.target.value)}
                  className="text-sm font-semibold text-accent bg-surface border border-border rounded px-1.5 py-0.5"
                  aria-label="Line you're highlighting for"
                >
                  {group.map((g) => <option key={g.id} value={g.id}>{g.manufacturer} {g.model}{g.ownerFurnished ? ' (OFE)' : ''}</option>)}
                </select>
                <span className="text-[11px] font-normal text-text-secondary">· shared by {group.length} lines</span>
              </label>
            ) : <>{item.manufacturer} {item.model}</>}
          </div>
          <div className="text-[11px] text-text-secondary truncate">
            {canDraw
              ? 'Search the sheet, or drag on it to highlight. Click a highlight to remove it.'
              : !editable ? (readOnlyReason ?? 'Read-only') : ' '}
          </div>
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <span className="text-xs text-text-secondary mr-2">
            {boxes.length} highlight{boxes.length === 1 ? '' : 's'}
            {pages ? ` · ${pages.length} page${pages.length === 1 ? '' : 's'}` : ''}
          </span>
          <button
            className="p-1.5 rounded hover:bg-surface text-text-secondary disabled:opacity-40"
            onClick={() => setZoomIdx((z) => Math.max(0, z - 1))}
            disabled={zoomIdx === 0}
            title="Zoom out"
          ><ZoomOut size={16} /></button>
          <span className="text-xs w-10 text-center tabular-nums">{Math.round(zoom * 100)}%</span>
          <button
            className="p-1.5 rounded hover:bg-surface text-text-secondary disabled:opacity-40"
            onClick={() => setZoomIdx((z) => Math.min(ZOOMS.length - 1, z + 1))}
            disabled={zoomIdx === ZOOMS.length - 1}
            title="Zoom in"
          ><ZoomIn size={16} /></button>
          {editable && boxes.length > 0 && !stale && (
            <button className="btn-secondary text-xs ml-2" onClick={clearAll}>
              <Trash2 size={12} /> Clear all
            </button>
          )}
          <button className="btn-primary text-xs ml-2" onClick={onClose}>Done</button>
          <button className="p-1.5 rounded hover:bg-surface text-text-secondary" onClick={onClose} title="Close">
            <X size={18} />
          </button>
        </div>
      </div>

      {/* Search bar */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 bg-surface border-b border-border">
        <div className="flex items-center gap-2 bg-surface-2 border border-border rounded-lg px-2.5 py-1.5 w-[340px] focus-within:border-accent">
          <Search size={14} className="text-text-secondary shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onSearchKey}
            placeholder="Search the sheet: model, part number, color…"
            className="flex-1 bg-transparent text-sm outline-none min-w-0"
            disabled={!pages}
            aria-label="Search the cutsheet"
          />
          {(query || matches) && (
            <button className="text-text-secondary hover:text-accent" onClick={() => { setQuery(''); setMatches(null); setSearchedFor(''); }} title="Clear search">
              <X size={14} />
            </button>
          )}
        </div>
        <button className="btn-secondary text-xs" disabled={!pages || !query.trim()} onClick={() => void runSearch(query)}>Search</button>
        <label className="inline-flex items-center gap-1.5 text-xs text-fg-2 cursor-pointer" title="Off: ignores case, spaces, hyphens, slashes and dots. On: ignores case only.">
          <input
            type="checkbox"
            className="accent-orange"
            checked={exact}
            onChange={(e) => { setExact(e.target.checked); if (searchedFor) void runSearch(searchedFor, e.target.checked); }}
          />
          Exact
        </label>
        {!matches && suggestions.length > 0 && (
          <div className="flex items-center gap-1.5 text-xs text-fg-2">
            Suggested:
            {suggestions.map((sug) => (
              <button
                key={sug}
                className="font-mono px-2 py-0.5 rounded-full border border-border bg-surface-2 hover:border-accent hover:text-accent"
                onClick={() => void runSearch(sug)}
                disabled={!pages}
              >{sug}</button>
            ))}
          </div>
        )}
        {reading && (
          <span className="text-xs text-fg-2 inline-flex items-center gap-1.5">
            <Loader2 size={12} className="animate-spin" /> Searching {reading.done} of {reading.total} pages…
          </span>
        )}
        {matches && !reading && (
          <div className="flex items-center gap-2 text-xs">
            <span className="font-semibold text-accent">
              {noText ? 'This sheet has no searchable text; draw highlights by hand.'
                : matches.length === 0 ? `No matches for "${searchedFor}"`
                : `${matches.length} found`}
            </span>
            {matches.length > 0 && (
              <>
                <span className="text-fg-2 tabular-nums">{current + 1} of {matches.length}</span>
                <button className="p-1 rounded hover:bg-surface-2 text-fg-2" onClick={() => step(-1)} title="Previous (Shift+Enter)"><ChevronUp size={16} /></button>
                <button className="p-1 rounded hover:bg-surface-2 text-fg-2" onClick={() => step(1)} title="Next (Enter)"><ChevronDown size={16} /></button>
                {canDraw && currentMatch && !covered(currentMatch) && (
                  <>
                    <button className="btn-secondary text-xs" onClick={() => toggleSkip(currentMatch)}>
                      {skipped.has(currentMatch.id) ? <><Check size={12} /> Keep</> : <><Ban size={12} /> Skip</>}
                    </button>
                    <button className="btn-secondary text-xs" onClick={highlightOne}><Highlighter size={12} /> Highlight this</button>
                  </>
                )}
                {canDraw && (
                  <button className="btn-primary text-xs" disabled={pendingCount === 0} onClick={highlightAll}>
                    <Highlighter size={12} /> Highlight all{pendingCount ? ` (${pendingCount})` : ''}
                  </button>
                )}
                {doneCount > 0 && <span className="text-green-700">{doneCount} highlighted</span>}
              </>
            )}
          </div>
        )}
      </div>

      {stale && (
        <div className="flex items-start gap-2 px-4 py-2.5 bg-amber-50 border-b border-amber-200 text-[13px] text-amber-900">
          <AlertTriangle size={16} className="shrink-0 mt-0.5" />
          <div className="flex-1">
            <strong>Cutsheet changed — check these highlights.</strong>{' '}
            They were drawn on a different file than the one attached now, so they won't print until you keep them.
            {offPage > 0 && ` ${offPage} ${offPage === 1 ? 'is on a page' : 'are on pages'} this file doesn't have and will be dropped.`}
          </div>
          {editable && (
            <div className="flex gap-2 shrink-0">
              <button className="btn-primary text-xs" onClick={keepStale}>Keep them</button>
              <button className="btn-secondary text-xs" onClick={() => save([])}>Clear them</button>
            </div>
          )}
        </div>
      )}

      <div className="flex-1 flex min-h-0">
        <div ref={scrollRef} className="flex-1 overflow-auto py-6" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
          {error ? (
            <div className="mx-auto max-w-md bg-surface-2 rounded-lg p-5 text-sm text-red-600">
              Couldn't open the cutsheet: {error}
            </div>
          ) : !pages ? (
            <div className="flex justify-center text-white/90 text-sm gap-2 items-center pt-20">
              <Loader2 size={16} className="animate-spin" /> Loading cutsheet…
            </div>
          ) : (
            <div className="flex flex-col items-center gap-5">
              {pages.map((page, i) => (
                <PageView
                  key={i}
                  page={page}
                  pageNumber={i + 1}
                  zoom={zoom}
                  boxes={boxes}
                  otherBoxes={otherBoxes}
                  stale={stale}
                  canDraw={canDraw}
                  scrollRoot={scrollRef}
                  matches={(matches ?? []).map((m, idx) => ({ m, state: stateOf(m, idx) })).filter(({ m }) => m.page === i + 1)}
                  onAdd={(b) => save([...boxes, b])}
                  onRemove={(b) => save(boxes.filter((x) => x !== b))}
                />
              ))}
            </div>
          )}
        </div>

        {/* Results list: preview every match before highlighting. */}
        {matches && matches.length > 0 && (
          <aside className="w-72 shrink-0 bg-surface-2 border-l border-border overflow-y-auto">
            <div className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-fg-2 border-b border-border">
              {matches.length} matches for “{searchedFor}”
            </div>
            <ul className="divide-y divide-border">
              {matches.map((m, idx) => {
                const st = stateOf(m, idx);
                const [pre, hit, post] = splitSnippet(m.snippet);
                return (
                  <li
                    key={m.id}
                    className={`px-3 py-2 text-xs cursor-pointer ${idx === current ? 'bg-orange/10' : 'hover:bg-surface'} ${st === 'skipped' ? 'opacity-50' : ''}`}
                    onClick={() => { setCurrent(idx); jumpTo(m); }}
                  >
                    <div className="flex items-center gap-2 mb-0.5">
                      <span className="font-mono text-fg-2">p.{m.page}</span>
                      {st === 'done' && <span className="text-green-700 font-medium">Highlighted</span>}
                      {st === 'skipped' && <span className="text-fg-2 font-medium">Skipped</span>}
                      {canDraw && st !== 'done' && (
                        <button
                          className="ml-auto text-fg-2 hover:text-accent"
                          onClick={(e) => { e.stopPropagation(); toggleSkip(m); }}
                          title={skipped.has(m.id) ? 'Keep this match' : 'Skip this match'}
                        >
                          {skipped.has(m.id) ? <Check size={13} /> : <Ban size={13} />}
                        </button>
                      )}
                    </div>
                    <div className="text-fg-2 break-words">
                      {pre}<mark className="bg-yellow-200 text-fg rounded px-0.5">{hit}</mark>{post}
                    </div>
                  </li>
                );
              })}
            </ul>
          </aside>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** "…before[[hit]]after…" → [before, hit, after]. */
function splitSnippet(s: string): [string, string, string] {
  const a = s.indexOf('[[');
  const b = s.indexOf(']]', a + 2);
  if (a < 0 || b < 0) return [s, '', ''];
  return [s.slice(0, a), s.slice(a + 2, b), s.slice(b + 2)];
}

interface PageViewProps {
  page: PDFPageProxy;
  pageNumber: number;
  zoom: number;
  boxes: HighlightBox[];
  /** Other lines' highlights on a shared sheet: shown, not editable here. */
  otherBoxes: HighlightBox[];
  stale: boolean;
  canDraw: boolean;
  scrollRoot: React.RefObject<HTMLDivElement | null>;
  matches: { m: SearchMatch; state: MatchState }[];
  onAdd: (box: HighlightBox) => void;
  onRemove: (box: HighlightBox) => void;
}

/** Viewport-pixel rectangle for a stored box. */
function boxToViewport(viewport: PageViewport, view: number[], b: MatchBox) {
  const pw = view[2] - view[0];
  const ph = view[3] - view[1];
  const [ax, ay] = viewport.convertToViewportPoint(view[0] + b.x * pw, view[1] + b.y * ph) as number[];
  const [bx, by] = viewport.convertToViewportPoint(view[0] + (b.x + b.w) * pw, view[1] + (b.y + b.h) * ph) as number[];
  return { left: Math.min(ax, bx), top: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay) };
}

const MATCH_STYLE: Record<MatchState, React.CSSProperties> = {
  open: { outline: '1.5px dashed rgb(37, 99, 235)', background: 'rgba(37, 99, 235, 0.08)' },
  current: { outline: '2.5px solid rgb(246, 141, 46)', background: 'rgba(246, 141, 46, 0.15)', outlineOffset: '2px' },
  skipped: { outline: '1.5px dashed rgba(100, 100, 110, 0.6)' },
  done: { outline: '1.5px dashed rgb(21, 128, 61)' },
};

function PageView({ page, pageNumber, zoom, boxes, otherBoxes, stale, canDraw, scrollRoot, matches, onAdd, onRemove }: PageViewProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  // Only pages near the view are drawn; far ones free their canvas memory.
  const [near, setNear] = useState(pageNumber <= 2);

  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: (BASE_WIDTH / base.width) * zoom });
  const view = page.view;

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => setNear(entries.some((e) => e.isIntersecting)),
      { root: scrollRoot.current, rootMargin: '1200px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [scrollRoot]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !near) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    const task = page.render({
      canvas,
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
    });
    task.promise.catch(() => { /* cancelled by a re-render */ });
    return () => {
      task.cancel();
      // Free the bitmap when the page scrolls far away.
      canvas.width = 0;
      canvas.height = 0;
    };
    // viewport is derived from page + zoom.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, zoom, near]);

  const localPoint = (e: ReactPointerEvent) => {
    const r = overlayRef.current!.getBoundingClientRect();
    return {
      x: Math.min(Math.max(e.clientX - r.left, 0), r.width),
      y: Math.min(Math.max(e.clientY - r.top, 0), r.height),
    };
  };

  const onPointerDown = (e: ReactPointerEvent) => {
    if (!canDraw || e.button !== 0) return;
    const p = localPoint(e);
    overlayRef.current!.setPointerCapture(e.pointerId);
    setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    if (!drag) return;
    const p = localPoint(e);
    setDrag({ ...drag, x1: p.x, y1: p.y });
  };
  const onPointerUp = () => {
    if (!drag) return;
    setDrag(null);
    if (Math.abs(drag.x1 - drag.x0) < 4 || Math.abs(drag.y1 - drag.y0) < 4) return;
    const [ax, ay] = viewport.convertToPdfPoint(drag.x0, drag.y0) as number[];
    const [bx, by] = viewport.convertToPdfPoint(drag.x1, drag.y1) as number[];
    const pw = view[2] - view[0];
    const ph = view[3] - view[1];
    const nx0 = Math.max(0, (Math.min(ax, bx) - view[0]) / pw);
    const ny0 = Math.max(0, (Math.min(ay, by) - view[1]) / ph);
    const nx1 = Math.min(1, (Math.max(ax, bx) - view[0]) / pw);
    const ny1 = Math.min(1, (Math.max(ay, by) - view[1]) / ph);
    onAdd({ page: pageNumber, x: nx0, y: ny0, w: nx1 - nx0, h: ny1 - ny0, source: 'manual' });
  };

  const pageBoxes = boxes.filter((b) => b.page === pageNumber);

  return (
    <div ref={wrapRef} className="relative bg-white shadow-lg" style={{ width: viewport.width, height: viewport.height }}>
      <canvas ref={canvasRef} style={{ width: viewport.width, height: viewport.height, display: 'block' }} />
      <div
        ref={overlayRef}
        className="absolute inset-0"
        style={{ cursor: canDraw ? 'crosshair' : 'default', touchAction: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => setDrag(null)}
      >
        {pageBoxes.map((b, i) => {
          const r = boxToViewport(viewport, view, b);
          return (
            <div
              key={i}
              className={`absolute group ${canDraw ? 'cursor-pointer' : ''}`}
              style={{
                ...r,
                background: stale ? 'rgba(245, 158, 11, 0.18)' : 'rgba(255, 230, 40, 0.42)',
                mixBlendMode: 'multiply',
                outline: stale ? '1.5px dashed rgb(217, 119, 6)' : undefined,
              }}
              title={canDraw ? `Click to remove${b.source === 'imported' ? ' (carried over from the uploaded file)' : ''}` : undefined}
              onPointerDown={(e) => {
                if (!canDraw) return;
                e.stopPropagation();
                onRemove(b);
              }}
            >
              {canDraw && <div className="absolute inset-0 hidden group-hover:block outline outline-2 outline-red-500" />}
            </div>
          );
        })}
        {otherBoxes.filter((b) => b.page === pageNumber).map((b, i) => (
          <div
            key={`o${i}`}
            className="absolute pointer-events-none"
            style={{ ...boxToViewport(viewport, view, b), background: 'rgba(96, 165, 250, 0.22)', mixBlendMode: 'multiply' }}
            title="Another line's highlight"
          />
        ))}
        {/* Search matches: outlines only, so clicks still reach the page. */}
        {matches.map(({ m, state }) => m.boxes.map((b, j) => (
          <div
            key={`${m.id}-${j}`}
            data-match={j === 0 ? m.id : undefined}
            className="absolute pointer-events-none rounded-[2px]"
            style={{ ...boxToViewport(viewport, view, b), ...MATCH_STYLE[state] }}
          />
        )))}
        {drag && (
          <div
            className="absolute border border-amber-500"
            style={{
              left: Math.min(drag.x0, drag.x1), top: Math.min(drag.y0, drag.y1),
              width: Math.abs(drag.x1 - drag.x0), height: Math.abs(drag.y1 - drag.y0),
              background: 'rgba(255, 230, 40, 0.35)',
            }}
          />
        )}
      </div>
      <div className="absolute -left-10 top-0 text-[11px] text-white/80 tabular-nums">p.{pageNumber}</div>
    </div>
  );
}
