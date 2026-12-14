// Rich text for RFI descriptions.
//
// RFI text is stored as a small, whitelisted subset of HTML in the existing
// text column: bold, italic, underline, font size (<font size>), bulleted and
// numbered lists, and line breaks. Older RFIs hold plain text; every reader
// goes through toRichHtml(), which turns plain text into the same HTML with
// its line breaks kept, so both kinds render and export identically.
//
// Anything outside the whitelist is stripped on save and again on render —
// the HTML is injected with dangerouslySetInnerHTML, so never skip sanitize.

/** Font sizes the editor offers, as <font size> values. */
export const FONT_SIZES = [
  { value: '2', label: 'Small', pt: 8 },
  { value: '3', label: 'Normal', pt: 10 },
  { value: '5', label: 'Large', pt: 13 },
  { value: '6', label: 'Extra large', pt: 16 },
] as const;

const BASE_PT = 10;

/** Snap any <font size> 1–7 to one of the four offered sizes. */
function normalizeFontSize(raw: string | null): string | null {
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  if (n <= 2) return '2';
  if (n === 3) return null; // Normal: no wrapper needed
  if (n <= 5) return '5';
  return '6';
}

function ptForFontSize(size: string): number {
  return FONT_SIZES.find((f) => f.value === size)?.pt ?? BASE_PT;
}

const HTML_TAG_RE = /<\/?(b|strong|i|em|u|br|p|div|ul|ol|li|font|span)\b[^>]*>/i;

