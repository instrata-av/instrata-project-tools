import { PDFDocument, PDFPage, PDFFont, PDFImage, StandardFonts, rgb, PageSizes } from 'pdf-lib';
import { sanitizePdfText as sanitize, sanitizePdfRun } from './pdfText';
import type { RFI, Project } from '../types';
import { parseRichBlocks, type RichBlock } from '../lib/richText';
import { downloadRfiImage } from '../lib/rfiAttachments';
import instrataLogoUrl from '../assets/instrata-logo-color.png';
import { fileGeneratedPdf } from '../lib/projectFiles';

// Brand colors (match exportSubmittalPDF)
const NAVY = rgb(0.133, 0.196, 0.431); // #22326E
const ORANGE = rgb(0.965, 0.553, 0.180); // #F68D2E
const WHITE = rgb(1, 1, 1);
const LIGHT_GRAY = rgb(0.94, 0.945, 0.96);
const DARK_GRAY = rgb(0.3, 0.3, 0.35);
const MID_GRAY = rgb(0.5, 0.5, 0.55);
const BLACK = rgb(0.1, 0.1, 0.1);

const PAGE_W = PageSizes.Letter[0]; // 612
const PAGE_H = PageSizes.Letter[1]; // 792
const MARGIN = 54; // 0.75 inch
const CONTENT_W = PAGE_W - MARGIN * 2;

interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
  boldItalic: PDFFont;
}

async function embedFonts(pdfDoc: PDFDocument): Promise<Fonts> {
  return {
    regular: await pdfDoc.embedFont(StandardFonts.Helvetica),
    bold: await pdfDoc.embedFont(StandardFonts.HelveticaBold),
    italic: await pdfDoc.embedFont(StandardFonts.HelveticaOblique),
    boldItalic: await pdfDoc.embedFont(StandardFonts.HelveticaBoldOblique),
  };
}

/** An RFI image ready to draw (null when it couldn't be fetched/decoded). */
interface RFIImage {
  name: string;
  image: PDFImage | null;
}

/** Fetch and embed an RFI's attached images, in order. Never throws. */
async function loadRFIImages(pdfDoc: PDFDocument, rfi: RFI): Promise<RFIImage[]> {
  const out: RFIImage[] = [];
  for (const att of rfi.attachments ?? []) {
    try {
      const bytes = await downloadRfiImage(att.filePath);
      // Sniff the bytes rather than trusting the extension.
      const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
      const isJpg = bytes[0] === 0xff && bytes[1] === 0xd8;
      const image = isPng ? await pdfDoc.embedPng(bytes) : isJpg ? await pdfDoc.embedJpg(bytes) : null;
      out.push({ name: att.fileName, image });
    } catch (err) {
      console.error(`RFI image ${att.fileName} skipped:`, err);
      out.push({ name: att.fileName, image: null });
    }
  }
  return out;
}

// ── Rich text layout ──

interface Word {
  text: string;
  font: PDFFont;
  size: number;
  underline: boolean;
  /** A space separates this word from the previous one. */
  spaceBefore: boolean;
}

function pickFont(fonts: Fonts, bold: boolean, italic: boolean): PDFFont {
  if (bold && italic) return fonts.boldItalic;
  if (bold) return fonts.bold;
  if (italic) return fonts.italic;
  return fonts.regular;
}

/** Split a block's styled runs into words, keeping where the spaces were. */
function blockWords(block: RichBlock, fonts: Fonts): Word[] {
  const words: Word[] = [];
  let pendingSpace = false;
  for (const run of block.runs) {
    const font = pickFont(fonts, run.bold, run.italic);
    for (const piece of sanitizePdfRun(run.text).split(/( )/)) {
      if (piece === ' ') { pendingSpace = words.length > 0; continue; }
      if (!piece) continue;
      words.push({ text: piece, font, size: run.size, underline: run.underline, spaceBefore: pendingSpace });
      pendingSpace = false;
    }
  }
  return words;
}

