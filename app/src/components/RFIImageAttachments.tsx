import { useRef, useState } from 'react';
import { ImagePlus, X, Loader2 } from 'lucide-react';
import { MAX_RFI_IMAGES } from '../lib/rfiAttachments';

export interface ImageTile {
  key: string;
  src?: string;
  name: string;
}

interface RFIImageGridProps {
  items: ImageTile[];
  /** Omit for read-only. */
  onAdd?: (files: File[]) => void;
  onRemove?: (key: string) => void;
  busy?: boolean;
}

/** Thumbnail grid for RFI images, with an add tile and drag-and-drop. */
export function RFIImageGrid({ items, onAdd, onRemove, busy }: RFIImageGridProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const canAdd = !!onAdd && items.length < MAX_RFI_IMAGES;

  const take = (list: FileList | null) => {
    if (!onAdd || !list) return;
    const files = Array.from(list).filter((f) => f.type.startsWith('image/'));
    if (files.length) onAdd(files);
  };

  if (!onAdd && items.length === 0) return null;

  return (
    <div
      onDragOver={onAdd ? (e) => { e.preventDefault(); setDragging(true); } : undefined}
      onDragLeave={onAdd ? () => setDragging(false) : undefined}
      onDrop={onAdd ? (e) => { e.preventDefault(); setDragging(false); take(e.dataTransfer.files); } : undefined}
      className={`rounded-lg ${dragging ? 'ring-2 ring-orange ring-offset-2' : ''}`}
    >
      <div className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-3">
        {items.map((it, i) => (
          <div key={it.key} className="group relative aspect-[4/3] rounded-lg border border-border bg-surface overflow-hidden">
            {it.src ? (
              <a href={it.src} target="_blank" rel="noreferrer" title={`Figure ${i + 1}: ${it.name}`}>
                <img src={it.src} alt={it.name} className="w-full h-full object-cover" />
              </a>
            ) : (
              <div className="w-full h-full flex items-center justify-center text-fg-3"><Loader2 size={18} className="animate-spin" /></div>
            )}
            <div className="absolute bottom-0 inset-x-0 px-1.5 py-0.5 bg-black/55 text-white text-[10px] truncate">
              {i + 1}. {it.name}
            </div>
            {onRemove && (
              <button
                type="button"
                onClick={() => onRemove(it.key)}
                title="Remove image"
                aria-label={`Remove ${it.name}`}
                className="absolute top-1 right-1 h-6 w-6 inline-flex items-center justify-center rounded-full bg-white/90 text-fg-2 shadow opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-red-600 transition-opacity"
              >
                <X size={14} />
              </button>
            )}
          </div>
        ))}
        {canAdd && (
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={busy}
            className="aspect-[4/3] rounded-lg border-2 border-dashed border-border text-fg-2 hover:border-accent hover:text-accent flex flex-col items-center justify-center gap-1 text-xs transition-colors disabled:opacity-50"
          >
            {busy ? <Loader2 size={20} className="animate-spin" /> : <ImagePlus size={20} />}
            {busy ? 'Uploading…' : 'Add image'}
          </button>
        )}
      </div>
      {onAdd && (
        <>
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => { take(e.target.files); e.target.value = ''; }}
          />
          <p className="text-xs text-fg-3 mt-2 mb-0">
            Drag images here, click Add image, or paste a screenshot into the description. Images print below the question on the PDF (up to {MAX_RFI_IMAGES}).
          </p>
        </>
      )}
    </div>
  );
}
