import { PDFDocument, PDFPage, PDFFont, StandardFonts, rgb, PageSizes } from 'pdf-lib';
import type { Submittal, SubmittalItem, Project, RFI, ProjectChangeOrder } from '../types';
import { rfiExportLines, rfisForItem } from './submittalRfis';
import instrataLogoUrl from '../assets/instrata-logo-color.png';
import { cutsheetLinkKey, fetchCutsheetSource, hasCutsheet } from './cutsheetSource';
import { drawHighlights, printableBoxes } from './cutsheetHighlights';
import { sanitizePdfText as sanitize } from './pdfText';
import { fileGeneratedPdf, type ProjectFile } from '../lib/projectFiles';

// Brand colors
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

/** Draw the navy Table of Contents header band at the top of a TOC page. */
function drawTocHeader(page: PDFPage, fontBold: PDFFont, continued = false) {
  const y = PAGE_H - MARGIN;
  page.drawRectangle({ x: 0, y: y - 4, width: PAGE_W, height: 40, color: NAVY });
  page.drawText(continued ? 'Table of Contents (continued)' : 'Table of Contents', {
    x: MARGIN,
    y: y + 6,
    size: 18,
    font: fontBold,
    color: WHITE,
  });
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
    // Truncate text that's too wide
    while (font.widthOfTextAtSize(text, size) > col.w - 4 && text.length > 0) {
      text = text.slice(0, -1);
    }
    if (text !== original && text.length > 0) text = text.slice(0, -1) + '...';
    page.drawText(text, { x: col.x, y, size, font, color });
  }
}

/** Word-wrap sanitized text to a max width, returning one string per line.
 *  A single token longer than maxW is left intact (drawn slightly over). */
