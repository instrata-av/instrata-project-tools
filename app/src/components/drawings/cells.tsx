// Small inline-edit controls shared by the Drawings tabs. Edits commit on blur
// or Enter; Escape puts the old value back. Read-only users see plain text.
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Modal } from '../Modal';
import { parseTsv } from '../../lib/drawings';

const cellCls = 'w-full bg-transparent px-1.5 py-1 rounded border border-transparent text-[13px] text-fg ' +
  'hover:border-border focus:border-accent focus:bg-surface-2 focus:outline-none';

interface TextCellProps {
  value: string | null | undefined;
  onCommit: (v: string) => void;
  readOnly?: boolean;
  placeholder?: string;
  align?: 'left' | 'right' | 'center';
  className?: string;
  /** Extra key handling (the log grid uses Enter to add a row). */
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  autoFocus?: boolean;
  dataCell?: string;
}

export function TextCell({ value, onCommit, readOnly, placeholder, align = 'left', className = '', onKeyDown, autoFocus, dataCell }: TextCellProps) {
  const [draft, setDraft] = useState(value ?? '');
  // A saved value from elsewhere replaces the draft (React's "adjust state on prop change").
  const [seen, setSeen] = useState(value);
  if (value !== seen) { setSeen(value); setDraft(value ?? ''); }
  const ref = useRef<HTMLInputElement>(null);
  if (readOnly) {
    return <div className={`px-1.5 py-1 text-[13px] text-fg truncate text-${align} ${className}`} title={value ?? ''}>{value || <span className="text-fg-3">{placeholder ?? ''}</span>}</div>;
  }
  const commit = () => { if (draft !== (value ?? '')) onCommit(draft); };
  return (
    <input ref={ref} value={draft} placeholder={placeholder} autoFocus={autoFocus} data-cell={dataCell}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { setDraft(value ?? ''); (e.target as HTMLInputElement).blur(); return; }
        if (e.key === 'Enter') { commit(); }
        onKeyDown?.(e);
      }}
      className={`${cellCls} text-${align} ${className}`} />
  );
}

export function NumberCell({ value, onCommit, readOnly, min = 0, ...rest }: Omit<TextCellProps, 'value' | 'onCommit'> & { value: number; onCommit: (n: number) => void; min?: number }) {
  return (
    <TextCell {...rest} align={rest.align ?? 'right'} readOnly={readOnly} value={String(value)}
      onCommit={(v) => {
        const n = parseFloat(v);
        if (Number.isFinite(n) && n >= min) onCommit(n);
      }} />
  );
}

export function SelectCell<K extends string>({ value, options, onChange, readOnly, allowEmpty, emptyLabel = '—' }: {
  value: K | null;
  options: { key: K; label: string }[];
  onChange: (v: K | null) => void;
  readOnly?: boolean;
  allowEmpty?: boolean;
  emptyLabel?: string;
}) {
  if (readOnly) return <div className="px-1.5 py-1 text-[13px] text-fg">{options.find((o) => o.key === value)?.label ?? emptyLabel}</div>;
  return (
    <select value={value ?? ''} onChange={(e) => onChange((e.target.value || null) as K | null)}
      className="w-full bg-transparent px-1 py-1 rounded border border-transparent text-[13px] text-fg hover:border-border focus:border-accent focus:outline-none cursor-pointer">
      {allowEmpty && <option value="">{emptyLabel}</option>}
      {options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
    </select>
  );
}

/** Paste-from-Excel dialog: shows the expected columns, previews rows, hands them back. */
export function PasteModal({ open, onClose, title, columns, hint, onImport }: {
  open: boolean;
  onClose: () => void;
  title: string;
  columns: string[];
  hint?: ReactNode;
  onImport: (rows: string[][]) => Promise<void> | void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const rows = text.trim() ? parseTsv(text) : [];
  return (
    <Modal open={open} onClose={onClose} title={title} wide>
      <p className="text-sm text-fg-2 mt-0 mb-2">
        Copy the rows in Excel and paste them below. Columns, in order: <strong>{columns.join(' | ')}</strong>.
      </p>
      {hint && <div className="text-xs text-fg-3 mb-2">{hint}</div>}
      <textarea className="input font-mono text-xs h-48" value={text} onChange={(e) => setText(e.target.value)}
        placeholder={columns.join('\t')} autoFocus />
      {rows.length > 0 && (
        <div className="mt-3 max-h-56 overflow-auto border border-border rounded-lg">
          <table className="w-full text-xs">
            <thead className="bg-surface sticky top-0">
              <tr>{columns.map((c) => <th key={c} className="text-left px-2 py-1 font-semibold text-fg-2">{c}</th>)}</tr>
            </thead>
            <tbody>
              {rows.slice(0, 50).map((r, i) => (
                <tr key={i} className="border-t border-border-soft">
                  {columns.map((_, j) => <td key={j} className="px-2 py-1 text-fg">{r[j] ?? ''}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > 50 && <div className="px-2 py-1 text-xs text-fg-3">…and {rows.length - 50} more</div>}
        </div>
      )}
      <div className="flex justify-end gap-2 mt-4">
        <button className="btn-secondary text-sm" onClick={onClose}>Cancel</button>
        <button className="btn-primary text-sm disabled:opacity-50" disabled={rows.length === 0 || busy}
          onClick={async () => {
            setBusy(true);
            try { await onImport(rows); setText(''); onClose(); } finally { setBusy(false); }
          }}>
          Import {rows.length || ''} row{rows.length === 1 ? '' : 's'}
        </button>
      </div>
    </Modal>
  );
}

export function SectionHeader({ title, count, actions, children }: { title: string; count?: number; actions?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border">
      <div className="flex items-baseline gap-2">
        <h3 className="text-sm font-semibold text-accent m-0">{title}</h3>
        {count !== undefined && <span className="text-xs text-fg-3">{count}</span>}
        {children}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}
