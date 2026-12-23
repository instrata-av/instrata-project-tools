// Read-only check of a cutsheet PDF for markups (Bluebeam highlights etc.).
//
// Used by the Repository Markup Audit page to size the cleanup needed before
// the repository can hold clean manufacturer sheets only. Nothing here writes
// to the file.
//
// Two kinds of markup:
//   * Live annotations — highlights, boxes, clouds, notes, etc. stored as
//     annotation objects on the page. Code can strip these without touching
//     the manufacturer's content.
//   * Flattened markups — burned into the page content. Can't be removed
//     cleanly. Not directly detectable, so we look for traces: the file was
//     last saved by Bluebeam, and/or the page uses highlighter-style blending
//     (Multiply / Darken, or a see-through fill). Both are hints, not proof:
//     plenty of manufacturer PDFs use Multiply blending in their artwork.

import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef, PDFStream, type PDFObject } from 'pdf-lib';
import type { HighlightBox } from '../types';

export type AuditResult = 'clean' | 'removable' | 'flattened' | 'unreadable';

export interface MarkupAudit {
  result: AuditResult;
  pages: number;
  /** Live markup annotations, total. */
  markupCount: number;
  /** Count per annotation subtype, e.g. { Highlight: 3, Square: 1 }. */
  markupTypes: Record<string, number>;
  producer: string;
  creator: string;
  /** Producer, creator or file text mentions Bluebeam. */
  bluebeamSaved: boolean;
  /** A page (or a form on it) uses Multiply/Darken blending or a
   *  see-through fill — what a flattened highlighter leaves behind. */
  highlighterBlending: boolean;
  error?: string;
}

// Annotation subtypes people mark up with. Links, form fields and popups
// (the bubble attached to a note) are part of normal documents, not markups.
const MARKUP_SUBTYPES = new Set([
  'Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'Square', 'Circle', 'Polygon',
  'PolyLine', 'Line', 'Ink', 'FreeText', 'Text', 'Stamp', 'Caret',
]);
const HIGHLIGHT_BLEND_MODES = new Set(['Multiply', 'Darken']);

const nameOf = (obj: PDFObject | undefined): string | undefined =>
  obj instanceof PDFName ? obj.decodeText() : undefined;

/** True when an ExtGState dict looks like a highlighter: Multiply/Darken
 *  blending, or a fill that is partly see-through. */
function isHighlighterGState(gs: PDFDict): boolean {
  const bm = gs.get(PDFName.of('BM'));
  const modes = bm instanceof PDFArray
    ? bm.asArray().map((o) => nameOf(o))
    : [nameOf(bm)];
  if (modes.some((m) => m && HIGHLIGHT_BLEND_MODES.has(m))) return true;
  const ca = gs.get(PDFName.of('ca'));
  return ca instanceof PDFNumber && ca.asNumber() > 0 && ca.asNumber() < 1;
}

/** Checks a Resources dict's graphics states, and one level of form
 *  XObjects inside it (flattened markups often land in a form). */
function resourcesHaveHighlighterBlending(doc: PDFDocument, resources: PDFDict | undefined, depth = 0): boolean {
  if (!resources) return false;
  const lookupDict = (o: PDFObject | undefined) => {
    const v = o instanceof PDFRef ? doc.context.lookup(o) : o;
    return v instanceof PDFDict ? v : undefined;
  };
  const gstates = lookupDict(resources.get(PDFName.of('ExtGState')));
  if (gstates) {
    for (const [, val] of gstates.entries()) {
      const gs = lookupDict(val);
      if (gs && isHighlighterGState(gs)) return true;
    }
  }
  if (depth >= 1) return false;
  const xobjects = lookupDict(resources.get(PDFName.of('XObject')));
  if (xobjects) {
    for (const [, val] of xobjects.entries()) {
      const target = val instanceof PDFRef ? doc.context.lookup(val) : val;
      if (!(target instanceof PDFStream)) continue;
      if (nameOf(target.dict.get(PDFName.of('Subtype'))) !== 'Form') continue;
      if (resourcesHaveHighlighterBlending(doc, lookupDict(target.dict.get(PDFName.of('Resources'))), depth + 1)) return true;
    }
  }
  return false;
}

/** Cheap scan of the raw bytes for Bluebeam's name. Catches uncompressed
 *  XMP metadata and Bluebeam's own annotation keys (BSI...). */
function bytesMentionBluebeam(bytes: Uint8Array): boolean {
  // Latin-1 decode keeps byte offsets and never throws.
  const text = new TextDecoder('latin1').decode(bytes);
  return /Bluebeam|BSIColumnData/i.test(text);
}

