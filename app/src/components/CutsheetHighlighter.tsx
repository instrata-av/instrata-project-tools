// In-app cutsheet viewer for the highlight layer (Phase C). Drag on a page to
// draw a highlight box; click a box to remove it. Boxes are saved on the
// submittal line as you go, in 0-1 page coordinates, and printed onto a copy
// of the sheet at export. The cutsheet file itself is never changed.

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { X, Loader2, ZoomIn, ZoomOut, Highlighter, AlertTriangle, Trash2 } from 'lucide-react';
import type { PDFDocumentLoadingTask, PDFPageProxy, PageViewport } from 'pdfjs-dist';
import type { CutsheetHighlights, HighlightBox, SubmittalItem } from '../types';
import { fetchCutsheetSource } from '../utils/cutsheetSource';
import { withBoxes } from '../utils/cutsheetHighlights';

interface Props {
  item: SubmittalItem;
  projectId: string;
  editable: boolean;
  /** Why it's read-only, shown in the toolbar. */
  readOnlyReason?: string;
  onSave: (highlights: CutsheetHighlights | null) => void;
  onClose: () => void;
}

// Loaded on first open only: pdf.js is large and most visits never need it.
async function loadPdfJs() {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
}

const ZOOMS = [0.75, 1, 1.25, 1.5, 2];
const BASE_WIDTH = 820;

export function CutsheetHighlighter({ item, projectId, editable, readOnlyReason, onSave, onClose }: Props) {
  const [pages, setPages] = useState<PDFPageProxy[] | null>(null);
  const [fileRef, setFileRef] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoomIdx, setZoomIdx] = useState(1);
  const [boxes, setBoxes] = useState<HighlightBox[]>(item.cutsheetHighlights?.boxes ?? []);
  const [storedRef, setStoredRef] = useState<string | undefined>(item.cutsheetHighlights?.fileRef);

  useEffect(() => {
    let task: PDFDocumentLoadingTask | null = null;
    let cancelled = false;
    (async () => {
      try {
        const [{ bytes, fileRef: ref }, pdfjs] = await Promise.all([
          fetchCutsheetSource(item, projectId, 'submittal_highlight'),
          loadPdfJs(),
        ]);
        // pdf.js takes ownership of the buffer; hand it a copy.
        if (cancelled) return;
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
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [onClose]);

  const stale = !!fileRef && boxes.length > 0 && storedRef !== undefined && storedRef !== fileRef;
  const offPage = pages ? boxes.filter((b) => b.page > pages.length).length : 0;
  const canDraw = editable && !!fileRef && !stale;

  const save = (next: HighlightBox[]) => {
    if (!fileRef) return;
    setBoxes(next);
    setStoredRef(next.length ? fileRef : undefined);
    onSave(withBoxes(fileRef, next));
  };

  const keepStale = () => save(boxes.filter((b) => !pages || b.page <= pages.length));
  const clearAll = () => {
    if (!window.confirm(`Remove all ${boxes.length} highlight${boxes.length === 1 ? '' : 's'} from this line?`)) return;
    save([]);
  };

  const zoom = ZOOMS[zoomIdx];

  return createPortal(
    <div className="fixed inset-0 z-50 flex flex-col" style={{ background: '#4a4f5c' }} role="dialog" aria-label="Cutsheet highlights">
      <div className="flex items-center gap-3 px-4 py-2.5 bg-surface-2 border-b border-border shadow">
        <Highlighter size={16} className="text-orange shrink-0" />
        <div className="min-w-0">
          <div className="text-sm font-semibold text-accent truncate">{item.manufacturer} {item.model}</div>
          <div className="text-[11px] text-text-secondary truncate">
            {canDraw
              ? 'Drag on the sheet to highlight. Click a highlight to remove it.'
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

      <div className="flex-1 overflow-auto py-6" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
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
                stale={stale}
                canDraw={canDraw}
                onAdd={(b) => save([...boxes, b])}
                onRemove={(b) => save(boxes.filter((x) => x !== b))}
              />
            ))}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

interface PageViewProps {
  page: PDFPageProxy;
  pageNumber: number;
  zoom: number;
  boxes: HighlightBox[];
  stale: boolean;
  canDraw: boolean;
  onAdd: (box: HighlightBox) => void;
  onRemove: (box: HighlightBox) => void;
}

/** Viewport-pixel rectangle for a stored box. */
function boxToViewport(viewport: PageViewport, view: number[], b: HighlightBox) {
  const pw = view[2] - view[0];
  const ph = view[3] - view[1];
  const [ax, ay] = viewport.convertToViewportPoint(view[0] + b.x * pw, view[1] + b.y * ph) as number[];
  const [bx, by] = viewport.convertToViewportPoint(view[0] + (b.x + b.w) * pw, view[1] + (b.y + b.h) * ph) as number[];
  return { left: Math.min(ax, bx), top: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay) };
}

function PageView({ page, pageNumber, zoom, boxes, stale, canDraw, onAdd, onRemove }: PageViewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: (BASE_WIDTH / base.width) * zoom });
  const view = page.view;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    const task = page.render({
      canvas,
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
    });
    task.promise.catch(() => { /* cancelled by a re-render */ });
    return () => task.cancel();
    // viewport is derived from page + zoom.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, zoom]);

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
    <div className="relative bg-white shadow-lg" style={{ width: viewport.width, height: viewport.height }}>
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