/** Break a word that is wider than a whole line into pieces that fit. */
function splitLongWord(w: Word, maxWidth: number): Word[] {
  const parts: Word[] = [];
  let cur = '';
  for (const ch of w.text) {
    if (cur && w.font.widthOfTextAtSize(cur + ch, w.size) > maxWidth) {
      parts.push({ ...w, text: cur, spaceBefore: parts.length === 0 ? w.spaceBefore : false });
      cur = ch;
    } else {
      cur += ch;
    }
  }
  if (cur) parts.push({ ...w, text: cur, spaceBefore: parts.length === 0 ? w.spaceBefore : false });
  return parts;
}

function wrapWords(words: Word[], maxWidth: number): Word[][] {
  const lines: Word[][] = [];
  let line: Word[] = [];
  let width = 0;
  for (const raw of words) {
    const pieces = raw.font.widthOfTextAtSize(raw.text, raw.size) > maxWidth ? splitLongWord(raw, maxWidth) : [raw];
    for (const w of pieces) {
      const ww = w.font.widthOfTextAtSize(w.text, w.size);
      const gap = line.length && w.spaceBefore ? w.font.widthOfTextAtSize(' ', w.size) : 0;
      if (line.length && width + gap + ww > maxWidth) {
        lines.push(line);
        line = [{ ...w, spaceBefore: false }];
        width = ww;
      } else {
        line.push(w);
        width += gap + ww;
      }
    }
  }
  if (line.length) lines.push(line);
  return lines;
}

async function fetchImageBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  const buffer = await response.arrayBuffer();
  return new Uint8Array(buffer);
}

function addFooter(page: PDFPage, font: PDFFont, pageNum: number, totalLabel?: string) {
  const y = 30;
  page.drawLine({
    start: { x: MARGIN, y: y + 12 },
    end: { x: PAGE_W - MARGIN, y: y + 12 },
    thickness: 0.5,
    color: LIGHT_GRAY,
  });
  page.drawText(`Page ${pageNum}`, {
    x: PAGE_W - MARGIN - font.widthOfTextAtSize(`Page ${pageNum}`, 8),
    y,
    size: 8,
    font,
    color: MID_GRAY,
  });
  if (totalLabel) {
    page.drawText(totalLabel, { x: MARGIN, y, size: 8, font, color: MID_GRAY });
  }
}

