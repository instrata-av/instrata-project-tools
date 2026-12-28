// Search to highlight (spec §10.2): find a string in a cutsheet's text layer
// and turn each match into highlight boxes.
//
// Pure functions over pdf.js text items, so they can be tested without a
// browser. Boxes come out in the same coordinates as HighlightBox: 0-1 of the
// page's view box (crop box), PDF orientation, page rotation not applied.

import type { HighlightBox } from '../types';

/** The parts of a pdf.js TextItem we use. */
export interface PageTextItem {
  str: string;
  /** [a, b, c, d, e, f]: text direction, glyph height vector, origin. */
  transform: number[];
  /** Length along the baseline, in user space. */
  width: number;
  height: number;
  hasEOL?: boolean;
}

export interface PageText {
  /** 1-based page number. */
  page: number;
  /** pdf.js page.view: [x0, y0, x1, y1] of the visible page. */
  view: number[];
  items: PageTextItem[];
  /** All items joined, with a space wherever the layout breaks. */
  text: string;
  /** For each char of `text`: which item and char it came from (-1 = a
   *  separator we added). */
  itemAt: Int32Array;
  offAt: Int32Array;
}

export type MatchBox = Omit<HighlightBox, 'source'>;

export interface SearchMatch {
  /** Stable within one search: "page:start". */
  id: string;
  page: number;
  /** One box per line of text the match covers. */
  boxes: MatchBox[];
  /** The match with a little text either side, for the results list. */
  snippet: string;
}

const hypot = Math.hypot;

/** Join a page's text items, adding a space between items unless they sit
 *  right next to each other on the same line (a word split across items). */
export function buildPageText(page: number, view: number[], items: PageTextItem[]): PageText {
  let text = '';
  const itemAt: number[] = [];
  const offAt: number[] = [];
  let prev: PageTextItem | null = null;
  items.forEach((it, idx) => {
    if (prev && text.length) {
      const [, , , , pe, pf] = prev.transform;
      const [, , , , e, f] = it.transform;
      const h = it.height || hypot(it.transform[2], it.transform[3]) || 1;
      const ux = prev.transform[0] / (hypot(prev.transform[0], prev.transform[1]) || 1);
      const uy = prev.transform[1] / (hypot(prev.transform[0], prev.transform[1]) || 1);
      const prevEndX = pe + ux * prev.width;
      const prevEndY = pf + uy * prev.width;
      const sameLine = !prev.hasEOL && Math.abs((f - pf) * ux - (e - pe) * uy) < h * 0.5;
      const touching = sameLine && hypot(e - prevEndX, f - prevEndY) < h * 0.3;
      const hasSpace = /\s$/.test(prev.str) || /^\s/.test(it.str);
      if (!touching && !hasSpace) {
        text += ' ';
        itemAt.push(-1);
        offAt.push(-1);
      }
    }
    for (let i = 0; i < it.str.length; i++) {
      text += it.str[i];
      itemAt.push(idx);
      offAt.push(i);
    }
    prev = it;
  });
  return { page, view, items, text, itemAt: Int32Array.from(itemAt), offAt: Int32Array.from(offAt) };
}

// Loose matching skips these: spaces, hyphens and dashes, slashes, dots, underscores.
const LOOSE_SKIP = /[\s\-\u2010-\u2015/._]/;

/** Fold a string for matching; `index` maps each folded char back. */
function fold(s: string, loose: boolean): { folded: string; index: number[] } {
  let folded = '';
  const index: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (loose && LOOSE_SKIP.test(ch)) continue;
    folded += ch.toLowerCase();
    index.push(i);
  }
  return { folded, index };
}

/** Measures a string's width in any unit (only ratios are used). */
export type Measure = (s: string) => number;

/** Where chars [0, o) end along an item, as a share of its width: measured
 *  when a measure function is given (proportional fonts), else by count. */
function share(it: PageTextItem, o: number, measure?: Measure): number {
  if (o <= 0) return 0;
  if (o >= it.str.length) return 1;
  if (measure) {
    const full = measure(it.str);
    if (full > 0) return measure(it.str.slice(0, o)) / full;
  }
  return o / (it.str.length || 1);
}

/** Box for chars [o0, o1) of one text item, in user space. */
function segmentBox(it: PageTextItem, o0: number, o1: number, measure?: Measure) {
  const [a, b, c, d, e, f] = it.transform;
  const ul = hypot(a, b) || 1;
  const vl = hypot(c, d) || 1;
  const ux = a / ul, uy = b / ul;   // along the baseline
  const vx = c / vl, vy = d / vl;   // up the glyphs
  const h = it.height || vl;
  const s0 = it.width * share(it, o0, measure);
  const s1 = it.width * share(it, o1, measure);
  // A little below the baseline (descenders) to just under the cap height.
  const lo = -0.22 * h, hi = 0.92 * h;
  const xs: number[] = [], ys: number[] = [];
  for (const s of [s0, s1]) {
    for (const t of [lo, hi]) {
      xs.push(e + ux * s + vx * t);
      ys.push(f + uy * s + vy * t);
    }
  }
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys), h };
}

