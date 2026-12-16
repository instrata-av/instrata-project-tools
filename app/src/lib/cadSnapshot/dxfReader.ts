// CAD snapshot (spec v0.2 §6): a streaming reader for ASCII DXF files.
//
// It reads only what a snapshot needs, in one pass and without holding the file
// in memory (a 16-sheet DWG is a ~70 MB DXF):
//   * every block reference (INSERT) with its attributes, under its real block
//     name (dynamic blocks are stored as anonymous *U… blocks; the real name is
//     in the block record's AcDbBlockRepBTag XDATA), and the layout it is on;
//   * every AutoCAD table (ACAD_TABLE) as rows of cell text;
//   * the layouts (sheets) and the DXF version.
// Entities inside ordinary block definitions are skipped (they belong to the
// block, not the drawing); entities of paper-space layouts are read from their
// *Paper_Space blocks.
//
// Pure: no DOM, no Node APIs. Feed it lines from a browser stream
// (linesFromStream) or from Node (scripts/drawing-scrub-fixtures).

export interface DxfInsert {
  /** Real block name (dynamic blocks resolved). */
  block: string;
  layout: string;
  handle: string;
  attribs: Record<string, string>;
}
export interface DxfTable { layout: string; handle: string; rows: string[][] }
export interface DxfExtract {
  version: string;
  layouts: { name: string; tabOrder: number }[];
  /** Block references that carry attributes (tags, callouts, titles, cables…). */
  inserts: DxfInsert[];
  /** Count of every block reference by real name, attributes or not. */
  blockCounts: Record<string, number>;
  tables: DxfTable[];
  lines: number;
}