/** Word-wrap text into lines that fit maxWidth. */
function wrapLines(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = sanitize(text).split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(test, size) > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function drawTableRow(
  page: PDFPage,
  y: number,
  cols: { text: string; x: number; w: number }[],
  font: PDFFont,
  size: number,
  color: typeof BLACK,
  bg?: typeof LIGHT_GRAY
) {
  if (bg) {
    page.drawRectangle({ x: MARGIN, y: y - 4, width: CONTENT_W, height: 18, color: bg });
  }
  for (const col of cols) {
    const original = sanitize(col.text);
    let text = original;
    while (font.widthOfTextAtSize(text, size) > col.w - 4 && text.length > 0) {
      text = text.slice(0, -1);
    }
    if (text !== original && text.length > 0) text = text.slice(0, -1) + '…';
    page.drawText(text, { x: col.x, y, size, font, color });
  }
}

async function loadLogo(pdfDoc: PDFDocument): Promise<PDFImage | undefined> {
  try {
    const logoBytes = await fetchImageBytes(instrataLogoUrl);
    return await pdfDoc.embedPng(logoBytes);
  } catch {
    return undefined; // Logo optional
  }
}

/**
 * Render one RFI starting on a fresh page. Intentionally omits status —
 * these documents are client-facing, so internal workflow state (Open /
 * Answered / Closed / Void) stays out of the export.
 * Returns the page number of the last page drawn.
 */
function renderRFI(
  pdfDoc: PDFDocument,
  rfi: RFI,
  project: Project,
  fonts: Fonts,
  logoImage: PDFImage | undefined,
  startPageNum: number,
  images: RFIImage[] = [],
): number {
  const { regular, bold, italic } = fonts;
  const rfiNumber = sanitize(rfi.number);
  const footerLabel = `RFI ${rfiNumber} — ${sanitize(project.number)}`;
  const BOTTOM_LIMIT = MARGIN + 20; // keep clear of the footer rule

  let pageNum = startPageNum + 1;
  let page = pdfDoc.addPage(PageSizes.Letter);

  const newPage = (): number => {
    addFooter(page, regular, pageNum, footerLabel);
    page = pdfDoc.addPage(PageSizes.Letter);
    pageNum++;
    const bandY = PAGE_H - MARGIN;
    page.drawRectangle({ x: 0, y: bandY - 4, width: PAGE_W, height: 40, color: NAVY });
    page.drawText(`Request for Information ${rfiNumber} (continued)`, {
      x: MARGIN,
      y: bandY + 6,
      size: 14,
      font: bold,
      color: WHITE,
    });
    return bandY - 40;
  };

  const ensure = (y: number, needed: number): number =>
    y - needed < BOTTOM_LIMIT ? newPage() : y;

  const drawParagraph = (
    text: string,
    y: number,
    size: number,
    font: PDFFont,
    color: typeof BLACK,
    x = MARGIN,
    maxWidth = CONTENT_W,
  ): number => {
    const lineHeight = size + 4;
    for (const line of wrapLines(text, font, size, maxWidth)) {
      y = ensure(y, lineHeight);
      page.drawText(line, { x, y, size, font, color });
      y -= lineHeight;
    }
    return y;
  };

  /**
   * Draw stored RFI text with its formatting: line breaks, bold / italic /
   * underline, font sizes, bulleted and numbered lists. Legacy plain-text
   * values come through parseRichBlocks with their line breaks intact.
   */
  const BASE = 10;
  const LIST_INDENT = 18;
  const drawRich = (value: string, y: number, color: typeof BLACK): number => {
    for (const block of parseRichBlocks(value)) {
      const indentX = MARGIN + block.indent * LIST_INDENT;
      const maxWidth = CONTENT_W - block.indent * LIST_INDENT;
      const lines = wrapWords(blockWords(block, fonts), maxWidth);
      if (lines.length === 0) {
        // Blank line, or a list item with no text.
        if (block.marker) lines.push([]);
        else { y -= BASE + 4; continue; }
      }
      lines.forEach((line, li) => {
        const maxSize = line.reduce((m, w) => Math.max(m, w.size), block.runs[0]?.size ?? BASE);
        const gap = maxSize < BASE ? maxSize + 4 : BASE + 4;
        y -= Math.max(0, maxSize - BASE); // room for taller text above the baseline
        y = ensure(y, gap);

        if (li === 0 && block.marker) {
          const markerSize = Math.min(maxSize, 12);
          if (block.marker === '•') {
            page.drawCircle({
              x: indentX - 9, y: y + markerSize * 0.32,
              size: block.indent > 1 ? 1.5 : 1.9,
              color, borderColor: color, borderWidth: block.indent > 1 ? 0.6 : 0,
              opacity: block.indent > 1 ? 0 : 1, borderOpacity: 1,
            });
          } else {
            const mw = regular.widthOfTextAtSize(block.marker, markerSize);
            page.drawText(block.marker, { x: indentX - 4 - mw, y, size: markerSize, font: regular, color });
          }
        }

        let x = indentX;
        line.forEach((w, wi) => {
          const space = wi > 0 && w.spaceBefore ? w.font.widthOfTextAtSize(' ', w.size) : 0;
          const ww = w.font.widthOfTextAtSize(w.text, w.size);
          if (w.underline) {
            const prevUnderlined = wi > 0 && line[wi - 1].underline;
            const startX = prevUnderlined ? x : x + space;
            page.drawLine({
              start: { x: startX, y: y - 1.6 }, end: { x: x + space + ww, y: y - 1.6 },
              thickness: Math.max(0.5, w.size / 18), color,
            });
          }
          x += space;
          page.drawText(w.text, { x, y, size: w.size, font: w.font, color });
          x += ww;
        });
        y -= gap;
      });
    }
    return y;
  };

  /** Attached images, each scaled to fit the column, with a figure caption. */
  const MAX_IMG_H = 380;
  const CAPTION_H = 32; // gap + caption + spacing below an image
  const MIN_SHRUNK_H = 180;
  /** Image size at full column fit (never upscaled past ~1 px per point). */
  const fitSize = (img: PDFImage) => {
    const scale = Math.min(1, CONTENT_W / img.width, MAX_IMG_H / img.height);
    return { w: img.width * scale, h: img.height * scale };
  };
  /** Smallest height an image may shrink to so it stays on the current page. */
  const minFitH = (h: number) => Math.min(h, Math.max(MIN_SHRUNK_H, h * 0.6));
  const drawImages = (y: number): number => {
    if (images.length === 0) return y;
    // Keep the heading with the first image instead of stranding it.
    const first = images[0].image;
    const firstH = first ? minFitH(fitSize(first).h) : 0;
    y = ensure(y, 28 + firstH + CAPTION_H);
    page.drawRectangle({ x: MARGIN, y, width: CONTENT_W, height: 0.75, color: LIGHT_GRAY });
    y -= 16;
    page.drawText(images.length === 1 ? 'ATTACHED IMAGE' : 'ATTACHED IMAGES', { x: MARGIN, y, size: 7, font: bold, color: MID_GRAY });
    y -= 12;

    images.forEach((img, i) => {
      const caption = sanitize(`Figure ${i + 1}: ${img.name}`);
      if (!img.image) {
        y = ensure(y, 16);
        page.drawText(`${caption} (image unavailable)`, { x: MARGIN, y: y - 10, size: 8, font: italic, color: MID_GRAY });
        y -= 22;
        return;
      }
      let { w, h } = fitSize(img.image);
      // Not enough room left: shrink to fit if it stays readable, else new page.
      const avail = y - BOTTOM_LIMIT - CAPTION_H;
      if (h > avail) {
        if (avail >= minFitH(h)) {
          w *= avail / h;
          h = avail;
        } else {
          y = newPage();
        }
      }
      const x = MARGIN + (CONTENT_W - w) / 2;
      page.drawImage(img.image, { x, y: y - h, width: w, height: h });
      page.drawRectangle({ x, y: y - h, width: w, height: h, borderColor: LIGHT_GRAY, borderWidth: 0.75 });
      y -= h + 12;
      const cw = italic.widthOfTextAtSize(caption, 8);
      page.drawText(caption, { x: MARGIN + (CONTENT_W - Math.min(cw, CONTENT_W)) / 2, y, size: 8, font: italic, color: MID_GRAY });
      y -= 20;
    });
    return y;
  };

  // ── Header: orange bar, logo, RFI number ──
  page.drawRectangle({ x: 0, y: PAGE_H - 6, width: PAGE_W, height: 6, color: ORANGE });

  if (logoImage) {
    let logoW = 130;
    let logoH = logoImage.height * (logoW / logoImage.width);
    if (logoH > 36) {
      logoH = 36;
      logoW = logoImage.width * (logoH / logoImage.height);
    }
    page.drawImage(logoImage, { x: MARGIN, y: PAGE_H - 30 - logoH, width: logoW, height: logoH });
  }

  const rfiLabel = 'REQUEST FOR INFORMATION';
  page.drawText(rfiLabel, {
    x: PAGE_W - MARGIN - bold.widthOfTextAtSize(rfiLabel, 8),
    y: PAGE_H - 38,
    size: 8,
    font: bold,
    color: MID_GRAY,
  });
  page.drawText(rfiNumber, {
    x: PAGE_W - MARGIN - bold.widthOfTextAtSize(rfiNumber, 20),
    y: PAGE_H - 58,
    size: 20,
    font: bold,
    color: ORANGE,
  });

  // Navy rule under the header
  page.drawRectangle({ x: MARGIN, y: PAGE_H - 78, width: CONTENT_W, height: 1.5, color: NAVY });

  const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const issued = `Issued: ${today}`;
  page.drawText(issued, {
    x: PAGE_W - MARGIN - regular.widthOfTextAtSize(issued, 8),
    y: PAGE_H - 92,
    size: 8,
    font: regular,
    color: MID_GRAY,
  });

  // Project band top sits at y + 21 — keep that below the issued line above.
  let y = PAGE_H - 124;

  // ── Project info band ──
  page.drawRectangle({ x: MARGIN, y: y - 5, width: CONTENT_W, height: 26, color: LIGHT_GRAY });
  page.drawText(sanitize(`Project: ${project.name}`), { x: MARGIN + 8, y: y + 4, size: 9, font: bold, color: NAVY });
  const projNum = sanitize(`No. ${project.number}`);
  page.drawText(projNum, {
    x: PAGE_W - MARGIN - regular.widthOfTextAtSize(projNum, 9) - 8,
    y: y + 4,
    size: 9,
    font: regular,
    color: DARK_GRAY,
  });
  y -= 36;

  // ── Subject with orange accent ──
  page.drawRectangle({ x: MARGIN, y: y - 2, width: 4, height: 16, color: ORANGE });
  y = drawParagraph(sanitize(rfi.subject), y, 14, bold, NAVY, MARGIN + 12, CONTENT_W - 12);
  y -= 10;

  // ── Metadata grid (2 columns) ──
  const col1X = MARGIN;
  const col2X = MARGIN + CONTENT_W / 2 + 8;
  const metaRows: [string, string, string, string][] = [
    ['SPEC SECTION / DRAWING REF', sanitize(rfi.specSection) || '—', 'RESPONSE DUE', sanitize(rfi.responseDue) || '—'],
    ['REQUESTED', sanitize(rfi.createdAt) || '—', 'CLIENT', sanitize(project.client) || '—'],
  ];
  for (const [lLabel, lValue, rLabel, rValue] of metaRows) {
    y = ensure(y, 35);
    page.drawText(lLabel, { x: col1X, y, size: 7, font: bold, color: MID_GRAY });
    page.drawText(rLabel, { x: col2X, y, size: 7, font: bold, color: MID_GRAY });
    y -= 13;
    page.drawText(lValue, { x: col1X, y, size: 10, font: regular, color: DARK_GRAY });
    page.drawText(rValue, { x: col2X, y, size: 10, font: regular, color: DARK_GRAY });
    y -= 22;
  }

  // ── Question / Description ──
  y = ensure(y, 40);
  page.drawRectangle({ x: MARGIN, y, width: CONTENT_W, height: 1.5, color: ORANGE });
  y -= 16;
  page.drawText('QUESTION / DESCRIPTION', { x: MARGIN, y, size: 7, font: bold, color: MID_GRAY });
  y -= 13;
  y = drawRich(rfi.description || '', y, BLACK);
  y -= 8;
  y = drawImages(y);
  y -= 6;

  // ── Response (if answered) ──
  if (rfi.status === 'Answered' && rfi.responseSummary) {
    y = ensure(y, 40);
    page.drawRectangle({ x: MARGIN, y, width: CONTENT_W, height: 1.5, color: NAVY });
    y -= 16;
    page.drawText('RESPONSE', { x: MARGIN, y, size: 7, font: bold, color: NAVY });
    y -= 13;
    y = drawRich(rfi.responseSummary, y, BLACK);
    y -= 8;

    y = ensure(y, 14);
    const byLine = sanitize(`Answered by ${rfi.answeredBy || '—'}${rfi.answeredAt ? ` on ${rfi.answeredAt}` : ''}`);
    page.drawText(byLine, { x: MARGIN, y, size: 8, font: italic, color: MID_GRAY });
  }

  addFooter(page, regular, pageNum, footerLabel);
  return pageNum;
}

function downloadPdf(pdfBytes: Uint8Array, filename: string) {
  const blob = new Blob([pdfBytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Export a single RFI as a client-facing PDF (no internal status shown). */
export async function exportRFIPDF(rfi: RFI, project: Project): Promise<void> {
  const pdfDoc = await PDFDocument.create();
  const fonts = await embedFonts(pdfDoc);
  const logoImage = await loadLogo(pdfDoc);
  const images = await loadRFIImages(pdfDoc, rfi);

  renderRFI(pdfDoc, rfi, project, fonts, logoImage, 0, images);

  const pdfBytes = await pdfDoc.save();
  downloadPdf(pdfBytes, `RFI-${rfi.number} - ${rfi.subject}.pdf`);

  // Fire-and-forget: file a copy into the project's SharePoint folder.
  void fileGeneratedPdf(
    project.id, 'general', 'rfi',
    `RFI-${rfi.number} - ${rfi.subject}.pdf`, pdfBytes,
  );
}

/**
 * Export all open RFIs on a project as a single client-facing package:
 * cover page + summary table + one detail section per RFI. Closed and
 * Void RFIs are excluded.
 */
export async function exportRFILogPDF(rfis: RFI[], project: Project): Promise<void> {
  const openRFIs = rfis
    .filter((r) => r.status !== 'Closed' && r.status !== 'Void')
    .sort((a, b) => a.number.localeCompare(b.number));
  if (openRFIs.length === 0) return;

  const pdfDoc = await PDFDocument.create();
  const fonts = await embedFonts(pdfDoc);
  const logoImage = await loadLogo(pdfDoc);
  const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

  let currentPageNum = 0;

  // ===================== COVER PAGE =====================
  const coverPage = pdfDoc.addPage(PageSizes.Letter);
  currentPageNum++;

  coverPage.drawRectangle({ x: 0, y: PAGE_H - 6, width: PAGE_W, height: 6, color: ORANGE });

  if (logoImage) {
    const logoW = 340;
    const logoScale = logoW / logoImage.width;
    const logoH = logoImage.height * logoScale;
    coverPage.drawImage(logoImage, {
      x: (PAGE_W - logoW) / 2,
      y: PAGE_H - 160 - logoH / 2,
      width: logoW,
      height: logoH,
    });
  }

  coverPage.drawRectangle({ x: MARGIN + 80, y: PAGE_H - 240, width: CONTENT_W - 160, height: 2, color: ORANGE });

  const projectName = sanitize(project.name);
  coverPage.drawText(projectName, {
    x: (PAGE_W - fonts.bold.widthOfTextAtSize(projectName, 22)) / 2,
    y: PAGE_H - 300,
    size: 22,
    font: fonts.bold,
    color: NAVY,
  });

  const logTitle = 'Request for Information Log';
  coverPage.drawText(logTitle, {
    x: (PAGE_W - fonts.regular.widthOfTextAtSize(logTitle, 16)) / 2,
    y: PAGE_H - 330,
    size: 16,
    font: fonts.regular,
    color: DARK_GRAY,
  });

  const countText = `${openRFIs.length} Open RFI${openRFIs.length === 1 ? '' : 's'}`;
  coverPage.drawText(countText, {
    x: (PAGE_W - fonts.italic.widthOfTextAtSize(countText, 11)) / 2,
    y: PAGE_H - 355,
    size: 11,
    font: fonts.italic,
    color: MID_GRAY,
  });

  const detailsY = PAGE_H - 430;
  const detailLines = [
    { label: 'Client:', value: sanitize(project.client) },
    { label: 'Date:', value: today },
    { label: 'Project No.:', value: sanitize(project.number) },
  ];
  for (let i = 0; i < detailLines.length; i++) {
    const d = detailLines[i];
    const y = detailsY - i * 24;
    const labelW = fonts.bold.widthOfTextAtSize(d.label, 11);
    const totalW = labelW + 8 + fonts.regular.widthOfTextAtSize(d.value, 11);
    const startX = (PAGE_W - totalW) / 2;
    coverPage.drawText(d.label, { x: startX, y, size: 11, font: fonts.bold, color: NAVY });
    coverPage.drawText(d.value, { x: startX + labelW + 8, y, size: 11, font: fonts.regular, color: DARK_GRAY });
  }

  coverPage.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: 6, color: ORANGE });
  const footerText = 'Instrata Project Tools — RFI Log';
  coverPage.drawText(footerText, {
    x: (PAGE_W - fonts.italic.widthOfTextAtSize(footerText, 8)) / 2,
    y: 16,
    size: 8,
    font: fonts.italic,
    color: MID_GRAY,
  });

  // ===================== SUMMARY TABLE =====================
  let summaryPage = pdfDoc.addPage(PageSizes.Letter);
  currentPageNum++;
  let sumY = PAGE_H - MARGIN;

  summaryPage.drawRectangle({ x: 0, y: sumY - 4, width: PAGE_W, height: 40, color: NAVY });
  summaryPage.drawText('RFI Summary', { x: MARGIN, y: sumY + 6, size: 18, font: fonts.bold, color: WHITE });
  sumY -= 60;

  const sumCols = [
    { label: 'RFI #', x: MARGIN, w: 64 },
    { label: 'Subject', x: MARGIN + 64, w: 230 },
    { label: 'Spec Section', x: MARGIN + 294, w: 110 },
    { label: 'Response Due', x: MARGIN + 404, w: 100 },
  ];

  const drawSummaryHeader = () => {
    summaryPage.drawRectangle({ x: MARGIN, y: sumY - 4, width: CONTENT_W, height: 18, color: NAVY });
    for (const col of sumCols) {
      summaryPage.drawText(col.label, { x: col.x + 4, y: sumY, size: 8, font: fonts.bold, color: WHITE });
    }
    sumY -= 20;
  };
  drawSummaryHeader();

  for (let i = 0; i < openRFIs.length; i++) {
    if (sumY < MARGIN + 40) {
      addFooter(summaryPage, fonts.regular, currentPageNum, 'RFI Summary');
      summaryPage = pdfDoc.addPage(PageSizes.Letter);
      currentPageNum++;
      sumY = PAGE_H - MARGIN;
      drawSummaryHeader();
    }
    const r = openRFIs[i];
    const bg = i % 2 === 0 ? undefined : LIGHT_GRAY;
    drawTableRow(summaryPage, sumY, [
      { text: r.number, x: sumCols[0].x + 4, w: sumCols[0].w },
      { text: r.subject, x: sumCols[1].x + 4, w: sumCols[1].w },
      { text: r.specSection || '—', x: sumCols[2].x + 4, w: sumCols[2].w },
      { text: r.responseDue || '—', x: sumCols[3].x + 4, w: sumCols[3].w },
    ], fonts.regular, 9, BLACK, bg);
    sumY -= 18;
  }

  summaryPage.drawLine({
    start: { x: MARGIN, y: sumY + 2 },
    end: { x: PAGE_W - MARGIN, y: sumY + 2 },
    thickness: 0.5,
    color: MID_GRAY,
  });
  const totalText = `${openRFIs.length} open RFI${openRFIs.length === 1 ? '' : 's'}`;
  summaryPage.drawText(totalText, {
    x: PAGE_W - MARGIN - fonts.italic.widthOfTextAtSize(totalText, 8),
    y: sumY - 8,
    size: 8,
    font: fonts.italic,
    color: MID_GRAY,
  });
  addFooter(summaryPage, fonts.regular, currentPageNum, 'RFI Summary');

  // ===================== RFI DETAIL PAGES =====================
  for (const rfi of openRFIs) {
    const images = await loadRFIImages(pdfDoc, rfi);
    currentPageNum = renderRFI(pdfDoc, rfi, project, fonts, logoImage, currentPageNum, images);
  }

  const pdfBytes = await pdfDoc.save();
  downloadPdf(pdfBytes, `${project.number} - RFI Log.pdf`);

  // Fire-and-forget: file a copy into the project's SharePoint folder.
  void fileGeneratedPdf(
    project.id, 'general', 'rfi',
    `${project.number} - RFI Log.pdf`, pdfBytes,
  );
}
