import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { LocationProductPicker } from './LocationProductPicker';
import { RichTextEditor } from './RichTextEditor';
import { RFIImageGrid } from './RFIImageAttachments';
import { isRichEmpty } from '../lib/richText';
import { MAX_RFI_IMAGES, prepareImage, uploadRfiImage, type PreparedImage } from '../lib/rfiAttachments';

/** An image picked on the form, uploaded when the RFI is created. */
interface StagedImage { key: string; img: PreparedImage; previewUrl: string }

const todayISO = () => new Date().toISOString().split('T')[0];

/** Values a caller can pre-fill (e.g. the submittal builder pre-selects the
 *  line's product and subject). */
export interface NewRFIInitial {
  subject?: string;
  responseDue?: string;
  locationRef?: string;
  productRef?: string;
  productLabel?: string;
}

interface NewRFIFormProps {
  projectId: string;
  initial?: NewRFIInitial;
  /** Links the new RFI to the submittal line it was raised on. */
  submittalItemId?: string;
  onCreated: (rfiId: string) => void;
  onCancel: () => void;
  /** True while images upload / the RFI is being created, so the host modal
   *  can refuse to close mid-save. */
  onBusyChange?: (busy: boolean) => void;
  submitLabel?: string;
}

/**
 * The New RFI form, shared by the RFI tool and the submittal builder's
 * Notes | RFI modal so both look and behave the same. Remount it (change its
 * key) to start a fresh RFI.
 */
export function NewRFIForm({
  projectId, initial, submittalItemId, onCreated, onCancel, onBusyChange, submitLabel = 'Create RFI',
}: NewRFIFormProps) {
  const addRFI = useStore((s) => s.addRFI);
  const [staged, setStaged] = useState<StagedImage[]>([]);
  const [creating, setCreating] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [descError, setDescError] = useState(false);
  const [form, setForm] = useState({
    subject: initial?.subject ?? '',
    specSection: '',
    description: '',
    responseDue: initial?.responseDue ?? '',
    createdAt: todayISO(),
    locationRef: initial?.locationRef,
    productRef: initial?.productRef,
    productLabel: initial?.productLabel,
  });

  useEffect(() => { onBusyChange?.(creating || uploading); }, [creating, uploading, onBusyChange]);

  // Staged previews are object URLs: free them when they leave the form.
  const stagedRef = useRef(staged);
  useEffect(() => { stagedRef.current = staged; }, [staged]);
  useEffect(() => () => stagedRef.current.forEach((s) => URL.revokeObjectURL(s.previewUrl)), []);

  // Normalize picked images now, so problems show up before Create.
  const stageImages = async (files: File[]) => {
    const room = MAX_RFI_IMAGES - staged.length;
    if (room <= 0) return;
    setUploading(true);
    const added: StagedImage[] = [];
    const failed: string[] = [];
    for (const f of files.slice(0, room)) {
      try {
        const img = await prepareImage(f);
        added.push({ key: crypto.randomUUID(), img, previewUrl: URL.createObjectURL(img.blob) });
      } catch {
        failed.push(f.name);
      }
    }
    setStaged((cur) => [...cur, ...added]);
    setUploading(false);
    if (failed.length) alert(`These files couldn't be read as images: ${failed.join(', ')}`);
  };

  const unstageImage = (key: string) => {
    setStaged((cur) => {
      const gone = cur.find((s) => s.key === key);
      if (gone) URL.revokeObjectURL(gone.previewUrl);
      return cur.filter((s) => s.key !== key);
    });
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation(); // the submittal modal may sit inside another form
    if (isRichEmpty(form.description)) {
      setDescError(true);
      return;
    }
    setCreating(true);
    let id: string;
    try {
      const attachments = [];
      for (const s of staged) attachments.push(await uploadRfiImage(projectId, s.img));
      id = addRFI({
        projectId,
        subject: form.subject.trim(),
        specSection: form.specSection,
        description: form.description,
        status: 'Open',
        responseDue: form.responseDue,
        createdAt: form.createdAt,
        locationRef: form.locationRef || undefined,
        productRef: form.productRef || undefined,
        productLabel: form.productLabel?.trim() || undefined,
        submittalItemId,
        attachments,
      });
    } catch (err) {
      setCreating(false);
      alert(`Couldn't create the RFI: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    setCreating(false);
    onCreated(id);
  };

  return (
    <form onSubmit={handleCreate} className="space-y-4">
      <LocationProductPicker
        projectId={projectId}
        selectedLocation={form.locationRef}
        selectedProduct={form.productRef}
        productLabel={form.productLabel}
        allowCustom
        onLocationChange={(loc) => setForm((f) => ({ ...f, locationRef: loc }))}
        onProductChange={(pid, label) => setForm((f) => ({ ...f, productRef: pid, productLabel: label }))}
      />
      <label className="block">
        <span className="text-sm font-medium text-text-primary">Subject <span className="text-red-500">*</span></span>
        <input value={form.subject} onChange={(e) => setForm((f) => ({ ...f, subject: e.target.value }))} required className="input mt-1.5" />
      </label>
      <div className="grid grid-cols-3 gap-4">
        <label className="block">
          <span className="text-sm font-medium text-text-primary">Date Requested <span className="text-red-500">*</span></span>
          <input type="date" value={form.createdAt} max={todayISO()} onChange={(e) => setForm((f) => ({ ...f, createdAt: e.target.value }))} required className="input mt-1.5" />
        </label>
        <label className="block">
          <span className="text-sm font-medium text-text-primary">Spec Section / Drawing Ref</span>
          <input value={form.specSection} onChange={(e) => setForm((f) => ({ ...f, specSection: e.target.value }))} className="input mt-1.5" />
        </label>
        <label className="block">
          <span className="text-sm font-medium text-text-primary">Requested Response Date <span className="text-red-500">*</span></span>
          <input type="date" value={form.responseDue} onChange={(e) => setForm((f) => ({ ...f, responseDue: e.target.value }))} required className="input mt-1.5" />
        </label>
      </div>
      <div className="block">
        <span className="text-sm font-medium text-text-primary">Question / Description <span className="text-red-500">*</span></span>
        <RichTextEditor
          value={form.description}
          onChange={(html) => { setForm((f) => ({ ...f, description: html })); if (descError) setDescError(false); }}
          onPasteFiles={stageImages}
          invalid={descError}
        />
        {descError && <p className="text-xs text-red-600 mt-1 mb-0">Enter the question or description.</p>}
      </div>
      <div className="block">
        <span className="text-sm font-medium text-text-primary">Images</span>
        <div className="mt-1.5">
          <RFIImageGrid
            items={staged.map((s) => ({ key: s.key, src: s.previewUrl, name: s.img.fileName }))}
            onAdd={stageImages}
            onRemove={unstageImage}
            busy={uploading}
          />
        </div>
      </div>
      <div className="flex justify-end gap-3 pt-4 border-t border-border">
        <button type="button" onClick={onCancel} disabled={creating} className="btn-secondary">Cancel</button>
        <button type="submit" disabled={creating || uploading} className="btn-primary disabled:opacity-60">
          {creating ? (staged.length ? 'Uploading images…' : 'Creating…') : submitLabel}
        </button>
      </div>
    </form>
  );
}