export async function auditCutsheetPdf(bytes: Uint8Array): Promise<MarkupAudit> {
  const base: MarkupAudit = {
    result: 'unreadable', pages: 0, markupCount: 0, markupTypes: {},
    producer: '', creator: '', bluebeamSaved: false, highlighterBlending: false,
  };
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  } catch (err) {
    return { ...base, error: err instanceof Error ? err.message : String(err) };
  }

  const producer = doc.getProducer() ?? '';
  const creator = doc.getCreator() ?? '';
  const markupTypes: Record<string, number> = {};
  let markupCount = 0;
  let highlighterBlending = false;
  const pages = doc.getPages();

  for (const page of pages) {
    const annots = page.node.Annots();
    if (annots) {
      for (let i = 0; i < annots.size(); i++) {
        const annot = annots.lookupMaybe(i, PDFDict);
        const subtype = annot ? nameOf(annot.get(PDFName.of('Subtype'))) : undefined;
        if (subtype && MARKUP_SUBTYPES.has(subtype)) {
          markupTypes[subtype] = (markupTypes[subtype] ?? 0) + 1;
          markupCount++;
        }
      }
    }
    if (!highlighterBlending) {
      highlighterBlending = resourcesHaveHighlighterBlending(doc, page.node.Resources());
    }
  }

  const bluebeamSaved = /bluebeam/i.test(producer) || /bluebeam/i.test(creator) || bytesMentionBluebeam(bytes);
  // Live markups win: they're removable even if the file also passed through
  // Bluebeam. Otherwise a Bluebeam save is the flattening hint we act on;
  // blending alone is too common in manufacturer artwork to flag by itself.
  const result: AuditResult = markupCount > 0 ? 'removable' : bluebeamSaved ? 'flattened' : 'clean';

  return { result, pages: pages.length, markupCount, markupTypes, producer, creator, bluebeamSaved, highlighterBlending };
}

export interface StripResult {
  /** The cleaned file, or null when nothing was removed or it was skipped. */
  bytes: Uint8Array | null;
  /** Markups removed, per subtype. */
  removed: Record<string, number>;
  removedCount: number;
  pages: number;
  /** Why the file was left alone (encrypted, unreadable, failed check). */
  skipped?: string;
}

/**
 * Remove live markup annotations (highlights, boxes, clouds, notes, ink, …)
 * and their popups from a cutsheet PDF, leaving the manufacturer's content,
 * links and form fields untouched. Read-only on the input; returns new bytes.
 *
 * Verified before returning: the cleaned file must re-open, keep the same
 * page count and show no markups. Encrypted files are skipped: pdf-lib can't
 * re-save them safely.
 */