/** True when the stored value is editor HTML rather than legacy plain text. */
export function isRichHtml(value: string | null | undefined): boolean {
  return !!value && HTML_TAG_RE.test(value);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Plain text → HTML with each line break kept. */
export function plainTextToHtml(text: string): string {
  return escapeHtml(text.replace(/\r\n?/g, '\n')).replace(/\n/g, '<br>');
}

const DROP_WITH_CONTENT = new Set([
  'SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'META', 'LINK',
  'SVG', 'MATH', 'IMG', 'VIDEO', 'AUDIO', 'CANVAS', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'XML',
]);
const KEEP = new Set(['B', 'I', 'U', 'BR', 'P', 'DIV', 'UL', 'OL', 'LI', 'FONT']);

/** Rebuild `src`'s children into `dest` using only whitelisted markup. */
function cleanInto(src: Node, dest: Node, doc: Document) {
  for (const child of Array.from(src.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      dest.appendChild(doc.createTextNode(child.textContent ?? ''));
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue; // comments, etc.
    const el = child as HTMLElement;
    let tag = el.tagName.toUpperCase();
    if (DROP_WITH_CONTENT.has(tag)) continue;

    const style = (el.getAttribute('style') || '').toLowerCase();
    // Google Docs wraps whole pastes in <b style="font-weight:normal">.
    if (tag === 'B' && /font-weight:\s*(normal|400)/.test(style)) tag = 'SPAN';
    if (tag === 'STRONG') tag = 'B';
    if (tag === 'EM') tag = 'I';

    // Headings pasted in: keep them as a large bold paragraph.
    if (/^H[1-6]$/.test(tag)) {
      const p = doc.createElement('div');
      const b = doc.createElement('b');
      const size = tag === 'H1' || tag === 'H2' ? '6' : tag === 'H3' ? '5' : null;
      if (size) {
        const font = doc.createElement('font');
        font.setAttribute('size', size);
        b.appendChild(font);
        cleanInto(el, font, doc);
      } else {
        cleanInto(el, b, doc);
      }
      p.appendChild(b);
      dest.appendChild(p);
      continue;
    }

    if (!KEEP.has(tag)) {
      // Unknown wrapper (span, a, table cells…): keep the text, and any
      // bold/italic/underline it carried in inline styles.
      let target: Node = dest;
      const wrap = (t: string) => {
        const w = doc.createElement(t);
        target.appendChild(w);
        target = w;
      };
      if (/font-weight:\s*(bold|[6-9]00)/.test(style)) wrap('b');
      if (/font-style:\s*italic/.test(style)) wrap('i');
      if (/text-decoration[^;]*underline/.test(style)) wrap('u');
      const isBlock = ['TR', 'TABLE', 'SECTION', 'ARTICLE', 'BLOCKQUOTE', 'PRE', 'HEADER', 'FOOTER'].includes(tag);
      if (isBlock) {
        const d = doc.createElement('div');
        target.appendChild(d);
        target = d;
      }
      cleanInto(el, target, doc);
      continue;
    }

    if (tag === 'FONT') {
      const size = normalizeFontSize(el.getAttribute('size'));
      if (!size) { cleanInto(el, dest, doc); continue; }
      const font = doc.createElement('font');
      font.setAttribute('size', size);
      cleanInto(el, font, doc);
      dest.appendChild(font);
      continue;
    }

    const clean = doc.createElement(tag.toLowerCase());
    if (tag !== 'BR') cleanInto(el, clean, doc);
    dest.appendChild(clean);
  }
}

/** Strip everything but the whitelisted formatting. Safe to inject. */
export function sanitizeRichHtml(html: string | null | undefined): string {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const out = doc.createElement('div');
  cleanInto(doc.body, out, doc);
  return out.innerHTML;
}

/** Any stored RFI text (HTML or legacy plain text) → safe HTML. */
export function toRichHtml(value: string | null | undefined): string {
  if (!value) return '';
  return isRichHtml(value) ? sanitizeRichHtml(value) : plainTextToHtml(value);
}

/** Readable plain text (CSV export, search, required-field checks). */
export function richToPlainText(value: string | null | undefined): string {
  if (!value) return '';
  if (!isRichHtml(value)) return value;
  return parseRichBlocks(value)
    .map((b) => `${'  '.repeat(Math.max(0, b.indent - 1))}${b.marker ? `${b.marker} ` : ''}${b.runs.map((r) => r.text).join('')}`.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function isRichEmpty(value: string | null | undefined): boolean {
  return richToPlainText(value).replace(/\u00a0/g, ' ').trim() === '';
}

// ───────────────────────── Parsed blocks (PDF) ─────────────────────────

export interface RichRun {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  /** Font size in PDF points. */
  size: number;
}

export interface RichBlock {
  runs: RichRun[];
  /** List nesting depth; 0 = not in a list. */
  indent: number;
  /** "•" or "1." on the first line of a list item. */
  marker?: string;
}

type Style = Omit<RichRun, 'text'>;

/**
 * Flatten stored RFI text into lines of styled runs. Each block is one line
 * break's worth of text (wrapping happens at render time); an empty block is
 * a blank line.
 */
export function parseRichBlocks(value: string | null | undefined): RichBlock[] {
  const html = toRichHtml(value);
  if (!html) return [];
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');

  const blocks: RichBlock[] = [];
  let current: RichBlock | null = null;
  let pendingMarker: string | undefined;
  let depth = 0;

  const flush = () => {
    if (current) blocks.push(current);
    current = null;
  };
  const ensure = (): RichBlock => {
    if (!current) {
      current = { runs: [], indent: depth, marker: pendingMarker };
      pendingMarker = undefined;
    }
    return current;
  };

  const walk = (node: Node, style: Style) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = (child.textContent ?? '').replace(/[\s\u00a0]+/g, ' ');
        if (!text) continue;
        // Whitespace between block tags isn't content.
        if (!text.trim() && !current) continue;
        ensure().runs.push({ text, ...style });
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as HTMLElement;
      switch (el.tagName) {
        case 'BR':
          if (current) flush();
          else blocks.push({ runs: [], indent: depth, marker: pendingMarker });
          pendingMarker = undefined;
          break;
        case 'B': walk(el, { ...style, bold: true }); break;
        case 'I': walk(el, { ...style, italic: true }); break;
        case 'U': walk(el, { ...style, underline: true }); break;
        case 'FONT': walk(el, { ...style, size: ptForFontSize(el.getAttribute('size') ?? '3') }); break;
        case 'UL':
        case 'OL': {
          flush();
          depth++;
          let n = 0;
          for (const li of Array.from(el.children)) {
            if (li.tagName !== 'LI') continue;
            n++;
            flush();
            pendingMarker = el.tagName === 'UL' ? '•' : `${n}.`;
            walk(li, style);
            if (pendingMarker) { ensure(); } // empty item still shows its marker
            flush();
          }
          depth--;
          break;
        }
        default: // P, DIV, LI outside a list
          flush();
          walk(el, style);
          flush();
      }
    }
  };

  walk(doc.body, { bold: false, italic: false, underline: false, size: BASE_PT });
  flush();

  // Trim leading/trailing blank lines.
  while (blocks.length && isBlankBlock(blocks[0])) blocks.shift();
  while (blocks.length && isBlankBlock(blocks[blocks.length - 1])) blocks.pop();
  return blocks;
}

function isBlankBlock(b: RichBlock): boolean {
  return !b.marker && b.runs.every((r) => !r.text.trim());
}
