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