export async function stripCutsheetMarkups(input: Uint8Array): Promise<StripResult> {
  const empty = (skipped?: string, pages = 0): StripResult => ({ bytes: null, removed: {}, removedCount: 0, pages, skipped });
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(input, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  } catch (err) {
    return empty(`Couldn't read: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (doc.isEncrypted) return empty('Encrypted PDF: replace it with a clean copy by hand', doc.getPageCount());

  const removed: Record<string, number> = {};
  let removedCount = 0;
  let pages: ReturnType<PDFDocument['getPages']>;
  try {
    pages = doc.getPages();
  } catch (err) {
    return empty(`Couldn't read pages: ${err instanceof Error ? err.message : String(err)}`);
  }

  for (const page of pages) {
    const annots = page.node.Annots();
    if (!annots) continue;
    const refs = annots.asArray();
    // First pass: which annotations are markups.
    const drop = new Set<PDFObject>();
    for (const ref of refs) {
      const dict = ref instanceof PDFRef ? doc.context.lookup(ref) : ref;
      if (!(dict instanceof PDFDict)) continue;
      const subtype = nameOf(dict.get(PDFName.of('Subtype')));
      if (subtype && MARKUP_SUBTYPES.has(subtype)) {
        drop.add(ref);
        removed[subtype] = (removed[subtype] ?? 0) + 1;
        removedCount++;
        // The bubble a note opens is its own Popup annotation.
        const popup = dict.get(PDFName.of('Popup'));
        if (popup) drop.add(popup);
      }
    }
    if (drop.size === 0) continue;
    // Popups whose parent markup is going too.
    for (const ref of refs) {
      const dict = ref instanceof PDFRef ? doc.context.lookup(ref) : ref;
      if (!(dict instanceof PDFDict)) continue;
      if (nameOf(dict.get(PDFName.of('Subtype'))) !== 'Popup') continue;
      const parent = dict.get(PDFName.of('Parent'));
      if (parent && drop.has(parent)) drop.add(ref);
    }
    const keep = refs.filter((r) => !drop.has(r));
    if (keep.length) page.node.set(PDFName.of('Annots'), doc.context.obj(keep));
    else page.node.delete(PDFName.of('Annots'));
  }

  if (removedCount === 0) return { bytes: null, removed, removedCount, pages: pages.length };

  const bytes = await doc.save();
  // Verify the result before anyone uploads it.
  const check = await auditCutsheetPdf(bytes);
  if (check.result === 'unreadable' || check.pages !== pages.length || check.markupCount > 0) {
    return {
      ...empty(`Cleaned copy failed its check (${check.result}, ${check.pages}/${pages.length} pages, ${check.markupCount} markups left)`, pages.length),
      removed, removedCount,
    };
  }
  return { bytes, removed, removedCount, pages: pages.length };
}

// Markups that mark a place on the sheet, and so convert into highlight
// boxes. Text-based ones (notes, free text, stamps, carets, plain lines)
// have no box worth keeping and are only counted.
const QUAD_SUBTYPES = new Set(['Highlight', 'Underline', 'StrikeOut', 'Squiggly']);
const RECT_SUBTYPES = new Set(['Square', 'Circle', 'Polygon', 'PolyLine', 'Ink']);

export interface MarkupBoxes {
  /** Boxes in 0-1 coordinates of each page's crop box (PDF orientation). */
  boxes: HighlightBox[];
  /** Markups that had no box to convert (notes, free text, stamps, …). */
  dropped: Record<string, number>;
  droppedCount: number;
}

const numbersOf = (obj: PDFObject | undefined): number[] | undefined => {
  if (!(obj instanceof PDFArray)) return undefined;
  const out = obj.asArray().map((o) => (o instanceof PDFNumber ? o.asNumber() : NaN));
  return out.some((n) => Number.isNaN(n)) ? undefined : out;
};

/**
 * Read the live markups in a cutsheet as highlight boxes, before the file is
 * stripped: highlights/underlines become one box per marked line (their
 * QuadPoints), boxes/clouds/ink become their bounding box. Read-only.
 */
export async function extractMarkupBoxes(bytes: Uint8Array): Promise<MarkupBoxes> {
  const result: MarkupBoxes = { boxes: [], dropped: {}, droppedCount: 0 };
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  } catch {
    return result;
  }
  doc.getPages().forEach((page, idx) => {
    const annots = page.node.Annots();
    if (!annots) return;
    // pdf.js shows the crop box clipped to the media box; match it.
    const media = page.getMediaBox();
    const crop = page.getCropBox();
    const x0 = Math.max(media.x, crop.x);
    const y0 = Math.max(media.y, crop.y);
    const x1 = Math.min(media.x + media.width, crop.x + crop.width);
    const y1 = Math.min(media.y + media.height, crop.y + crop.height);
    const pw = x1 - x0;
    const ph = y1 - y0;
    if (pw <= 0 || ph <= 0) return;

    const push = (xs: number[], ys: number[]) => {
      const bx0 = Math.max(0, (Math.min(...xs) - x0) / pw);
      const by0 = Math.max(0, (Math.min(...ys) - y0) / ph);
      const bx1 = Math.min(1, (Math.max(...xs) - x0) / pw);
      const by1 = Math.min(1, (Math.max(...ys) - y0) / ph);
      if (bx1 - bx0 <= 0.002 || by1 - by0 <= 0.002) return;
      result.boxes.push({ page: idx + 1, x: bx0, y: by0, w: bx1 - bx0, h: by1 - by0, source: 'imported' });
    };

    for (let i = 0; i < annots.size(); i++) {
      const annot = annots.lookupMaybe(i, PDFDict);
      const subtype = annot ? nameOf(annot.get(PDFName.of('Subtype'))) : undefined;
      if (!annot || !subtype || !MARKUP_SUBTYPES.has(subtype)) continue;
      const rect = numbersOf(annot.get(PDFName.of('Rect')));
      if (QUAD_SUBTYPES.has(subtype)) {
        const quads = numbersOf(annot.get(PDFName.of('QuadPoints')));
        if (quads && quads.length >= 8) {
          for (let q = 0; q + 8 <= quads.length; q += 8) {
            const pts = quads.slice(q, q + 8);
            push([pts[0], pts[2], pts[4], pts[6]], [pts[1], pts[3], pts[5], pts[7]]);
          }
          continue;
        }
        if (rect && rect.length === 4) { push([rect[0], rect[2]], [rect[1], rect[3]]); continue; }
      } else if (RECT_SUBTYPES.has(subtype) && rect && rect.length === 4) {
        push([rect[0], rect[2]], [rect[1], rect[3]]);
        continue;
      }
      result.dropped[subtype] = (result.dropped[subtype] ?? 0) + 1;
      result.droppedCount++;
    }
  });
  return result;
}