/**
 * Find every occurrence of `query` on the given pages. Loose (the default)
 * ignores case, spaces, hyphens, slashes and dots; exact ignores case only.
 */
export function searchPages(pages: PageText[], query: string, opts: { exact?: boolean; measure?: Measure } = {}): SearchMatch[] {
  const loose = !opts.exact;
  const q = fold(query.trim(), loose).folded;
  if (!q) return [];
  const out: SearchMatch[] = [];

  for (const p of pages) {
    const { folded, index } = fold(p.text, loose);
    let from = 0;
    for (;;) {
      const at = folded.indexOf(q, from);
      if (at < 0) break;
      from = at + q.length;
      const start = index[at];
      const end = index[at + q.length - 1] + 1; // exclusive, in p.text

      // Group the matched chars by text item, then box each run.
      const segs: ReturnType<typeof segmentBox>[] = [];
      let i = start;
      while (i < end) {
        const item = p.itemAt[i];
        if (item < 0) { i++; continue; }
        let j = i;
        while (j < end && p.itemAt[j] === item) j++;
        segs.push(segmentBox(p.items[item], p.offAt[i], p.offAt[j - 1] + 1, opts.measure));
        i = j;
      }
      if (!segs.length) continue;

      // One box per line: merge segments whose vertical middles line up.
      const lines: typeof segs = [];
      for (const s of segs) {
        const mid = (s.y0 + s.y1) / 2;
        const line = lines.find((l) => Math.abs((l.y0 + l.y1) / 2 - mid) < Math.max(l.h, s.h) * 0.4);
        if (line) {
          line.x0 = Math.min(line.x0, s.x0); line.x1 = Math.max(line.x1, s.x1);
          line.y0 = Math.min(line.y0, s.y0); line.y1 = Math.max(line.y1, s.y1);
        } else lines.push({ ...s });
      }

      const [vx0, vy0, vx1, vy1] = p.view;
      const pw = vx1 - vx0, ph = vy1 - vy0;
      const boxes = lines.map((l) => {
        const x = Math.max(0, (l.x0 - vx0) / pw);
        const y = Math.max(0, (l.y0 - vy0) / ph);
        const x1 = Math.min(1, (l.x1 - vx0) / pw);
        const y1 = Math.min(1, (l.y1 - vy0) / ph);
        return { page: p.page, x, y, w: Math.max(0, x1 - x), h: Math.max(0, y1 - y) };
      }).filter((b) => b.w > 0 && b.h > 0);
      if (!boxes.length) continue;

      const before = p.text.slice(Math.max(0, start - 30), start).replace(/\s+/g, ' ');
      const after = p.text.slice(end, end + 30).replace(/\s+/g, ' ');
      out.push({
        id: `${p.page}:${start}`,
        page: p.page,
        boxes,
        snippet: `${start > 30 ? '…' : ''}${before}[[${p.text.slice(start, end)}]]${after}${end + 30 < p.text.length ? '…' : ''}`,
      });
    }
  }
  return out;
}

/** True when an existing highlight already covers most of this box. */
export function isCovered(box: MatchBox, existing: HighlightBox[]): boolean {
  const area = box.w * box.h;
  if (area <= 0) return false;
  return existing.some((e) => {
    if (e.page !== box.page) return false;
    const ix = Math.max(0, Math.min(box.x + box.w, e.x + e.w) - Math.max(box.x, e.x));
    const iy = Math.max(0, Math.min(box.y + box.h, e.y + e.h) - Math.max(box.y, e.y));
    return (ix * iy) / area > 0.6;
  });
}

/** Search suggestions for a model number: as written, and without
 *  punctuation when that differs. */
export function modelSuggestions(models: string[]): string[] {
  const out: string[] = [];
  for (const m of models) {
    const t = m.trim();
    if (!t) continue;
    if (!out.includes(t)) out.push(t);
    const bare = t.replace(/[\s\-/._]+/g, '');
    if (bare !== t && bare.length >= 3 && !out.includes(bare)) out.push(bare);
  }
  return out;
}

/** A browser text measurer (sans-serif): close enough to most cutsheet
 *  fonts to place a match inside a longer run of text. */
export function canvasMeasure(): Measure | undefined {
  if (typeof document === 'undefined') return undefined;
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return undefined;
  ctx.font = '100px Helvetica, Arial, sans-serif';
  return (s: string) => ctx.measureText(s).width;
}
