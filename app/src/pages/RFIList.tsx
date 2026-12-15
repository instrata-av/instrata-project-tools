import { useState, useMemo, useEffect, useRef } from 'react';
import { useParams } from 'react-router-dom';
import { Plus, MessageSquareWarning, Download, Search, FileText, Pencil, RotateCcw } from 'lucide-react';
import { useStore } from '../store';
import { useAuth } from '../contexts/AuthContext';
import { StatusBadge } from '../components/StatusBadge';
import { EmptyState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { LocationProductPicker } from '../components/LocationProductPicker';
import { ProjectHeader } from '../components/ProjectHeader';
import { PhaseRibbon } from '../components/PhaseRibbon';
import { RichTextEditor, RichTextView } from '../components/RichTextEditor';
import { RFIImageGrid } from '../components/RFIImageAttachments';
import { useRfiImageUrls } from '../lib/useRfiImageUrls';
import { exportRFIPDF, exportRFILogPDF } from '../utils/exportRFIPDF';
import { isRichEmpty, richToPlainText } from '../lib/richText';
import { MAX_RFI_IMAGES, prepareImage, uploadRfiImage, deleteRfiImages, type PreparedImage } from '../lib/rfiAttachments';
import type { RFI, RFIStatus } from '../types';

/** An image picked on the New RFI form, uploaded when the RFI is created. */
interface StagedImage { key: string; img: PreparedImage; previewUrl: string }

const RFI_STATUSES: RFIStatus[] = ['Open', 'Answered', 'Closed', 'Void'];
const today = () => new Date().toISOString().split('T')[0];

// Every editable field of an RFI (number and created date are system-set).
type RFIEditForm = Pick<RFI, 'subject' | 'specSection' | 'description' | 'status' | 'responseDue' | 'createdAt'> & {
  responseSummary: string; answeredBy: string; answeredAt: string;
  locationRef?: string; productRef?: string;
};

function toEditForm(r: RFI): RFIEditForm {
  return {
    subject: r.subject, specSection: r.specSection, description: r.description,
    status: r.status, responseDue: r.responseDue, createdAt: r.createdAt,
    responseSummary: r.responseSummary ?? '', answeredBy: r.answeredBy ?? '', answeredAt: r.answeredAt ?? '',
    locationRef: r.locationRef, productRef: r.productRef,
  };
}

export function RFIList() {
  const { projectId } = useParams();
  const allRfis = useStore((s) => s.rfis);
  const rfis = useMemo(() => allRfis.filter((x) => x.projectId === projectId), [allRfis, projectId]);
  const addRFI = useStore((s) => s.addRFI);
  const updateRFI = useStore((s) => s.updateRFI);
  const projectBoM = useStore((s) => s.projectBoM);
  const [showNew, setShowNew] = useState(false);
  const [showDetail, setShowDetail] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<RFIEditForm | null>(null);
  const myProjectIds = useStore((s) => s.myProjectIds);
  const { isAdmin } = useAuth();
  // Same rule as the rfis RLS policy: admins and project members can write.
  const canEdit = isAdmin || (!!projectId && myProjectIds.has(projectId));
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const [search, setSearch] = useState('');
  // Snapshot of "now" for the Days Open column (render must stay pure).
  const [nowMs] = useState(() => Date.now());
  const [staged, setStaged] = useState<StagedImage[]>([]);
  const [creating, setCreating] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [descError, setDescError] = useState(false);
  const [form, setForm] = useState({
    subject: '', specSection: '', description: '', status: 'Open' as RFIStatus,
    responseDue: '', responseSummary: '', answeredBy: '', createdAt: today(),
    locationRef: undefined as string | undefined, productRef: undefined as string | undefined,
  });

  const filtered = rfis.filter((r) => {
    const matchStatus = statusFilter === 'All' || r.status === statusFilter;
    const matchSearch = !search || r.subject.toLowerCase().includes(search.toLowerCase()) || r.number.toLowerCase().includes(search.toLowerCase());
    return matchStatus && matchSearch;
  }).sort((a, b) => a.number.localeCompare(b.number));

  const isOverdue = (r: typeof rfis[0]) => r.status === 'Open' && new Date(r.responseDue) < new Date();

  // Staged previews are object URLs: free them when they leave the form.
  const stagedRef = useRef(staged);
  useEffect(() => { stagedRef.current = staged; }, [staged]);
  useEffect(() => () => stagedRef.current.forEach((s) => URL.revokeObjectURL(s.previewUrl)), []);

  const clearStaged = () => {
    staged.forEach((s) => URL.revokeObjectURL(s.previewUrl));
    setStaged([]);
  };

  const closeNew = () => {
    if (creating) return;
    setShowNew(false);
    clearStaged();
    setDescError(false);
  };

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
    if (isRichEmpty(form.description)) {
      setDescError(true);
      return;
    }
    setCreating(true);
    try {
      const attachments = [];
      for (const s of staged) attachments.push(await uploadRfiImage(projectId!, s.img));
      addRFI({ ...form, projectId: projectId!, attachments });
    } catch (err) {
      setCreating(false);
      alert(`Couldn't create the RFI: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    setCreating(false);
    setShowNew(false);
    clearStaged();
    setDescError(false);
    setForm({ subject: '', specSection: '', description: '', status: 'Open', responseDue: '', responseSummary: '', answeredBy: '', createdAt: today(), locationRef: undefined, productRef: undefined });
  };

  const projects = useStore((s) => s.projects);
  const project = projects.find((p) => p.id === projectId);
  const selectedRFI = rfis.find((r) => r.id === showDetail);
  const selectedImageUrls = useRfiImageUrls(selectedRFI?.attachments);

  // Images on an existing RFI save immediately (no Save button needed).
  const addImagesToSelected = async (files: File[]) => {
    if (!selectedRFI) return;
    const rfiId = selectedRFI.id;
    const room = MAX_RFI_IMAGES - selectedRFI.attachments.length;
    if (room <= 0) return;
    setUploading(true);
    const added = [];
    const failed: string[] = [];
    for (const f of files.slice(0, room)) {
      try {
        const att = await uploadRfiImage(projectId!, await prepareImage(f));
        added.push({ ...att, rfiId });
      } catch (err) {
        failed.push(`${f.name} (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    setUploading(false);
    if (added.length) {
      const latest = useStore.getState().rfis.find((r) => r.id === rfiId);
      updateRFI(rfiId, { attachments: [...(latest?.attachments ?? []), ...added] });
    }
    if (failed.length) alert(`Some images weren't added:\n${failed.join('\n')}`);
  };

  const removeImageFromSelected = (attId: string) => {
    if (!selectedRFI) return;
    const att = selectedRFI.attachments.find((a) => a.id === attId);
    if (!att || !confirm(`Remove ${att.fileName} from this RFI?`)) return;
    updateRFI(selectedRFI.id, { attachments: selectedRFI.attachments.filter((a) => a.id !== attId) });
    void deleteRfiImages([att.filePath]);
  };

  const selectedImageTiles = (selectedRFI?.attachments ?? []).map((a) => ({
    key: a.id, src: selectedImageUrls[a.id], name: a.fileName,
  }));

  // ── CSV Export ──
  const handleExportCSV = () => {
    const headers = ['RFI #', 'Subject', 'Spec Section', 'Status', 'Date Requested', 'Response Due', 'Answered By', 'Answered At', 'Description', 'Response Summary'];
    const rows = rfis.map((r) => [
      r.number, r.subject, r.specSection, r.status, r.createdAt, r.responseDue,
      r.answeredBy || '', r.answeredAt || '', richToPlainText(r.description), r.responseSummary || '',
    ]);
    const csv = [headers, ...rows]
      .map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `RFI-Log-${project?.number || projectId}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  // Open + Answered RFIs are client-facing; Closed/Void stay internal-only.
  const openRFIs = rfis.filter((r) => r.status !== 'Closed' && r.status !== 'Void');

  const handleExportPDF = async () => {
    if (!project) return;
    try {
      await exportRFILogPDF(rfis, project);
    } catch (err) {
      console.error('RFI log PDF export failed:', err);
      alert(`PDF export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleExportRFI = async () => {
    if (!project || !selectedRFI) return;
    try {
      await exportRFIPDF(selectedRFI, project);
    } catch (err) {
      console.error('RFI PDF export failed:', err);
      alert(`PDF export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const openDetail = (id: string | null) => {
    setEditForm(null);
    setDescError(false);
    setShowDetail(id);
  };

  // Status changes in the edit form keep the answered date consistent:
  // back to Open clears it, to Answered stamps today if it is empty.
  const setEditStatus = (status: RFIStatus) => {
    if (!editForm) return;
    let answeredAt = editForm.answeredAt;
    if (status === 'Open') answeredAt = '';
    else if (status === 'Answered' && !answeredAt) answeredAt = today();
    setEditForm({ ...editForm, status, answeredAt });
  };

  const handleSaveEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRFI || !editForm) return;
    if (isRichEmpty(editForm.description)) {
      setDescError(true);
      return;
    }
    setDescError(false);
    updateRFI(selectedRFI.id, {
      subject: editForm.subject.trim(),
      specSection: editForm.specSection,
      description: editForm.description,
      status: editForm.status,
      responseDue: editForm.responseDue,
      createdAt: editForm.createdAt || selectedRFI.createdAt,
      responseSummary: editForm.responseSummary || undefined,
      answeredBy: editForm.answeredBy || undefined,
      answeredAt: editForm.answeredAt || undefined,
      locationRef: editForm.locationRef || undefined,
      productRef: editForm.productRef || undefined,
    });
    setEditForm(null);
  };

  // Reopen a Closed/Void RFI. The answered date is cleared (it is no longer
  // answered); the response text and "answered by" stay so they prefill the
  // Record Response form.
  const handleReopen = () => {
    if (!selectedRFI) return;
    updateRFI(selectedRFI.id, { status: 'Open', answeredAt: undefined });
  };

  const handleAnswer = () => {
    if (!selectedRFI) return;
    updateRFI(selectedRFI.id, {
      status: 'Answered',
      answeredAt: new Date().toISOString().split('T')[0],
      answeredBy: selectedRFI.answeredBy || 'TBD',
      responseSummary: selectedRFI.responseSummary || '',
    });
  };

  return (
    <div className="px-8 pt-7 pb-10 max-w-[1400px]">
      {project && <ProjectHeader project={project} />}
      {project && (
        <div className="mt-5">
          {/* RFIs straddle both phases — show the project's current phase. */}
          <PhaseRibbon phase={project.phase} toolLabel="RFIs" toolIcon={MessageSquareWarning} />
        </div>
      )}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h2 className="text-[22px] font-bold text-accent m-0">RFI Log</h2>
          <p className="text-[13px] text-fg-2 mt-1 m-0">Requests for information across this project.</p>
        </div>
        <div className="flex gap-3">
          <button onClick={handleExportCSV} className="btn-secondary text-sm"><Download size={14} /> Export CSV</button>
          <button
            onClick={handleExportPDF}
            disabled={openRFIs.length === 0}
            title={openRFIs.length === 0 ? 'No open RFIs to export' : `Export ${openRFIs.length} open RFI${openRFIs.length === 1 ? '' : 's'} as a client-facing PDF`}
            className="btn-secondary text-sm disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <FileText size={14} /> Export PDF
          </button>
          <button onClick={() => { setForm((f) => ({ ...f, createdAt: today() })); setShowNew(true); }} className="btn-orange text-sm"><Plus size={16} /> New RFI</button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-4 mb-6">
        <div className="relative flex-1 max-w-sm">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search RFIs..." className="w-full pl-10 pr-4 py-2 border border-border rounded-lg text-sm bg-surface-2 focus:outline-none focus:ring-2 focus:ring-accent/20" />
        </div>
        <div className="flex gap-2">
          {['All', 'Open', 'Answered', 'Closed', 'Void'].map((s) => (
            <button key={s} onClick={() => setStatusFilter(s)} className={`px-3 py-2 text-xs font-medium rounded-lg transition-colors ${statusFilter === s ? 'bg-navy text-white' : 'bg-surface-2 text-text-secondary border border-border hover:bg-surface'}`}>
              {s}
            </button>
          ))}
        </div>
      </div>

      {rfis.length === 0 ? (
        <EmptyState
          icon={<MessageSquareWarning size={48} />}
          title="No RFIs yet"
          description="Create your first Request for Information to start tracking questions and responses."
          action={<button onClick={() => setShowNew(true)} className="btn-primary"><Plus size={16} /> Create RFI</button>}
        />
      ) : (
        <div className="bg-surface-2 rounded-xl border border-border shadow-sm overflow-hidden">
          <table className="w-full">
            <thead>
              <tr className="bg-navy text-white text-left">
                <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider">RFI #</th>
                <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider">Subject</th>
                <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider">Spec Section</th>
                <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider">Related To</th>
                <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider">Status</th>
                <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider">Response Due</th>
                <th className="px-5 py-3 text-xs font-semibold uppercase tracking-wider">Days Open</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map((rfi, i) => {
                const daysOpen = Math.floor((nowMs - new Date(rfi.createdAt).getTime()) / 86400000);
                const overdue = isOverdue(rfi);
                return (
                  <tr
                    key={rfi.id}
                    onClick={() => openDetail(rfi.id)}
                    className={`cursor-pointer hover:bg-surface/50 transition-colors ${i % 2 === 1 ? 'bg-surface/30' : ''} ${overdue ? 'border-l-4 border-l-red-500' : ''}`}
                  >
                    <td className="px-5 py-3 text-sm font-mono font-medium text-accent">{rfi.number}</td>
                    <td className="px-5 py-3 text-sm text-text-primary">{rfi.subject}</td>
                    <td className="px-5 py-3 text-sm text-text-secondary">{rfi.specSection || '—'}</td>
                    <td className="px-5 py-3 text-sm text-text-secondary">{(() => { const prod = rfi.productRef ? projectBoM.find(b => b.id === rfi.productRef) : undefined; return prod ? `${prod.manufacturer} ${prod.model}` : rfi.locationRef || '—'; })()}</td>
                    <td className="px-5 py-3">
                      <StatusBadge status={overdue ? 'Overdue' : rfi.status} />
                    </td>
                    <td className="px-5 py-3 text-sm text-text-secondary">{rfi.responseDue}</td>
                    <td className="px-5 py-3 text-sm text-text-secondary">{rfi.status === 'Open' || rfi.status === 'Answered' ? `${daysOpen}d` : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="px-5 py-3 bg-surface/50 border-t border-border text-sm text-text-secondary">
            {filtered.length} RFIs &middot; {filtered.filter((r) => r.status === 'Open').length} open &middot; {filtered.filter((r) => isOverdue(r)).length} overdue
          </div>
        </div>
      )}

      {/* New RFI Modal */}
      <Modal open={showNew} onClose={closeNew} title="New RFI" wide>
        <form onSubmit={handleCreate} className="space-y-4">
          <LocationProductPicker
            projectId={projectId!}
            selectedLocation={form.locationRef}
            selectedProduct={form.productRef}
            onLocationChange={(loc) => setForm({ ...form, locationRef: loc })}
            onProductChange={(pid) => setForm({ ...form, productRef: pid })}
          />
          <label className="block">
            <span className="text-sm font-medium text-text-primary">Subject <span className="text-red-500">*</span></span>
            <input value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} required className="input mt-1.5" />
          </label>
          <div className="grid grid-cols-3 gap-4">
            <label className="block">
              <span className="text-sm font-medium text-text-primary">Date Requested <span className="text-red-500">*</span></span>
              <input type="date" value={form.createdAt} max={today()} onChange={(e) => setForm({ ...form, createdAt: e.target.value })} required className="input mt-1.5" />
            </label>
            <label className="block">
              <span className="text-sm font-medium text-text-primary">Spec Section / Drawing Ref</span>
              <input value={form.specSection} onChange={(e) => setForm({ ...form, specSection: e.target.value })} className="input mt-1.5" />
            </label>
            <label className="block">
              <span className="text-sm font-medium text-text-primary">Requested Response Date <span className="text-red-500">*</span></span>
              <input type="date" value={form.responseDue} onChange={(e) => setForm({ ...form, responseDue: e.target.value })} required className="input mt-1.5" />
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
            <button type="button" onClick={closeNew} disabled={creating} className="btn-secondary">Cancel</button>
            <button type="submit" disabled={creating || uploading} className="btn-primary disabled:opacity-60">
              {creating ? (staged.length ? 'Uploading images…' : 'Creating…') : 'Create RFI'}
            </button>
          </div>
        </form>
      </Modal>

      {/* RFI Detail Modal */}
      <Modal
        open={!!showDetail}
        onClose={() => openDetail(null)}
        title={selectedRFI ? `${editForm ? 'Edit ' : ''}${selectedRFI.number}: ${selectedRFI.subject}` : ''}
        wide
      >
        {selectedRFI && editForm && (
          <form onSubmit={handleSaveEdit} className="space-y-4">
            <LocationProductPicker
              projectId={projectId!}
              selectedLocation={editForm.locationRef}
              selectedProduct={editForm.productRef}
              onLocationChange={(loc) => setEditForm({ ...editForm, locationRef: loc })}
              onProductChange={(pid) => setEditForm({ ...editForm, productRef: pid })}
            />
            <label className="block">
              <span className="text-sm font-medium text-text-primary">Subject <span className="text-red-500">*</span></span>
              <input value={editForm.subject} onChange={(e) => setEditForm({ ...editForm, subject: e.target.value })} required className="input mt-1.5" />
            </label>
            <div className="grid grid-cols-2 gap-4">
              <label className="block">
                <span className="text-sm font-medium text-text-primary">Date Requested <span className="text-red-500">*</span></span>
                <input type="date" value={editForm.createdAt} max={today()} onChange={(e) => setEditForm({ ...editForm, createdAt: e.target.value })} required className="input mt-1.5" />
              </label>
              <label className="block">
                <span className="text-sm font-medium text-text-primary">Status</span>
                <select value={editForm.status} onChange={(e) => setEditStatus(e.target.value as RFIStatus)} className="input mt-1.5">
                  {RFI_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <label className="block">
                <span className="text-sm font-medium text-text-primary">Spec Section / Drawing Ref</span>
                <input value={editForm.specSection} onChange={(e) => setEditForm({ ...editForm, specSection: e.target.value })} className="input mt-1.5" />
              </label>
              <label className="block">
                <span className="text-sm font-medium text-text-primary">Requested Response Date <span className="text-red-500">*</span></span>
                <input type="date" value={editForm.responseDue} onChange={(e) => setEditForm({ ...editForm, responseDue: e.target.value })} required className="input mt-1.5" />
              </label>
            </div>
            <div className="block">
              <span className="text-sm font-medium text-text-primary">Question / Description <span className="text-red-500">*</span></span>
              <RichTextEditor
                value={editForm.description}
                onChange={(html) => { setEditForm((f) => (f ? { ...f, description: html } : f)); if (descError) setDescError(false); }}
                onPasteFiles={addImagesToSelected}
                invalid={descError}
              />
              {descError && <p className="text-xs text-red-600 mt-1 mb-0">Enter the question or description.</p>}
            </div>
            <div className="block">
              <span className="text-sm font-medium text-text-primary">Images</span>
              <span className="text-xs text-fg-3 ml-2">Changes to images save right away.</span>
              <div className="mt-1.5">
                <RFIImageGrid items={selectedImageTiles} onAdd={addImagesToSelected} onRemove={removeImageFromSelected} busy={uploading} />
              </div>
            </div>
            <div className="border-t border-border pt-4 space-y-4">
              <div className="text-sm font-semibold text-accent">Response</div>
              <label className="block">
                <span className="text-sm font-medium text-text-primary">Response Summary</span>
                <textarea value={editForm.responseSummary} onChange={(e) => setEditForm({ ...editForm, responseSummary: e.target.value })} rows={3} className="input mt-1.5" />
              </label>
              <div className="grid grid-cols-2 gap-4">
                <label className="block">
                  <span className="text-sm font-medium text-text-primary">Answered By</span>
                  <input value={editForm.answeredBy} onChange={(e) => setEditForm({ ...editForm, answeredBy: e.target.value })} className="input mt-1.5" />
                </label>
                <label className="block">
                  <span className="text-sm font-medium text-text-primary">Answered Date</span>
                  <input type="date" value={editForm.answeredAt} onChange={(e) => setEditForm({ ...editForm, answeredAt: e.target.value })} className="input mt-1.5" />
                </label>
              </div>
            </div>
            <div className="flex justify-end gap-3 pt-4 border-t border-border">
              <button type="button" onClick={() => setEditForm(null)} className="btn-secondary">Cancel</button>
              <button type="submit" className="btn-primary">Save Changes</button>
            </div>
          </form>
        )}
        {selectedRFI && !editForm && (
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              <StatusBadge status={isOverdue(selectedRFI) ? 'Overdue' : selectedRFI.status} />
              <span className="text-sm text-text-secondary">Requested {selectedRFI.createdAt}</span>
              {selectedRFI.specSection && <span className="text-sm text-text-secondary">&middot; {selectedRFI.specSection}</span>}
            </div>

            {(selectedRFI.locationRef || selectedRFI.productRef) && (
              <div className="flex items-center gap-2">
                {selectedRFI.locationRef && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-blue-50 text-blue-700 text-xs font-medium rounded-full">
                    📍 {selectedRFI.locationRef}
                  </span>
                )}
                {selectedRFI.productRef && (() => {
                  const prod = projectBoM.find(b => b.id === selectedRFI.productRef);
                  return prod ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-50 text-amber-700 text-xs font-medium rounded-full">
                      📦 {prod.manufacturer} {prod.model}
                    </span>
                  ) : null;
                })()}
              </div>
            )}

            <div>
              <div className="text-xs font-semibold text-text-secondary uppercase tracking-wider mb-1">Question</div>
              <RichTextView value={selectedRFI.description} className="text-sm text-text-primary bg-surface rounded-lg p-4" />
            </div>

            {(selectedRFI.attachments.length > 0 || canEdit) && (
              <div>
                <div className="text-xs font-semibold text-text-secondary uppercase tracking-wider mb-2">
                  Images{selectedRFI.attachments.length ? ` (${selectedRFI.attachments.length})` : ''}
                </div>
                <RFIImageGrid
                  items={selectedImageTiles}
                  onAdd={canEdit ? addImagesToSelected : undefined}
                  onRemove={canEdit ? removeImageFromSelected : undefined}
                  busy={uploading}
                />
              </div>
            )}

            <div className="text-sm text-text-secondary">Response due: <span className={`font-medium ${isOverdue(selectedRFI) ? 'text-red-600' : 'text-text-primary'}`}>{selectedRFI.responseDue}</span></div>

            {selectedRFI.status !== 'Open' && (selectedRFI.status === 'Answered' || selectedRFI.responseSummary || selectedRFI.answeredAt) && (
              <div className="bg-green-50 border border-green-200 rounded-lg p-4">
                <div className="text-xs font-semibold text-green-700 uppercase tracking-wider mb-1">Response</div>
                <p className="text-sm text-text-primary whitespace-pre-wrap">{selectedRFI.responseSummary || '—'}</p>
                {(selectedRFI.answeredBy || selectedRFI.answeredAt) && (
                  <div className="text-xs text-text-secondary mt-2">
                    Answered{selectedRFI.answeredBy ? ` by ${selectedRFI.answeredBy}` : ''}{selectedRFI.answeredAt ? ` on ${selectedRFI.answeredAt}` : ''}
                  </div>
                )}
              </div>
            )}

            {selectedRFI.status === 'Open' && (
              <div className="border-t border-border pt-4">
                <div className="text-sm font-semibold text-accent mb-3">Record Response</div>
                <label className="block mb-3">
                  <span className="text-sm font-medium text-text-primary">Response Summary</span>
                  <textarea
                    value={selectedRFI.responseSummary || ''}
                    onChange={(e) => updateRFI(selectedRFI.id, { responseSummary: e.target.value })}
                    rows={3} className="input mt-1.5"
                  />
                </label>
                <label className="block mb-3">
                  <span className="text-sm font-medium text-text-primary">Answered By</span>
                  <input
                    value={selectedRFI.answeredBy || ''}
                    onChange={(e) => updateRFI(selectedRFI.id, { answeredBy: e.target.value })}
                    className="input mt-1.5"
                  />
                </label>
                <button onClick={handleAnswer} className="btn-primary text-sm">Mark as Answered</button>
              </div>
            )}

            <div className="flex justify-between pt-4 border-t border-border">
              <button onClick={handleExportRFI} className="btn-secondary text-sm"><Download size={14} /> Export PDF</button>
              <div className="flex gap-2">
                {canEdit && (
                  <button onClick={() => setEditForm(toEditForm(selectedRFI))} className="btn-secondary text-sm"><Pencil size={14} /> Edit</button>
                )}
                {canEdit && (selectedRFI.status === 'Closed' || selectedRFI.status === 'Void') && (
                  <button onClick={handleReopen} className="btn-secondary text-sm"><RotateCcw size={14} /> Reopen</button>
                )}
                {selectedRFI.status !== 'Closed' && selectedRFI.status !== 'Void' && (
                  <>
                    <button onClick={() => { updateRFI(selectedRFI.id, { status: 'Closed' }); openDetail(null); }} className="btn-secondary text-sm">Close</button>
                    <button onClick={() => { updateRFI(selectedRFI.id, { status: 'Void' }); openDetail(null); }} className="btn-secondary text-sm text-gray-400">Void</button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
