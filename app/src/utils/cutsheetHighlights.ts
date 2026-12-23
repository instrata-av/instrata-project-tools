// The highlight layer (Phase C): highlights live on the submittal line and are
// drawn onto a copy of the cutsheet only when the package PDF is built. The
// repository keeps clean manufacturer sheets.

import { BlendMode, rgb, type PDFPage } from 'pdf-lib';
import type { CutsheetHighlights, HighlightBox, SubmittalItem } from '../types';
import { auditCutsheetPdf, extractMarkupBoxes, stripCutsheetMarkups } from './cutsheetMarkupAudit';

/**
 * none:    no highlights on the line.
 * ok:      drawn on the file attached now; they print.
 * stale:   drawn on a different file (the cutsheet was replaced or re-pointed).
 *          They don't print until someone checks them in the viewer.
 * unknown: the current file isn't known yet (still looking it up).
 */
export type HighlightState = 'none' | 'ok' | 'stale' | 'unknown';

export function highlightState(
  item: Pick<SubmittalItem, 'cutsheetHighlights'>,
  currentRef: string | undefined,
): HighlightState {
  const h = item.cutsheetHighlights;
  if (!h || h.boxes.length === 0) return 'none';
  if (currentRef === undefined) return 'unknown';
  return h.fileRef === currentRef ? 'ok' : 'stale';
}

/** The boxes that print for a file: only those drawn on that exact file. */
export function printableBoxes(items: Pick<SubmittalItem, 'cutsheetHighlights'>[], fileRef: string): HighlightBox[] {
  return items.flatMap((i) => (i.cutsheetHighlights?.fileRef === fileRef ? i.cutsheetHighlights.boxes : []));
}

const HIGHLIGHT_YELLOW = rgb(1, 0.9, 0.15);

/** The page area the boxes are measured against: the crop box clipped to the
 *  media box, which is what pdf.js shows in the viewer. */
function visibleBox(page: PDFPage) {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const x0 = Math.max(media.x, crop.x);
  const y0 = Math.max(media.y, crop.y);
  const x1 = Math.min(media.x + media.width, crop.x + crop.width);
  const y1 = Math.min(media.y + media.height, crop.y + crop.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Draw highlighter-style boxes (yellow, multiply) onto a copied cutsheet
 *  page. Boxes are for this page only (caller filters by page number). */
export function drawHighlights(page: PDFPage, boxes: HighlightBox[]): void {
  if (!boxes.length) return;
  const vb = visibleBox(page);
  if (vb.width <= 0 || vb.height <= 0) return;
  for (const b of boxes) {
    page.drawRectangle({
      x: vb.x + b.x * vb.width,
      y: vb.y + b.y * vb.height,
      width: b.w * vb.width,
      height: b.h * vb.height,
      color: HIGHLIGHT_YELLOW,
      opacity: 0.45,
      blendMode: BlendMode.Multiply,
    });
  }
}

export interface PreparedUpload {
  /** What to upload: the cleaned copy when markups were stripped, else the
   *  file as chosen. */
  file: File;
  /** The file's markups as highlight boxes (empty when it had none). */
  boxes: HighlightBox[];
  /** A line for the user when something couldn't be carried over. */
  note?: string;
}

/**
 * Strip-and-convert for a new cutsheet upload: live markups (Bluebeam
 * highlights etc.) become highlight boxes for the line, and only the clean
 * file goes to the repository. A file that can't be cleaned safely (e.g.
 * encrypted) is uploaded as it is, with a note.
 */
export async function prepareCutsheetUpload(file: File): Promise<PreparedUpload> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const audit = await auditCutsheetPdf(bytes);
  if (audit.result !== 'removable') return { file, boxes: [] };

  const [{ boxes, droppedCount }, strip] = await Promise.all([
    extractMarkupBoxes(bytes),
    stripCutsheetMarkups(bytes),
  ]);
  if (!strip.bytes) {
    return {
      file,
      boxes: [],
      note: `This file has ${audit.markupCount} markup${audit.markupCount === 1 ? '' : 's'} that couldn't be removed (${strip.skipped ?? 'unknown reason'}). It was uploaded as it is.`,
    };
  }
  const clean = new File([strip.bytes as BlobPart], file.name, { type: 'application/pdf' });
  const note = droppedCount
    ? `${droppedCount} comment${droppedCount === 1 ? '' : 's'} in the file (notes or text boxes) had no highlight to keep and ${droppedCount === 1 ? 'was' : 'were'} removed.`
    : undefined;
  return { file: clean, boxes, note };
}

export function withBoxes(fileRef: string, boxes: HighlightBox[]): CutsheetHighlights | null {
  return boxes.length ? { fileRef, boxes } : null;
}
