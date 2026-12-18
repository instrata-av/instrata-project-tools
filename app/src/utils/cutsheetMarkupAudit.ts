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