/** MTEXT formatting out of a table cell or attribute: "{\fArial|b0;DRAWING INDEX}" → "DRAWING INDEX". */
export function cleanText(raw: string): string {
  let s = raw;
  s = s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  s = s.replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%%/g, '%');
  s = s.replace(/\\[Pp]/g, ' / ');                                   // paragraph break
  s = s.replace(/\\[fFHWQTACp][^;\\{}]*;/g, '');                     // \fArial|b0;  \H2.5;  \C256;  \A1;
  s = s.replace(/\\S([^;]*?)[#^/]([^;]*?);/g, '$1/$2');              // stacked fractions
  s = s.replace(/\\[LlOoKkNX~]/g, '');                              // underline, overline… toggles
  s = s.split('\\\\').map((part) => part.replace(/[{}]/g, '')).join('\\');   // braces out, escaped backslashes kept
  return s.replace(/\s+/g, ' ').trim();
}

interface BlockRecord { name: string; handle: string; repHandle: string | null }
interface LayoutRec { name: string; tabOrder: number; recordHandle: string }

export async function readDxf(lines: AsyncIterable<string> | Iterable<string>): Promise<DxfExtract> {
  const out: DxfExtract = { version: '', layouts: [], inserts: [], blockCounts: {}, tables: [], lines: 0 };
  const records: BlockRecord[] = [];
  const rawInserts: (DxfInsert & { rawBlock: string })[] = [];
  const rawTables: DxfTable[] = [];
  const layoutRecs: LayoutRec[] = [];

  let code = -1;
  let expectCode = true;
  let section = '';
  let sectionNext = false;           // next (2, name) names the section
  let inBlockDef = false;            // inside BLOCK … ENDBLK
  let blockName = '';                // current block definition's name
  let headerVar = '';

  // Current object being read.
  let type = '';                     // entity / object / table record type
  let ent: {
    block?: string; handle?: string; layout?: string; paper?: boolean;
    attribs?: Record<string, string>;
    // ATTRIB in progress
    attTag?: string; attText?: string; attEmbedded?: boolean;
    // ACAD_TABLE in progress
    inTable?: boolean; nrows?: number; ncols?: number; cells?: string[]; cellOpen?: boolean;
    // BLOCK_RECORD in progress
    recName?: string; recHandle?: string; recRep?: string | null; inRepXdata?: boolean;
    // LAYOUT in progress
    layName?: string; layTab?: number; layRecord?: string; inLayout?: boolean;
  } = {};
  let currentInsert: (DxfInsert & { rawBlock: string }) | null = null;

  /** 410 when present; otherwise the paper-space block it sits in (resolved to a sheet name at the end). */
  const rawLayout = () => ent.layout ||
    (section === 'BLOCKS' ? blockName : ent.paper ? '*Paper_Space' : 'Model');
  const keepEntities = () =>
    section === 'ENTITIES' || (section === 'BLOCKS' && inBlockDef && /^\*paper_space/i.test(blockName));

  const finishAttrib = () => {
    if (currentInsert && ent.attTag !== undefined) currentInsert.attribs[ent.attTag] = cleanText(ent.attText ?? '');
  };

  /** Close whatever object was being read when a new (0, TYPE) arrives. */
  const finish = () => {
    if (type === 'BLOCK_RECORD' && ent.recName) {
      records.push({ name: ent.recName, handle: ent.recHandle ?? '', repHandle: ent.recRep ?? null });
    } else if (type === 'LAYOUT' && ent.layName) {
      layoutRecs.push({ name: ent.layName, tabOrder: ent.layTab ?? 0, recordHandle: ent.layRecord ?? '' });
    } else if (type === 'INSERT' && keepEntities() && ent.block) {
      const ins = {
        rawBlock: ent.block, block: ent.block, handle: ent.handle ?? '',
        layout: rawLayout(), attribs: {},
      };
      rawInserts.push(ins);
      currentInsert = ins;            // ATTRIBs (if any) follow until SEQEND
    } else if (type === 'ATTRIB') {
      finishAttrib();
    } else if (type === 'ACAD_TABLE' && keepEntities() && ent.cells) {
      const ncols = ent.ncols ?? 0;
      const nrows = ent.nrows ?? 0;
      const cells = ent.cells.map(cleanText);
      const rows: string[][] = [];
      if (nrows * ncols === 0) rows.push(cells);
      else for (let r = 0; r < nrows; r++) rows.push(cells.slice(r * ncols, r * ncols + ncols));
      rawTables.push({ layout: rawLayout(), handle: ent.handle ?? '', rows });
    }
  };

  for await (const rawLine of lines) {
    out.lines++;
    if (expectCode) {
      code = parseInt(rawLine, 10);
      expectCode = false;
      continue;
    }
    expectCode = true;
    const value = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

    if (code === 0) {
      finish();
      type = value.trim();
      ent = {};
      if (type === 'SECTION') { sectionNext = true; continue; }
      if (type === 'ENDSEC') { section = ''; continue; }
      if (type === 'BLOCK') { inBlockDef = true; blockName = ''; continue; }
      if (type === 'ENDBLK') { inBlockDef = false; blockName = ''; continue; }
      // Attributes belong to the INSERT right before them, up to its SEQEND.
      if (type !== 'ATTRIB' && type !== 'SEQEND') currentInsert = null;
      continue;
    }

    if (sectionNext && code === 2) { section = value.trim(); sectionNext = false; continue; }

    if (section === 'HEADER') {
      if (code === 9) headerVar = value.trim();
      else if (code === 1 && headerVar === '$ACADVER') out.version = value.trim();
      continue;
    }

    if (type === 'BLOCK' && code === 2) { blockName = value.trim(); continue; }

    switch (type) {
      case 'BLOCK_RECORD':
        if (code === 2) ent.recName = value.trim();
        else if (code === 5) ent.recHandle = value.trim().toUpperCase();
        else if (code === 1001) ent.inRepXdata = value.trim() === 'AcDbBlockRepBTag';
        else if (code === 1005 && ent.inRepXdata) ent.recRep = value.trim().toUpperCase();
        break;
      case 'LAYOUT':
        if (code === 100) ent.inLayout = value.trim() === 'AcDbLayout';
        else if (ent.inLayout && code === 1) ent.layName = value.trim();
        else if (ent.inLayout && code === 71) ent.layTab = parseInt(value, 10) || 0;
        else if (ent.inLayout && code === 330 && !ent.layRecord) ent.layRecord = value.trim().toUpperCase();
        else if (ent.inLayout && code === 340) ent.layRecord = value.trim().toUpperCase();
        break;
      case 'INSERT':
        if (code === 2) ent.block = value.trim();
        else if (code === 5) ent.handle = value.trim();
        else if (code === 410) ent.layout = value.trim();
        else if (code === 67) ent.paper = value.trim() === '1';
        break;
      case 'ATTRIB':
        if (code === 101) ent.attEmbedded = true;                 // embedded MTEXT copy follows
        else if (ent.attEmbedded) break;
        else if (code === 1 && ent.attText === undefined) ent.attText = value;
        else if (code === 2) ent.attTag = value.trim();
        break;
      case 'ACAD_TABLE':
        if (code === 410) ent.layout = value.trim();
        else if (code === 67) ent.paper = value.trim() === '1';
        else if (code === 5) ent.handle = value.trim();
        else if (code === 100 && value.trim() === 'AcDbTable') { ent.inTable = true; ent.cells = []; }
        else if (ent.inTable) {
          if (code === 91 && ent.nrows === undefined) ent.nrows = parseInt(value, 10) || 0;
          else if (code === 92 && ent.ncols === undefined) ent.ncols = parseInt(value, 10) || 0;
          else if (code === 301) { ent.cells!.push(''); ent.cellOpen = true; }
          else if (code === 302 && ent.cellOpen) { ent.cells![ent.cells!.length - 1] = value; ent.cellOpen = false; }
        }
        break;
    }
  }
  finish();

  // Real names for dynamic-block references.
  const byHandle = new Map(records.map((r) => [r.handle, r.name]));
  const byName = new Map(records.map((r) => [r.name, r]));
  const realName = (n: string) => {
    if (!n.startsWith('*')) return n;
    const rep = byName.get(n)?.repHandle;
    return (rep && byHandle.get(rep)) || n;
  };
  // Sheet names for paper-space blocks: block record → LAYOUT object (its 340).
  const layoutByRecord = new Map(layoutRecs.map((l) => [l.recordHandle, l.name]));
  const sheetOf = (layout: string) => {
    if (!layout.startsWith('*')) return layout;
    const rec = byName.get(layout) ?? records.find((r) => r.name.toLowerCase() === layout.toLowerCase());
    return (rec && layoutByRecord.get(rec.handle)) || layout;
  };
  for (const ins of rawInserts) {
    const { rawBlock, ...rest } = ins;
    rest.block = realName(rawBlock);
    rest.layout = sheetOf(rest.layout);
    out.blockCounts[rest.block] = (out.blockCounts[rest.block] ?? 0) + 1;
    if (Object.keys(rest.attribs).length) out.inserts.push(rest);
  }
  out.tables = rawTables.map((t) => ({ ...t, layout: sheetOf(t.layout) }));
  out.layouts = layoutRecs.map(({ name, tabOrder }) => ({ name, tabOrder })).sort((a, b) => a.tabOrder - b.tabOrder);
  return out;
}

/** Lines from a browser byte stream (File.stream()), decoded as UTF-8. */
export async function* linesFromStream(stream: ReadableStream<Uint8Array>, onBytes?: (n: number) => void): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let carry = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onBytes?.(value.byteLength);
    const text = carry + decoder.decode(value, { stream: true });
    const parts = text.split('\n');
    carry = parts.pop() ?? '';
    for (const p of parts) yield p;
  }
  carry += decoder.decode();
  if (carry) yield carry;
}
