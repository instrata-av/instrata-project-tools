/**
 * Branded PDF of a BoM scrub run (Drawings → Scrub → Export PDF). Spec §6.3:
 *   1. Header: project, set, run, engineer, sheets done, counts
 *   2. Discontinued products (red), which must be replaced or kept before sending
 *   3. Changed, grouped by code, with D-Tools qty → drawing qty, sheets, rooms,
 *      what it replaces, the engineer's note and the pre-sales decision
 *   4. Pending, with why
 *   5. Validated
 *   6. Excluded
 * Landscape Letter, same brand band as exportCatalogCheckPDF.ts.
 */
import { PDFDocument, PDFPage, PDFFont, StandardFonts, rgb, PageSizes, type RGB, type PDFImage } from 'pdf-lib';
import { sanitizePdfText as sanitize } from './pdfText';
import { fmtQty, RUN_STATUS, type RunStatus, type ScrubLine, type ScrubResult } from '../lib/drawingScrub';
import { SCRUB_CODES, PENDING_REASON } from '../components/drawings/scrubCodes';
import type { ScrubCode } from '../lib/drawings';
import instrataLogoUrl from '../assets/instrata-logo-white.png';

const NAVY = rgb(0.133, 0.196, 0.431);
const ORANGE = rgb(0.965, 0.553, 0.180);
const WHITE = rgb(1, 1, 1);
const LIGHT_GRAY = rgb(0.94, 0.945, 0.96);
const RULE_GRAY = rgb(0.86, 0.87, 0.9);
const DARK_GRAY = rgb(0.3, 0.3, 0.35);
const MID_GRAY = rgb(0.5, 0.5, 0.55);
const BLACK = rgb(0.1, 0.1, 0.1);
const RED = rgb(0.75, 0.15, 0.15);
const AMBER = rgb(0.75, 0.45, 0.05);
const BLUE = rgb(0.12, 0.35, 0.75);
const GREEN = rgb(0.1, 0.5, 0.25);

const [PAGE_W, PAGE_H] = [PageSizes.Letter[1], PageSizes.Letter[0]]; // landscape
const MARGIN = 36;
const CONTENT_W = PAGE_W - MARGIN * 2;
const BOTTOM = 40;

const CODE_ORDER: ScrubCode[] = ['REP', 'ADD', 'REM', 'QTY', 'MISC', 'OFE', 'BBO', 'VAL'];
const DECISION_LABEL = { approved: 'Approved', rejected: 'Rejected', needs_info: 'Needs info' } as const;

function wrap(text: string, font: PDFFont, size: number, maxW: number): string[] {
  const out: string[] = [];
  for (const para of sanitize(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const tryLine = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(tryLine, size) <= maxW) { line = tryLine; continue; }
      if (line) out.push(line);
      let w = word;
      while (font.widthOfTextAtSize(w, size) > maxW && w.length > 1) {
        let cut = w.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(w.slice(0, cut), size) > maxW) cut--;
        out.push(w.slice(0, cut));
        w = w.slice(cut);
      }
      line = w;
    }
    if (line) out.push(line);
  }
  return out.length ? out : [''];
}

function clip(text: string, font: PDFFont, size: number, maxW: number): string {
  let t = sanitize(text);
  if (font.widthOfTextAtSize(t, size) <= maxW) return t;
  while (t.length > 1 && font.widthOfTextAtSize(t + '...', size) > maxW) t = t.slice(0, -1);
  return t + '...';
}

interface Col { key: string; label: string; w: number; align?: 'right' }

export interface ScrubRunInfo { runNumber: number; status: RunStatus; sentAt: string | null }