function wrapText(text: string, font: PDFFont, size: number, maxW: number): string[] {
  const words = sanitize(text).split(' ').filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const trial = cur ? `${cur} ${w}` : w;
    if (cur && font.widthOfTextAtSize(trial, size) > maxW) {
      lines.push(cur);
      cur = w;
    } else {
      cur = trial;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

export async function exportSubmittalPDF(
  submittal: Submittal,
  project: Project,
  /** Project RFIs. Those raised on a line item (submittalItemId) print under
   *  the item, after its note. */
  rfis: RFI[] = [],
  opts: {
    /** All revisions of the project's package, for the cover's revision
     *  history (only revisions up to this one are listed). */
    revisions?: Submittal[];
    /** Line lineage across revisions (utils/submittalRfis buildLineage), so
     *  RFIs raised on an earlier revision's line print here too. */
    lineage?: (itemId: string) => string[];
    /** The project's synced change orders, so lines a CO put in the package
     *  print tagged with it ("AVCO-1 · Pending" until D-Tools approves it). */
    changeOrders?: ProjectChangeOrder[];
  } = {},
): Promise<ProjectFile | null> {
  console.log('[PDF Export] Starting export for:', submittal.title);
  const pdfDoc = await PDFDocument.create();
  console.log('[PDF Export] PDFDocument created');
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontItalic = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);

  // Load logo
  let logoImage;
  try {
    const logoBytes = await fetchImageBytes(instrataLogoUrl);
    logoImage = await pdfDoc.embedPng(logoBytes);
  } catch {
    // Logo optional
  }

  const sortedItems = [...submittal.items].sort((a, b) => a.sortOrder - b.sortOrder);
  const coStatusOf = (n: string) => opts.changeOrders?.find((c) => c.number === n)?.status;
  const thisRevNumber = submittal.revNumber ?? 0;
  /** Change orders applied in a revision (from its lines' marks), labelled
   *  "(pending)" while D-Tools hasn't approved them. */
  const cosAppliedIn = (rev: Submittal): string[] => {
    const seen = new Set<string>();
    for (const l of [...rev.items, ...(rev.removedItems ?? [])]) {
      for (const m of l.coMarks ?? []) {
        if (m.co !== 'BoM' && (m.rev ?? rev.revNumber ?? 0) === (rev.revNumber ?? 0)) seen.add(m.co);
      }
    }
    return [...seen]
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map((n) => (coStatusOf(n) === 'Pending' ? `${n} (pending)` : n));
  };
  const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

  // Track page numbers for cutsheets (will be filled after all pages created)
  let currentPageNum = 0;
  const cutsheetPageMap: { item: SubmittalItem; startPage: number }[] = [];

  // ===================== COVER PAGE =====================
  const coverPage = pdfDoc.addPage(PageSizes.Letter);
  currentPageNum++;

  // Orange accent bar at top
  coverPage.drawRectangle({ x: 0, y: PAGE_H - 6, width: PAGE_W, height: 6, color: ORANGE });

  // Large centered logo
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

  // Thin orange divider below logo
  coverPage.drawRectangle({ x: MARGIN + 80, y: PAGE_H - 240, width: CONTENT_W - 160, height: 2, color: ORANGE });

  // Project name — wrap onto multiple centered lines if it's too wide for the
  // page (long names previously overflowed the margin and got clipped).
  const projectNameSize = 22;
  const projectNameLineH = projectNameSize + 4;
  const projectNameLines = wrapText(project.name, fontBold, projectNameSize, CONTENT_W);
  const projectNameTopY = PAGE_H - 300;
  projectNameLines.forEach((line, i) => {
    const lineW = fontBold.widthOfTextAtSize(line, projectNameSize);
    coverPage.drawText(line, {
      x: (PAGE_W - lineW) / 2,
      y: projectNameTopY - i * projectNameLineH,
      size: projectNameSize,
      font: fontBold,
      color: NAVY,
    });
  });
  const projectNameBottomY = projectNameTopY - (projectNameLines.length - 1) * projectNameLineH;

  // Submittal title — also wrapped, and positioned relative to the (possibly
  // multi-line) project name so the two never collide.
  const titleSize = 16;
  const titleLineH = titleSize + 4;
  const titleLines = wrapText(submittal.title, fontRegular, titleSize, CONTENT_W);
  const titleTopY = projectNameBottomY - 30;
  titleLines.forEach((line, i) => {
    const lineW = fontRegular.widthOfTextAtSize(line, titleSize);
    coverPage.drawText(line, {
      x: (PAGE_W - lineW) / 2,
      y: titleTopY - i * titleLineH,
      size: titleSize,
      font: fontRegular,
      color: DARK_GRAY,
    });
  });
  const titleBottomY = titleTopY - (titleLines.length - 1) * titleLineH;

  // Revision
  const revLabel = submittal.revNumber !== undefined ? `Rev ${submittal.revNumber}` : submittal.revision;
  const revText = sanitize(`${revLabel}${submittal.status === 'Draft' ? ' (Draft)' : ''}`);
  const revY = titleBottomY - 25;
  const revW = fontItalic.widthOfTextAtSize(revText, 11);
  coverPage.drawText(revText, {
    x: (PAGE_W - revW) / 2,
    y: revY,
    size: 11,
    font: fontItalic,
    color: MID_GRAY,
  });

  // Change orders this revision takes in.
  const includedCos = cosAppliedIn(submittal);
  if (includedCos.length) {
    const coText = sanitize(`Includes ${includedCos.join(', ')}`);
    const coLines = wrapText(coText, fontRegular, 10, CONTENT_W - 60);
    coLines.forEach((line, i) => {
      coverPage.drawText(line, {
        x: (PAGE_W - fontRegular.widthOfTextAtSize(line, 10)) / 2, y: revY - 18 - i * 13, size: 10, font: fontRegular, color: ORANGE,
      });
    });
  }

  // Details section — flows below the revision so a tall header block pushes it
  // down instead of overlapping.
  const detailsY = revY - 75 - (includedCos.length ? 10 : 0);
  const detailLines = [
    { label: 'Prepared By:', value: sanitize(submittal.preparedBy) },
    { label: 'Submitted To:', value: sanitize(submittal.submittedTo) },
    { label: 'Date:', value: today },
    { label: 'Project No.:', value: sanitize(project.number) },
  ];

  for (let i = 0; i < detailLines.length; i++) {
    const d = detailLines[i];
    const y = detailsY - i * 24;
    const labelW = fontBold.widthOfTextAtSize(d.label, 11);
    const totalW = labelW + 8 + fontRegular.widthOfTextAtSize(d.value, 11);
    const startX = (PAGE_W - totalW) / 2;
    coverPage.drawText(d.label, { x: startX, y, size: 11, font: fontBold, color: NAVY });
    coverPage.drawText(d.value, { x: startX + labelW + 8, y, size: 11, font: fontRegular, color: DARK_GRAY });
  }

  // Revision history: this revision and the ones before it (an older
  // revision's PDF never lists revisions made after it). Newest last, the
  // latest 8 when there are more.
  const thisRev = submittal.revNumber ?? 0;
  const history = (opts.revisions ?? [])
    .filter((r) => r.revNumber !== undefined && r.revNumber <= thisRev)
    .sort((a, b) => (a.revNumber ?? 0) - (b.revNumber ?? 0));
  if (history.length > 0) {
    const shown = history.slice(-8);
    const fmt = (iso?: string) => (iso
      ? new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
      : '');
    let hy = detailsY - detailLines.length * 24 - 36;
    const hTitle = 'Revision History';
    coverPage.drawText(hTitle, { x: (PAGE_W - fontBold.widthOfTextAtSize(hTitle, 10)) / 2, y: hy, size: 10, font: fontBold, color: NAVY });
    hy -= 6;
    coverPage.drawLine({ start: { x: PAGE_W / 2 - 150, y: hy }, end: { x: PAGE_W / 2 + 150, y: hy }, thickness: 0.5, color: MID_GRAY });
    hy -= 14;
    if (history.length > shown.length) {
      const more = sanitize(`+ ${history.length - shown.length} earlier revision${history.length - shown.length === 1 ? '' : 's'}`);
      coverPage.drawText(more, { x: (PAGE_W - fontItalic.widthOfTextAtSize(more, 8)) / 2, y: hy, size: 8, font: fontItalic, color: MID_GRAY });
      hy -= 13;
    }
    for (const r of shown) {
      const isThis = r.id === submittal.id;
      const font = isThis ? fontBold : fontRegular;
      const date = r.status === 'Draft' ? fmt(r.createdAt) : fmt(r.submittedAt ?? r.createdAt);
      const cols = [
        { text: `Rev ${r.revNumber}`, x: PAGE_W / 2 - 150 },
        { text: r.status, x: PAGE_W / 2 - 80 },
        { text: date, x: PAGE_W / 2 + 60 },
      ];
      for (const c of cols) {
        coverPage.drawText(sanitize(c.text), { x: c.x, y: hy, size: 9, font, color: isThis ? NAVY : DARK_GRAY });
      }
      hy -= 13;
      const revCos = cosAppliedIn(r);
      if (revCos.length) {
        const t = sanitize(`Includes ${revCos.join(', ')}`);
        coverPage.drawText(t, { x: PAGE_W / 2 - 80, y: hy + 2, size: 8, font: fontItalic, color: MID_GRAY });
        hy -= 11;
      }
    }
  }

  // Orange accent bar at bottom
  coverPage.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: 6, color: ORANGE });

  // Footer text above bottom bar
  const footerText = sanitize('Instrata Project Tools — Submittal Package');
  const ftW = fontItalic.widthOfTextAtSize(footerText, 8);
  coverPage.drawText(footerText, { x: (PAGE_W - ftW) / 2, y: 16, size: 8, font: fontItalic, color: MID_GRAY });

  // ===================== TABLE OF CONTENTS =====================
  // Keep TOC content above the footer; the footer rule sits at y=42, so we
  // stop new rows once the baseline would drop below the page margin.
  const TOC_BOTTOM_LIMIT = MARGIN;
  const TOC_CONTENT_TOP = PAGE_H - MARGIN - 60;

  let tocPage = pdfDoc.addPage(PageSizes.Letter);
  currentPageNum++;

  // TOC header
  drawTocHeader(tocPage, fontBold);
  let tocY = TOC_CONTENT_TOP;

  // Section entries - we'll fill page numbers in a placeholder approach
  // For now, list sections and items
  const tocEntries: { label: string; indent: number; pageRef: string }[] = [];
  tocEntries.push({ label: 'Bill of Materials by Room', indent: 0, pageRef: 'bom' });

  // Each item with a cutsheet — checks all three possible sources
  // (repository, staging, legacy storage). Previously only checked
  // cutSheetData, so SharePoint-attached items silently produced PDFs
  // with missing cutsheet pages.
  //
  // One cutsheet per manufacturer+model: populate-from-BoM keeps an
  // owner-furnished copy of a part as a separate line item from the
  // Instrata-supplied copy (so the BoM-by-Room can flag it), and auto-attach
  // gives both the same repository cutsheet. Print it once.
  // One copy per cutsheet FILE (spec §10.4): lines that share a sheet (Use
  // another line's cutsheet, Also covers, OFE + supplied copies) print it once.
  const cutsheetKey = (item: SubmittalItem) =>
    cutsheetLinkKey(item) ?? `${item.manufacturer.trim().toLowerCase()}|||${item.model.trim().toLowerCase()}`;
  /** Contents label for a sheet: "Netgear M4250-40G8XF-POE+ / APS1000W". */
  const sheetLabel = (lines: SubmittalItem[]) => {
    const seen = new Set<string>();
    const parts: string[] = [];
    let lastMfr = '';
    for (const l of lines) {
      const k = `${l.manufacturer.trim().toLowerCase()}|${l.model.trim().toLowerCase()}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const mfr = l.manufacturer.trim();
      parts.push(mfr.toLowerCase() === lastMfr.toLowerCase() ? l.model.trim() : `${mfr} ${l.model.trim()}`);
      lastMfr = mfr;
    }
    return parts.join(' / ');
  };
  // Every line that shares a printed cutsheet, so all their highlights land
  // on the one copy.
  const linesByCutsheetKey = new Map<string, SubmittalItem[]>();
  const itemsWithCutsheets = sortedItems.filter((item) => {
    if (!hasCutsheet(item)) return false;
    const key = cutsheetKey(item);
    const seen = linesByCutsheetKey.get(key);
    if (seen) { seen.push(item); return false; }
    linesByCutsheetKey.set(key, [item]);
    return true;
  });
  if (itemsWithCutsheets.length > 0) {
    tocEntries.push({ label: 'Product Cutsheets', indent: 0, pageRef: 'cutsheets_header' });
    for (const item of itemsWithCutsheets) {
      tocEntries.push({
        label: sheetLabel(linesByCutsheetKey.get(cutsheetKey(item)) ?? [item]),
        indent: 1,
        pageRef: `cutsheet_${item.id}`,
      });
    }
  }

  // We'll draw TOC entries and come back to fill page numbers. Track the page
  // each entry lands on so the page-number/link fill-in below targets the
  // right page once the TOC spills past page one.
  const tocEntryPositions: { entry: typeof tocEntries[0]; y: number; page: PDFPage }[] = [];

  for (const entry of tocEntries) {
    const x = MARGIN + entry.indent * 20;
    const isHeader = entry.indent === 0;
    const font = isHeader ? fontBold : fontRegular;
    const size = isHeader ? 11 : 10;
    const color = isHeader ? NAVY : DARK_GRAY;

    if (isHeader && tocEntries.indexOf(entry) > 0) tocY -= 8;

    // Break to a new TOC page before we'd overlap the footer.
    if (tocY < TOC_BOTTOM_LIMIT) {
      addFooter(tocPage, fontRegular, currentPageNum, 'Table of Contents');
      tocPage = pdfDoc.addPage(PageSizes.Letter);
      currentPageNum++;
      drawTocHeader(tocPage, fontBold, true);
      tocY = TOC_CONTENT_TOP;
    }

    // Shared sheets list several models; trim to leave room for the page number.
    let tocLabel = sanitize(entry.label);
    const maxW = PAGE_W - MARGIN - 50 - x;
    if (font.widthOfTextAtSize(tocLabel, size) > maxW) {
      while (tocLabel.length > 4 && font.widthOfTextAtSize(`${tocLabel}...`, size) > maxW) tocLabel = tocLabel.slice(0, -1);
      tocLabel = `${tocLabel.trimEnd()}...`;
    }
    tocPage.drawText(tocLabel, { x, y: tocY, size, font, color });
    tocEntryPositions.push({ entry, y: tocY, page: tocPage });

    // Draw dot leader
    const textW = font.widthOfTextAtSize(tocLabel, size);
    const dotsStart = x + textW + 8;
    const dotsEnd = PAGE_W - MARGIN - 30;
    if (dotsEnd > dotsStart) {
      let dotX = dotsStart;
      while (dotX < dotsEnd) {
        tocPage.drawText('.', { x: dotX, y: tocY, size: 8, font: fontRegular, color: MID_GRAY });
        dotX += 5;
      }
    }

    tocY -= 20;
  }

  addFooter(tocPage, fontRegular, currentPageNum, 'Table of Contents');

  // ===================== BILL OF MATERIALS BY ROOM =====================
  const bomStartPage = currentPageNum + 1;

  // Gather all rooms from items
  type BomLine = {
    manufacturer: string; model: string; description: string; qty: number; notes: string; rfiLines: string[];
    ownerFurnished: boolean; coTags: string[];
    /** Quantity before a change made in this revision ("6 (was 4)"). */
    was?: number;
    /** Removed in this revision: printed once, struck through. */
    struck?: boolean;
  };
  const rfiLinesFor = (itemId: string) => rfiExportLines(rfisForItem(rfis, itemId, opts.lineage));
  // "Added · AVCO-1 · Pending" / "+2 · AVCO-3" for the CO marks that touch a
  // room (or the whole line, when it has no rooms).
  const coTagsFor = (item: SubmittalItem, room?: string): string[] =>
    (item.coMarks ?? []).filter((m) => m.co !== 'BoM').flatMap((m) => {
      const q = room === undefined ? m.qty : m.rooms.find((r) => r.room === room)?.qty;
      if (q === undefined || q === 0) return [];
      const status = coStatusOf(m.co);
      const what = m.created ? 'Added' : `${q > 0 ? '+' : '-'}${Math.abs(q)}`;
      return [`${what} - ${m.co}${status === 'Pending' ? ' - Pending (not contracted)' : ''}`];
    });
  // Quantity changes made in this revision (not lines it created): print
  // the earlier quantity beside the new one.
  const wasFor = (item: SubmittalItem, room: string | undefined, qty: number): number | undefined => {
    const delta = (item.coMarks ?? [])
      .filter((m) => !m.created && !m.excluded && (m.rev ?? thisRevNumber) === thisRevNumber)
      .reduce((t, m) => t + (room === undefined ? m.qty : (m.rooms.find((r) => r.room === room)?.qty ?? 0)), 0);
    return delta !== 0 ? qty - delta : undefined;
  };
  const roomMap = new Map<string, BomLine[]>();
  for (const item of sortedItems) {
    if (item.locations && item.locations.length > 0) {
      for (const loc of item.locations) {
        if (!roomMap.has(loc.room)) roomMap.set(loc.room, []);
        roomMap.get(loc.room)!.push({
          manufacturer: item.manufacturer,
          model: item.model,
          description: item.description,
          qty: loc.qty,
          notes: item.notes,
          rfiLines: rfiLinesFor(item.id),
          ownerFurnished: item.ownerFurnished === true,
          coTags: coTagsFor(item, loc.room),
          was: wasFor(item, loc.room, loc.qty),
        });
      }
    }
  }

  // Also add items without locations under "Unassigned"
  const unassignedItems = sortedItems.filter((i) => !i.locations || i.locations.length === 0);
  if (unassignedItems.length > 0) {
    roomMap.set('Unassigned', unassignedItems.map((i) => ({
      manufacturer: i.manufacturer,
      model: i.model,
      description: i.description,
      qty: i.qty,
      notes: i.notes,
      rfiLines: rfiLinesFor(i.id),
      ownerFurnished: i.ownerFurnished === true,
      coTags: coTagsFor(i),
      was: wasFor(i, undefined, i.qty),
    })));
  }
  // Lines removed in this revision print once, struck through, in the rooms
  // they were removed from.
  for (const item of submittal.removedItems ?? []) {
    for (const m of item.coMarks ?? []) {
      if (!m.excluded || (m.rev ?? thisRevNumber) !== thisRevNumber) continue;
      const rooms = m.rooms.length ? m.rooms : [{ room: 'Unassigned', qty: m.qty }];
      for (const r of rooms) {
        if (!roomMap.has(r.room)) roomMap.set(r.room, []);
        roomMap.get(r.room)!.push({
          manufacturer: item.manufacturer, model: item.model, description: item.description,
          qty: Math.abs(r.qty), notes: '', rfiLines: [], ownerFurnished: item.ownerFurnished === true,
          coTags: m.co === 'BoM' ? [] : [`Removed - ${m.co}${coStatusOf(m.co) === 'Pending' ? ' - Pending (not contracted)' : ''}`],
          struck: true,
        });
      }
    }
  }
  const anyOfe = Array.from(roomMap.values()).some((lines) => lines.some((l) => l.ownerFurnished));

  let bomPage = pdfDoc.addPage(PageSizes.Letter);
  currentPageNum++;
  let bomY = PAGE_H - MARGIN;

  // BOM header
  bomPage.drawRectangle({ x: 0, y: bomY - 4, width: PAGE_W, height: 40, color: NAVY });
  bomPage.drawText('Bill of Materials by Room', { x: MARGIN, y: bomY + 6, size: 18, font: fontBold, color: WHITE });
  if (anyOfe) {
    // Legend for the OFE column, right-aligned in the header band.
    const legend = 'OFE = Owner Furnished Equipment';
    bomPage.drawText(legend, {
      x: PAGE_W - MARGIN - fontItalic.widthOfTextAtSize(legend, 8),
      y: bomY + 9,
      size: 8,
      font: fontItalic,
      color: WHITE,
    });
  }
  bomY -= 60;

  // Column definitions for BOM table (widths sum to 500 of CONTENT_W 504).
  // The OFE column flags owner-furnished lines; populate-from-BoM keeps an
  // OFE copy of a part as its own line item, so within a room the same model
  // can appear twice — once supplied by Instrata, once by the owner.
  const bomCols = [
    { label: 'Manufacturer', x: MARGIN, w: 115 },
    { label: 'Model', x: MARGIN + 115, w: 130 },
    { label: 'Description', x: MARGIN + 245, w: 150 },
    { label: 'Qty', x: MARGIN + 395, w: 60 },
    { label: 'OFE', x: MARGIN + 455, w: 45 },
  ];

  const rooms = Array.from(roomMap.keys()).sort((a, b) => {
    if (a === 'Unassigned') return 1;
    if (b === 'Unassigned') return -1;
    return a.localeCompare(b);
  });

  for (const room of rooms) {
    const items = roomMap.get(room)!;

    // Check if we need a new page (need at least room header + table header + 1 row)
    if (bomY < MARGIN + 100) {
      addFooter(bomPage, fontRegular, currentPageNum, 'Bill of Materials by Room');
      bomPage = pdfDoc.addPage(PageSizes.Letter);
      currentPageNum++;
      bomY = PAGE_H - MARGIN;
    }

    // Room header with orange accent
    bomPage.drawRectangle({ x: MARGIN, y: bomY - 2, width: 4, height: 16, color: ORANGE });
    bomPage.drawText(sanitize(room), { x: MARGIN + 12, y: bomY, size: 12, font: fontBold, color: NAVY });
    bomY -= 24;

    // Table header
    bomPage.drawRectangle({ x: MARGIN, y: bomY - 4, width: CONTENT_W, height: 18, color: NAVY });
    for (const col of bomCols) {
      bomPage.drawText(col.label, { x: col.x + 4, y: bomY, size: 8, font: fontBold, color: WHITE });
    }
    bomY -= 20;

    // Table rows
    for (let i = 0; i < items.length; i++) {
      if (bomY < MARGIN + 40) {
        addFooter(bomPage, fontRegular, currentPageNum, 'Bill of Materials by Room');
        bomPage = pdfDoc.addPage(PageSizes.Letter);
        currentPageNum++;
        bomY = PAGE_H - MARGIN;
      }

      const item = items[i];
      const bg = i % 2 === 0 ? undefined : LIGHT_GRAY;
      drawTableRow(bomPage, bomY, [
        { text: item.manufacturer, x: bomCols[0].x + 4, w: bomCols[0].w },
        { text: item.model, x: bomCols[1].x + 4, w: bomCols[1].w },
        { text: item.description, x: bomCols[2].x + 4, w: bomCols[2].w },
        { text: item.was !== undefined ? `${item.qty} (was ${item.was})` : String(item.qty), x: bomCols[3].x + 4, w: bomCols[3].w },
        { text: item.ownerFurnished ? 'OFE' : '', x: bomCols[4].x + 4, w: bomCols[4].w },
      ], fontRegular, 9, item.struck ? MID_GRAY : BLACK, bg);
      if (item.struck) {
        // Struck through across the manufacturer, model, description and qty.
        bomPage.drawLine({
          start: { x: bomCols[0].x + 2, y: bomY + 3 },
          end: { x: bomCols[3].x + bomCols[3].w - 4, y: bomY + 3 },
          thickness: 0.8,
          color: MID_GRAY,
        });
      }
      bomY -= 18;

      // Change order tag(s), in orange under the row.
      for (const tag of item.coTags) {
        if (bomY < MARGIN + 40) {
          addFooter(bomPage, fontRegular, currentPageNum, 'Bill of Materials by Room');
          bomPage = pdfDoc.addPage(PageSizes.Letter);
          currentPageNum++;
          bomY = PAGE_H - MARGIN;
        }
        bomPage.drawText(sanitize(tag), { x: bomCols[1].x + 4, y: bomY + 5, size: 7, font: fontBold, color: ORANGE });
        bomY -= 10;
      }

      // Item note, then any RFIs raised on the line, wrapped and indented
      // beneath the row. Each wrapped line gets its own page-break check so
      // long notes can spill to the next page.
      const noteText = sanitize(item.notes);
      const paragraphs = [
        ...(noteText ? [`Note: ${noteText}`] : []),
        ...item.rfiLines.map((l) => sanitize(l)).filter(Boolean),
      ];
      if (paragraphs.length > 0) {
        const noteLines = paragraphs.flatMap((para) => wrapText(para, fontItalic, 8, CONTENT_W - 24));
        for (const nl of noteLines) {
          if (bomY < MARGIN + 40) {
            addFooter(bomPage, fontRegular, currentPageNum, 'Bill of Materials by Room');
            bomPage = pdfDoc.addPage(PageSizes.Letter);
            currentPageNum++;
            bomY = PAGE_H - MARGIN;
          }
          bomPage.drawText(nl, { x: MARGIN + 12, y: bomY + 5, size: 8, font: fontItalic, color: MID_GRAY });
          bomY -= 11;
        }
        bomY -= 4;
      }
    }

    // Room subtotal
    const counted = items.filter((b) => !b.struck);
    const roomTotal = counted.reduce((a, b) => a + b.qty, 0);
    bomPage.drawLine({
      start: { x: MARGIN, y: bomY + 2 },
      end: { x: PAGE_W - MARGIN, y: bomY + 2 },
      thickness: 0.5,
      color: MID_GRAY,
    });
    const roomOfe = counted.filter((b) => b.ownerFurnished).reduce((a, b) => a + b.qty, 0);
    const subtotalText = sanitize(
      `${counted.length} items - ${roomTotal} total qty` + (roomOfe > 0 ? ` (${roomOfe} OFE)` : ''),
    );
    bomPage.drawText(subtotalText, {
      x: PAGE_W - MARGIN - fontItalic.widthOfTextAtSize(subtotalText, 8),
      y: bomY - 8,
      size: 8,
      font: fontItalic,
      color: MID_GRAY,
    });
    bomY -= 30;
  }

  addFooter(bomPage, fontRegular, currentPageNum, 'Bill of Materials by Room');

  // ===================== CUTSHEETS =====================
  // itemsWithCutsheets is already deduped to one item per manufacturer+model
  // (see the TOC build above), so an OFE + non-OFE pair prints one cutsheet.
  for (const item of itemsWithCutsheets) {

    try {
      // fetchCutsheetBytes resolves the right source (repository → SharePoint
      // download URL, staging → SharePoint, legacy → Supabase storage or
      // base64) and records usage analytics for repository-sourced cutsheets.
      const { bytes: cutsheetBytes, fileRef } = await fetchCutsheetSource(item, project.id, 'submittal');
      const cutsheetPdf = await PDFDocument.load(cutsheetBytes);
      const pages = await pdfDoc.copyPages(cutsheetPdf, cutsheetPdf.getPageIndices());
      // The highlight layer: boxes drawn on this exact file, from every line
      // that prints this sheet. Boxes drawn on another file don't print (the
      // line shows "check highlights" in the app instead).
      const boxes = printableBoxes(linesByCutsheetKey.get(cutsheetKey(item)) ?? [item], fileRef);
      pages.forEach((page, i) => drawHighlights(page, boxes.filter((b) => b.page === i + 1)));

      const startPageNum = currentPageNum + 1;
      cutsheetPageMap.push({ item, startPage: startPageNum });

      for (const page of pages) {
        pdfDoc.addPage(page);
        currentPageNum++;
      }
    } catch (err) {
      console.warn('[PDF Export] cutsheet embed failed for', item.manufacturer, item.model, err);
      // If cutsheet can't be loaded, add a placeholder page so the user can
      // see exactly which item failed instead of getting a silent gap.
      const placeholderPage = pdfDoc.addPage(PageSizes.Letter);
      currentPageNum++;
      cutsheetPageMap.push({ item, startPage: currentPageNum });
      placeholderPage.drawText(sanitize(`Cutsheet: ${item.manufacturer} ${item.model}`), {
        x: MARGIN,
        y: PAGE_H / 2,
        size: 14,
        font: fontBold,
        color: NAVY,
      });
      placeholderPage.drawText('PDF could not be embedded.', {
        x: MARGIN,
        y: PAGE_H / 2 - 24,
        size: 11,
        font: fontItalic,
        color: MID_GRAY,
      });
    }
  }

  // ===================== FILL IN TOC PAGE NUMBERS + LINKS =====================
  // Now go back and write page numbers on the TOC and add clickable links
  const allPages = pdfDoc.getPages();
  for (const { entry, y, page: entryPage } of tocEntryPositions) {
    let pageNum = 0;
    if (entry.pageRef === 'bom') {
      pageNum = bomStartPage;
    } else if (entry.pageRef.startsWith('cutsheet_')) {
      const itemId = entry.pageRef.replace('cutsheet_', '');
      const match = cutsheetPageMap.find((c) => c.item.id === itemId);
      if (match) pageNum = match.startPage;
    } else if (entry.pageRef === 'cutsheets_header') {
      if (cutsheetPageMap.length > 0) pageNum = cutsheetPageMap[0].startPage;
    }

    if (pageNum > 0) {
      const pageText = String(pageNum);
      const textX = PAGE_W - MARGIN - fontRegular.widthOfTextAtSize(pageText, 10);
      entryPage.drawText(pageText, { x: textX, y, size: 10, font: fontRegular, color: NAVY });

      // Add a clickable link annotation spanning the full TOC row
      const targetPageIdx = pageNum - 1; // 0-based page index
      if (targetPageIdx >= 0 && targetPageIdx < allPages.length) {
        const targetPage = allPages[targetPageIdx];
        const linkX = MARGIN;
        const linkW = PAGE_W - MARGIN * 2;
        const linkH = 16;
        entryPage.node.addAnnot(
          pdfDoc.context.register(
            pdfDoc.context.obj({
              Type: 'Annot',
              Subtype: 'Link',
              Rect: [linkX, y - 4, linkX + linkW, y + linkH],
              Border: [0, 0, 0],
              Dest: [targetPage.ref, 'XYZ', null, null, null],
            })
          )
        );
      }
    }
  }

  // ===================== SAVE & DOWNLOAD =====================
  console.log('[PDF Export] Saving PDF...');
  const pdfBytes = await pdfDoc.save();
  console.log('[PDF Export] PDF saved, size:', pdfBytes.length, 'bytes');
  const blob = new Blob([pdfBytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);

  // Download the PDF directly (avoids popup blocker issues)
  const a = document.createElement('a');
  a.href = url;
  const fileName = `${project.number} - ${submittal.title} - ${revLabel}.pdf`;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  // Clean up after a delay to allow the download to start
  setTimeout(() => URL.revokeObjectURL(url), 5000);

  // File a copy into the project's SharePoint folder (never throws). The
  // caller records the first filed copy after a revision froze as the PDF
  // as sent.
  const filed = await fileGeneratedPdf(project.id, 'submittals', 'submittal_package', fileName, pdfBytes);
  console.log('[PDF Export] Done!');
  return filed;
}
