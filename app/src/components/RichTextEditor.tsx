import { useCallback, useEffect, useRef, useState } from 'react';
import { Bold, Italic, Underline, List, ListOrdered } from 'lucide-react';
import { FONT_SIZES, isRichEmpty, sanitizeRichHtml, toRichHtml } from '../lib/richText';

interface RichTextEditorProps {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  minHeight?: number;
  invalid?: boolean;
  /** Images pasted into the editor go here instead of into the text. */
  onPasteFiles?: (files: File[]) => void;
}

type Cmd = 'bold' | 'italic' | 'underline' | 'insertUnorderedList' | 'insertOrderedList';

const BUTTONS: { cmd: Cmd; icon: typeof Bold; label: string }[] = [
  { cmd: 'bold', icon: Bold, label: 'Bold (Ctrl+B)' },
  { cmd: 'italic', icon: Italic, label: 'Italic (Ctrl+I)' },
  { cmd: 'underline', icon: Underline, label: 'Underline (Ctrl+U)' },
  { cmd: 'insertUnorderedList', icon: List, label: 'Bulleted list' },
  { cmd: 'insertOrderedList', icon: ListOrdered, label: 'Numbered list' },
];

/**
 * Small WYSIWYG editor: bold / italic / underline, font size, bulleted and
 * numbered lists. Emits whitelisted HTML (see lib/richText). Legacy plain
 * text values load with their line breaks intact.
 */
export function RichTextEditor({ value, onChange, placeholder, minHeight = 120, invalid, onPasteFiles }: RichTextEditorProps) {
  const ref = useRef<HTMLDivElement>(null);
  const lastEmitted = useRef<string | null>(null);
  const savedRange = useRef<Range | null>(null);
  const [active, setActive] = useState<Record<string, boolean>>({});
  const [fontSize, setFontSize] = useState('3');
  const empty = isRichEmpty(value);

  // Load external values (initial, or a form reset). Our own edits come back
  // through `value` too — skip those so the caret doesn't jump.
  useEffect(() => {
    const el = ref.current;
    if (!el || value === lastEmitted.current) return;
    el.innerHTML = toRichHtml(value);
    lastEmitted.current = value;
  }, [value]);

  const emit = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const isEmpty = !el.textContent?.trim() && !el.querySelector('li');
    const html = isEmpty ? '' : sanitizeRichHtml(el.innerHTML);
    lastEmitted.current = html;
    onChange(html);
  }, [onChange]);

  const refreshToolbar = useCallback(() => {
    const el = ref.current;
    const sel = document.getSelection();
    if (!el || !sel || !sel.anchorNode || !el.contains(sel.anchorNode)) return;
    if (sel.rangeCount) savedRange.current = sel.getRangeAt(0).cloneRange();
    const next: Record<string, boolean> = {};
    for (const b of BUTTONS) {
      try { next[b.cmd] = document.queryCommandState(b.cmd); } catch { next[b.cmd] = false; }
    }
    setActive(next);
    // queryCommandValue('fontSize') guesses from computed pixels (14px text
    // reads as "Small"), so read the nearest <font size> wrapper instead.
    let size = '3';
    let node: Node | null = sel.anchorNode;
    while (node && node !== el) {
      if (node instanceof HTMLElement && node.tagName === 'FONT' && node.getAttribute('size')) {
        size = node.getAttribute('size')!;
        break;
      }
      node = node.parentNode;
    }
    setFontSize(FONT_SIZES.some((f) => f.value === size) ? size : '3');
  }, []);

  useEffect(() => {
    document.addEventListener('selectionchange', refreshToolbar);
    return () => document.removeEventListener('selectionchange', refreshToolbar);
  }, [refreshToolbar]);

  const exec = (cmd: string, arg?: string) => {
    const el = ref.current;
    if (!el) return;
    // The size dropdown takes focus; put the user's last selection back first.
    // (savedRange tracks every selection change inside the editor.)
    const sel = document.getSelection();
    if (sel && savedRange.current && el.contains(savedRange.current.startContainer)) {
      sel.removeAllRanges();
      sel.addRange(savedRange.current);
    }
    el.focus();
    document.execCommand('styleWithCSS', false, 'false');
    document.execCommand(cmd, false, arg);
    emit();
    refreshToolbar();
  };

  // Pastes from Word / Outlook / web pages: keep the basic formatting only.
  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    e.preventDefault();
    const images = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'));
    if (images.length && onPasteFiles) {
      onPasteFiles(images);
      return;
    }
    const html = e.clipboardData.getData('text/html');
    const text = e.clipboardData.getData('text/plain');
    const clean = html ? sanitizeRichHtml(html) : toRichHtml(text);
    document.execCommand('insertHTML', false, clean);
    emit();
  };

  return (
    <div
      className={`mt-1.5 rounded-lg border bg-surface-2 transition-[border-color,box-shadow] focus-within:border-accent focus-within:shadow-[0_0_0_3px_color-mix(in srgb, var(--color-accent) 10%, transparent)] ${invalid ? 'border-red-400' : 'border-border'}`}
    >
      <div className="flex items-center gap-1 px-2 py-1.5 border-b border-border bg-surface/60 rounded-t-lg">
        {BUTTONS.slice(0, 3).map(({ cmd, icon: Icon, label }) => (
          <ToolbarButton key={cmd} label={label} active={!!active[cmd]} onClick={() => exec(cmd)}>
            <Icon size={15} />
          </ToolbarButton>
        ))}
        <span className="w-px h-5 bg-border mx-1" />
        <select
          value={fontSize}
          onMouseDown={(e) => e.stopPropagation()}
          onChange={(e) => { setFontSize(e.target.value); exec('fontSize', e.target.value); }}
          title="Font size"
          className="h-7 px-1.5 text-xs border border-border rounded-md bg-surface-2 text-fg cursor-pointer focus:outline-none"
        >
          {FONT_SIZES.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
        </select>
        <span className="w-px h-5 bg-border mx-1" />
        {BUTTONS.slice(3).map(({ cmd, icon: Icon, label }) => (
          <ToolbarButton key={cmd} label={label} active={!!active[cmd]} onClick={() => exec(cmd)}>
            <Icon size={15} />
          </ToolbarButton>
        ))}
      </div>
      <div className="relative">
        {empty && placeholder && (
          <div className="absolute left-3.5 top-2.5 text-sm text-fg-2/60 pointer-events-none">{placeholder}</div>
        )}
        <div
          ref={ref}
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          onInput={emit}
          onBlur={emit}
          onPaste={handlePaste}
          onKeyUp={refreshToolbar}
          onMouseUp={refreshToolbar}
          className="rich-text px-3.5 py-2.5 text-sm text-fg focus:outline-none overflow-y-auto max-h-[45vh]"
          style={{ minHeight }}
        />
      </div>
    </div>
  );
}

function ToolbarButton({ label, active, onClick, children }: {
  label: string; active: boolean; onClick: () => void; children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      // mousedown, not click: keeps the editor's selection while the button acts.
      onMouseDown={(e) => { e.preventDefault(); onClick(); }}
      className={`h-7 w-7 inline-flex items-center justify-center rounded-md transition-colors ${active ? 'bg-navy text-white' : 'text-fg-2 hover:bg-surface-2 hover:text-accent'}`}
    >
      {children}
    </button>
  );
}

/** Read-only display of stored RFI text (rich or legacy plain). */
export function RichTextView({ value, className = '' }: { value: string | null | undefined; className?: string }) {
  return <div className={`rich-text ${className}`} dangerouslySetInnerHTML={{ __html: toRichHtml(value) }} />;
}