/** What the line changes, in words (replaces / replaced by / OFE mismatch / note). */
function detailOf(l: ScrubLine): string {
  const parts: string[] = [];
  if (l.replaces) parts.push(`Replaces ${l.replaces.manufacturer} ${l.replaces.model}${l.replaces.reason ? ` (${l.replaces.reason.replace('_', ' ')})` : ''}.`);
  if (l.replacedBy?.length) parts.push(`Replaced by ${l.replacedBy.map((r) => `${r.manufacturer} ${r.model}`).join(', ')}.`);
  if (l.ofeMismatch) parts.push(l.ofeMismatch);
  if (l.engineerNote) parts.push(`Note: ${l.engineerNote}`);
  return parts.join(' ');
}

export async function exportScrubPDF(result: ScrubResult, run?: ScrubRunInfo): Promise<void> {
  const { meta, counts } = result;
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const italic = await pdf.embedFont(StandardFonts.HelveticaOblique);
  let logo: PDFImage | undefined;
  try { logo = await pdf.embedPng(new Uint8Array(await (await fetch(instrataLogoUrl)).arrayBuffer())); } catch { /* logo optional */ }

  const projectLabel = [meta.projectNumber, meta.projectName].filter(Boolean).join(' - ') || 'Project';
  const title = run ? `BoM Scrub - Run ${run.runNumber}` : 'BoM Scrub (preview)';
  const ranAt = new Date(meta.ranAt);
  const ranAtLabel = ranAt.toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  let page!: PDFPage;
  let y = 0;
  let repeatHeader: (() => void) | null = null;
  const text = (t: string, x: number, yy: number, f: PDFFont, size: number, color: RGB = BLACK) =>
    page.drawText(sanitize(t), { x, y: yy, size, font: f, color });
  const textRight = (t: string, xRight: number, yy: number, f: PDFFont, size: number, color: RGB = BLACK) => {
    const s = sanitize(t);
    page.drawText(s, { x: xRight - f.widthOfTextAtSize(s, size), y: yy, size, font: f, color });
  };
  const newPage = (first = false) => {
    page = pdf.addPage([PAGE_W, PAGE_H]);
    const bandH = first ? 64 : 34;
    page.drawRectangle({ x: 0, y: PAGE_H - bandH, width: PAGE_W, height: bandH, color: NAVY });
    page.drawRectangle({ x: 0, y: PAGE_H - bandH - 4, width: PAGE_W, height: 4, color: ORANGE });
    if (logo) {
      const w = first ? 150 : 90; const s = w / logo.width;
      page.drawImage(logo, { x: MARGIN, y: PAGE_H - bandH / 2 - (logo.height * s) / 2, width: w, height: logo.height * s });
    }
    if (first) {
      textRight(title, PAGE_W - MARGIN, PAGE_H - 30, bold, 18, WHITE);
      textRight(`${projectLabel}  |  ${meta.setName}`, PAGE_W - MARGIN, PAGE_H - 50, font, 10, rgb(0.8, 0.84, 0.95));
      y = PAGE_H - 92;
    } else {
      textRight(`${title}  |  ${projectLabel}`, PAGE_W - MARGIN, PAGE_H - 22, font, 9, WHITE);
      y = PAGE_H - 58;
      repeatHeader?.();
    }
  };
  const ensure = (h: number) => { if (y - h < BOTTOM) newPage(); };
  const section = (label: string, sub?: string, accent: RGB = ORANGE) => {
    ensure(60);
    page.drawRectangle({ x: MARGIN, y: y - 5, width: CONTENT_W, height: 20, color: LIGHT_GRAY });
    page.drawRectangle({ x: MARGIN, y: y - 5, width: 3, height: 20, color: accent });
    text(label, MARGIN + 10, y + 1, bold, 10, NAVY);
    if (sub) textRight(sub, PAGE_W - MARGIN - 8, y + 1, italic, 8, MID_GRAY);
    y -= 26;
  };
  const colX = (cols: Col[]) => { const xs: number[] = []; let x = MARGIN; for (const c of cols) { xs.push(x); x += c.w; } return xs; };
  const tableHeader = (cols: Col[]) => {
    const xs = colX(cols);
    page.drawRectangle({ x: MARGIN, y: y - 4, width: CONTENT_W, height: 16, color: NAVY });
    cols.forEach((c, i) => {
      if (c.align === 'right') textRight(c.label, xs[i] + c.w - 4, y + 1, bold, 7.5, WHITE);
      else text(c.label, xs[i] + 4, y + 1, bold, 7.5, WHITE);
    });
    y -= 18;
  };
  type Cell = { lines: string[]; font?: PDFFont; color?: RGB; boldLines?: number; chip?: ScrubCode };
  const tableRow = (cols: Col[], cells: Record<string, Cell>, opts: { shade?: boolean } = {}) => {
    const LH = 10;
    const rowLines = Math.max(1, ...cols.map((c) => cells[c.key]?.lines.length ?? 1));
    const h = rowLines * LH + 6;
    ensure(h);
    const xs = colX(cols);
    if (opts.shade) page.drawRectangle({ x: MARGIN, y: y - h + 10, width: CONTENT_W, height: h, color: rgb(0.975, 0.978, 0.985) });
    cols.forEach((c, i) => {
      const cell = cells[c.key];
      if (!cell) return;
      if (cell.chip) {
        const info = SCRUB_CODES[cell.chip];
        const w = bold.widthOfTextAtSize(cell.chip, 7) + 8;
        page.drawRectangle({ x: xs[i] + 4, y: y - 3, width: w, height: 11, color: rgb(...info.pdf.bg) });
        text(cell.chip, xs[i] + 8, y, bold, 7, rgb(...info.pdf.fg));
        cell.lines.slice(1).forEach((ln, j) => text(ln, xs[i] + 4, y - (j + 1) * LH, font, 7.5, DARK_GRAY));
        return;
      }
      cell.lines.forEach((ln, j) => {
        const yy = y - j * LH;
        const sub = cell.boldLines !== undefined && j >= cell.boldLines;
        const f = cell.boldLines !== undefined ? (sub ? font : bold) : (cell.font ?? font);
        const color = sub ? DARK_GRAY : (cell.color ?? BLACK);
        if (c.align === 'right') textRight(ln, xs[i] + c.w - 4, yy, f, 8, color);
        else text(ln, xs[i] + 4, yy, f, 8, color);
      });
    });
    y -= h;
    page.drawLine({ start: { x: MARGIN, y: y + 10 }, end: { x: PAGE_W - MARGIN, y: y + 10 }, thickness: 0.4, color: RULE_GRAY });
  };
  const itemCell = (l: ScrubLine, w: number): Cell => {
    const name = wrap(`${l.manufacturer} ${l.model}`, bold, 8, w);
    return { lines: [...name, ...(l.description ? wrap(l.description, font, 8, w).slice(0, 2) : [])], boldLines: name.length, color: l.discontinued ? RED : BLACK };
  };

  // ════ Page 1 ════
  newPage(true);
  const details: [string, string][] = [
    ['Project', projectLabel],
    ['Drawing set', meta.setName],
    ['D-Tools project', meta.dtoolsProjectName || '-'],
    ['Generated', ranAtLabel],
    ['Engineer', meta.ranBy || '-'],
    ...(meta.snapshot
      ? [['Drawing snapshot', `${new Date(meta.snapshot.takenAt).toLocaleString()}${meta.snapshot.file ? ` · ${meta.snapshot.file}` : ''}`], ['Set complete', meta.setComplete ? 'Yes' : 'No']] as [string, string][]
      : [['Sheets done', `${meta.sheetsDone} of ${meta.sheetsTotal}`]] as [string, string][]),
    ...(run ? [['Status', RUN_STATUS[run.status].label] as [string, string]] : []),
  ];
  const dColW = CONTENT_W / details.length;
  details.forEach(([k, v], i) => {
    const x = MARGIN + i * dColW;
    text(k.toUpperCase(), x, y, bold, 7, ORANGE);
    text(clip(v, font, 9.5, dColW - 10), x, y - 13, font, 9.5, BLACK);
  });
  y -= 36;

  const tiles: { value: string; label: string; color: RGB }[] = [
    { value: String(counts.changed), label: 'Changed (to pre-sales)', color: AMBER },
    { value: String(counts.pending), label: 'Pending', color: BLUE },
    { value: String(counts.validated), label: 'Validated', color: GREEN },
    { value: String(counts.not_drawn_keep), label: 'Excluded', color: MID_GRAY },
    { value: String(counts.discontinuedOpen), label: 'Discontinued to resolve', color: counts.discontinuedOpen ? RED : MID_GRAY },
  ];
  const gap = 8;
  const tileW = (CONTENT_W - gap * (tiles.length - 1)) / tiles.length;
  tiles.forEach((t, i) => {
    const x = MARGIN + i * (tileW + gap);
    page.drawRectangle({ x, y: y - 40, width: tileW, height: 48, color: LIGHT_GRAY });
    page.drawRectangle({ x, y: y - 40, width: tileW, height: 2, color: t.color });
    text(t.value, x + 8, y - 14, bold, 16, t.color);
    text(t.label, x + 8, y - 30, font, 7.5, DARK_GRAY);
  });
  y -= 58;
  text(
    `Drawing quantities vs the live D-Tools project, compared at project level${meta.perLocation ? ' (per-location breakdown in the app)' : ''}. ` +
    'Only Changed lines go to pre-sales. Nothing here was written to D-Tools.',
    MARGIN, y, italic, 7.5, MID_GRAY,
  );
  y -= 12;
  if (meta.dtoolsApproved === false) {
    text(`The D-Tools project is not marked Approved. Changes can only go back to D-Tools as a change order once it is Approved there.`, MARGIN, y, bold, 8, AMBER);
    y -= 12;
  }
  y -= 10;

  // ════ Discontinued ════
  if (result.discontinued.length) {
    section('Discontinued products', `${counts.discontinuedOpen} to resolve before sending`, RED);
    const DC: Col[] = [
      { key: 'item', label: 'Product', w: 260 },
      { key: 'where', label: 'Where', w: 160 },
      { key: 'res', label: 'Resolution', w: CONTENT_W - 420 },
    ];
    repeatHeader = () => tableHeader(DC);
    tableHeader(DC);
    result.discontinued.forEach((d, i) => tableRow(DC, {
      item: { lines: [clip(`${d.manufacturer} ${d.model}`, bold, 8, 252)], font: bold, color: d.resolved ? BLACK : RED },
      where: { lines: [[d.onDrawings && 'On the drawings', d.inDtools && 'In D-Tools'].filter(Boolean).join(', ')] },
      res: {
        lines: wrap(d.resolution === 'replaced' ? 'Replaced (see REP lines)' : d.resolution === 'keep' ? `Kept: ${d.keepNote ?? ''}` : 'OPEN: replace it or add a keep note', font, 8, CONTENT_W - 428),
        color: d.resolved ? GREEN : RED,
      },
    }, { shade: i % 2 === 1 }));
    repeatHeader = null;
    y -= 10;
  }

  // ════ Changed ════
  const changed = result.lines.filter((l) => l.category === 'changed');
  const CC: Col[] = [
    { key: 'code', label: 'Code', w: 42 },
    { key: 'refs', label: 'Refs', w: 56 },
    { key: 'item', label: 'Item', w: 190 },
    { key: 'qty', label: 'D-Tools > Drawings', w: 84, align: 'right' },
    { key: 'sheets', label: 'Sheets', w: 78 },
    { key: 'placed', label: 'Rooms / typicals', w: 92 },
    { key: 'detail', label: 'Detail', w: 120 },
    { key: 'dec', label: 'Pre-sales', w: CONTENT_W - (42 + 56 + 190 + 84 + 78 + 92 + 120) },
  ];
  section('Changed: for pre-sales review', `${changed.length} line${changed.length === 1 ? '' : 's'}`, AMBER);
  if (changed.length === 0) { text('No changes: the drawings match D-Tools.', MARGIN + 4, y, font, 9, GREEN); y -= 20; }
  else {
    repeatHeader = () => tableHeader(CC);
    tableHeader(CC);
    let i = 0;
    for (const code of CODE_ORDER) {
      for (const l of changed.filter((x) => x.code === code)) {
        const w = (k: string) => CC.find((c) => c.key === k)!.w - 8;
        const dec = l.decision;
        tableRow(CC, {
          code: { lines: [code, ...(l.side ? [l.side === 'add' ? 'add' : 'remove'] : [])], chip: code },
          refs: { lines: wrap(l.refTags.join(', ') || '-', font, 8, w('refs')), color: DARK_GRAY },
          item: itemCell(l, w('item')),
          qty: { lines: [`${fmtQty(l.dtoolsQty)} > ${fmtQty(l.drawingQty)}`], font: bold },
          sheets: { lines: wrap(l.sheets.join(', ') || '-', font, 8, w('sheets')), color: DARK_GRAY },
          placed: { lines: wrap(l.placedIn.join(', ') || (l.dtoolsLocations.join(', ') || '-'), font, 8, w('placed')).slice(0, 4), color: DARK_GRAY },
          detail: { lines: wrap(detailOf(l) || '-', font, 8, w('detail')) },
          dec: dec
            ? { lines: wrap(`${DECISION_LABEL[dec.decision]}${dec.lapsed ? ' (qty changed since)' : ''}${dec.note ? `: ${dec.note}` : ''}`, font, 8, w('dec')),
                color: dec.lapsed ? MID_GRAY : dec.decision === 'approved' ? GREEN : dec.decision === 'rejected' ? RED : AMBER }
            : { lines: ['Not reviewed'], color: MID_GRAY },
        }, { shade: i++ % 2 === 1 });
      }
    }
    repeatHeader = null;
    y -= 10;
  }

  // ════ Pending ════
  const pending = result.lines.filter((l) => l.category === 'pending');
  if (pending.length) {
    const PC: Col[] = [
      { key: 'refs', label: 'Refs', w: 60 },
      { key: 'item', label: 'Item', w: 240 },
      { key: 'dt', label: 'D-Tools', w: 50, align: 'right' },
      { key: 'dr', label: 'Drawings', w: 56, align: 'right' },
      { key: 'why', label: 'Why pending', w: CONTENT_W - (60 + 240 + 50 + 56) },
    ];
    ensure(90);
    section('Pending', `${pending.length} line${pending.length === 1 ? '' : 's'}`, BLUE);
    repeatHeader = () => tableHeader(PC);
    tableHeader(PC);
    pending.forEach((l, i) => {
      const w = (k: string) => PC.find((c) => c.key === k)!.w - 8;
      tableRow(PC, {
        refs: { lines: wrap(l.refTags.join(', ') || '-', font, 8, w('refs')), color: DARK_GRAY },
        item: itemCell(l, w('item')),
        dt: { lines: [fmtQty(l.dtoolsQty)] },
        dr: { lines: [fmtQty(l.drawingQty)] },
        why: { lines: wrap(PENDING_REASON[l.pendingReason ?? ''] ?? '-', font, 8, w('why')), color: DARK_GRAY },
      }, { shade: i % 2 === 1 });
    });
    repeatHeader = null;
    y -= 10;
  }

  // ════ Validated ════
  const validated = result.lines.filter((l) => l.category === 'validated');
  if (validated.length) {
    const VC: Col[] = [
      { key: 'code', label: 'Code', w: 42 },
      { key: 'refs', label: 'Refs', w: 70 },
      { key: 'item', label: 'Item', w: 300 },
      { key: 'qty', label: 'Qty', w: 50, align: 'right' },
      { key: 'sheets', label: 'Sheets', w: CONTENT_W - (42 + 70 + 300 + 50) },
    ];
    ensure(90);
    section('Validated', `${validated.length} line${validated.length === 1 ? '' : 's'}`, GREEN);
    repeatHeader = () => tableHeader(VC);
    tableHeader(VC);
    validated.forEach((l, i) => {
      const w = (k: string) => VC.find((c) => c.key === k)!.w - 8;
      tableRow(VC, {
        code: { lines: [l.code ?? 'VAL'], chip: (l.code ?? 'VAL') as ScrubCode },
        refs: { lines: [clip(l.refTags.join(', ') || '-', font, 8, w('refs'))], color: DARK_GRAY },
        item: { lines: [clip(`${l.manufacturer} ${l.model}${l.description ? ` - ${l.description}` : ''}`, font, 8, w('item'))] },
        qty: { lines: [fmtQty(l.drawingQty)] },
        sheets: { lines: [clip(l.sheets.join(', ') || '-', font, 8, w('sheets'))], color: DARK_GRAY },
      }, { shade: i % 2 === 1 });
    });
    repeatHeader = null;
    y -= 10;
  }

  // ════ Excluded ════
  const kept = result.lines.filter((l) => l.category === 'not_drawn_keep');
  if (kept.length) {
    const KC: Col[] = [
      { key: 'item', label: 'Item', w: 320 },
      { key: 'qty', label: 'D-Tools qty', w: 60, align: 'right' },
      { key: 'note', label: 'Why it is not drawn', w: CONTENT_W - 380 },
    ];
    ensure(90);
    section('Excluded from the comparison', `${kept.length} line${kept.length === 1 ? '' : 's'}: S&H, Technical Services, misc allocations, kept lines`, MID_GRAY);
    repeatHeader = () => tableHeader(KC);
    tableHeader(KC);
    kept.forEach((l, i) => tableRow(KC, {
      item: { lines: [clip(`${l.manufacturer} ${l.model}${l.description ? ` - ${l.description}` : ''}`, font, 8, 312)] },
      qty: { lines: [fmtQty(l.dtoolsQty)] },
      note: { lines: wrap(l.engineerNote || '-', font, 8, CONTENT_W - 388), color: DARK_GRAY },
    }, { shade: i % 2 === 1 }));
    repeatHeader = null;
    y -= 10;
  }

  if (result.warnings.length) {
    ensure(40 + result.warnings.length * 12);
    section('Warnings');
    for (const w of result.warnings) { for (const ln of wrap(w, font, 8, CONTENT_W - 8)) { ensure(12); text(ln, MARGIN + 4, y, font, 8, AMBER); y -= 11; } }
  }

  // ── Footers ──
  const pages = pdf.getPages();
  const generated = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  pages.forEach((p, i) => {
    p.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: 6, color: ORANGE });
    p.drawText(sanitize(`Instrata Project Tools - ${title} - ${projectLabel} - Generated ${generated}`), { x: MARGIN, y: 16, size: 7.5, font: italic, color: MID_GRAY });
    const pg = `Page ${i + 1} of ${pages.length}`;
    p.drawText(pg, { x: PAGE_W - MARGIN - italic.widthOfTextAtSize(pg, 7.5), y: 16, size: 7.5, font: italic, color: MID_GRAY });
  });

  const bytes = await pdf.save();
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const stamp = `${ranAt.getFullYear()}-${String(ranAt.getMonth() + 1).padStart(2, '0')}-${String(ranAt.getDate()).padStart(2, '0')}`;
  a.download = sanitize(`${meta.projectNumber || 'Project'} - BoM Scrub - ${meta.setName}${run ? ` - Run ${run.runNumber}` : ''} - ${stamp}.pdf`).replace(/[\\/:*?"<>|]/g, '-');
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
