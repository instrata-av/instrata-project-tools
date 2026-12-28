import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useNavigate } from 'react-router-dom';
import { Plus, Trash2, GripVertical, ArrowLeft, Download, Upload, FileText, X as XIcon, Check, Loader2, Filter, ChevronDown, ChevronRight, FolderCheck, Clock, RotateCcw, RefreshCw, Undo2, StickyNote, ArrowUp, ArrowDown, ArrowUpDown, Lock, GitBranch, Send, Pencil, Info, Highlighter, AlertTriangle, Link2 } from 'lucide-react';
import { useStore } from '../store';
import { useAuth } from '../contexts/AuthContext';
import { StatusBadge } from '../components/StatusBadge';
import { Modal } from '../components/Modal';
import { CSVImportModal, type ImportedItem } from '../components/CSVImportModal';
import { exportSubmittalPDF } from '../utils/exportSubmittalPDF';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { uploadFile } from '../lib/storage';
import { listExcludedForSubmittal } from '../utils/submittalExclusions';
import { SubmittalItemNotesModal } from '../components/SubmittalItemNotesModal';
import { buildLineage } from '../utils/submittalRfis';
import { CutsheetHighlighter } from '../components/CutsheetHighlighter';
import { currentFileRefs, cutsheetLinkKey, hasCutsheet } from '../utils/cutsheetSource';
import { ShareCutsheetModal } from '../components/ShareCutsheetModal';
import { highlightState, prepareCutsheetUpload, type HighlightState } from '../utils/cutsheetHighlights';
import { coTag } from '../utils/coApply';
import { computePackageChanges } from '../utils/submittalChanges';
import type { ItemCategory, SubmittalItem, SubmittalStatus, SubmittalItemApprovalState } from '../types';

const categories: ItemCategory[] = ['Display', 'Audio', 'Control', 'Networking', 'Cabling', 'Other'];

// Column sorts are a view only: they never change the saved custom order
// (sortOrder), which is what drag-to-reorder edits and the PDF follows.
type SortKey = 'manufacturer' | 'approval' | 'cutsheet';
type SortState = { key: SortKey; dir: 'asc' | 'desc' } | null;

// Ascending puts what needs attention first.
const APPROVAL_RANK: Record<SubmittalItemApprovalState, number> = { revise: 0, pending: 1, approved: 2 };
function cutsheetRank(item: SubmittalItem): number {
  if (item.cutsheetRepositoryId || item.cutSheetPath || item.cutSheetData) return 2; // attached
  if (item.cutsheetStagingId) return 1; // uploaded, pending admin review
  return 0; // missing
}

export function SubmittalDetail() {
  const { projectId, submittalId } = useParams();
  const navigate = useNavigate();
  const submittal = useStore((s) => s.submittals.find((x) => x.id === submittalId));
  const project = useStore((s) => s.projects.find((x) => x.id === projectId));
  const updateSubmittal = useStore((s) => s.updateSubmittal);
  const addItem = useStore((s) => s.addSubmittalItem);
  const updateItem = useStore((s) => s.updateSubmittalItem);
  const removeItem = useStore((s) => s.removeSubmittalItem);
  const restoreItem = useStore((s) => s.restoreSubmittalItem);
  const deleteItem = useStore((s) => s.deleteSubmittalItem);
  const setItemApproval = useStore((s) => s.setSubmittalItemApproval);
  const reorderItems = useStore((s) => s.reorderSubmittalItems);
  const reviseSubmittal = useStore((s) => s.reviseSubmittal);
  const syncDraftWithBoM = useStore((s) => s.syncDraftWithBoM);
  const allSubmittals = useStore((s) => s.submittals);
  const populateFromBoM = useStore((s) => s.populateSubmittalFromBoM);
  const attachRepoCutsheets = useStore((s) => s.attachRepoCutsheetsToSubmittal);
  const myProjectIds = useStore((s) => s.myProjectIds);
  const { isAdmin, user } = useAuth();
  const allBoM = useStore((s) => s.projectBoM);
  const bomItems = allBoM.filter((b) => b.projectId === projectId);
  const [showAddItem, setShowAddItem] = useState(false);
  const [showCSVImport, setShowCSVImport] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [syncingCutsheets, setSyncingCutsheets] = useState(false);
  const [cutsheetSyncMsg, setCutsheetSyncMsg] = useState<string | null>(null);
  // Auto cutsheet-sync runs once per submittal open; this guards against the
  // effect re-firing as items get attached (and React strict-mode double-run).
  const autoSyncedRef = useRef<string | null>(null);
  const [itemForm, setItemForm] = useState({
    manufacturer: '', model: '', description: '', category: 'Display' as ItemCategory,
    qty: 1, notes: '', sortOrder: 0,
  });
  const [excludedExpanded, setExcludedExpanded] = useState(false);
  // "Removed · Undo" toast after a line item is removed.
  const [removedToast, setRemovedToast] = useState<{ id: string; label: string } | null>(null);
  useEffect(() => {
    if (!removedToast) return;
    const t = setTimeout(() => setRemovedToast(null), 6000);
    return () => clearTimeout(t);
  }, [removedToast]);
  const [uploadingItemId, setUploadingItemId] = useState<string | null>(null);
  const [sort, setSort] = useState<SortState>(null);
  // Drag-to-reorder: the grip arms its row as draggable (so text in the row
  // can still be selected), then the row being dragged and the drop slot.
  const [armedId, setArmedId] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; after: boolean } | null>(null);
  // Line item whose Notes | RFI modal is open.
  const [notesItemId, setNotesItemId] = useState<string | null>(null);
  // Line item whose cutsheet is open in the highlight viewer.
  const [highlightItemId, setHighlightItemId] = useState<string | null>(null);
  // Line item choosing another line's cutsheet.
  const [shareItemId, setShareItemId] = useState<string | null>(null);
  const shareCutsheetFrom = useStore((s) => s.shareCutsheetFrom);
  const addRepoAlsoCovers = useStore((s) => s.addRepoAlsoCovers);
  // Which file each highlighted line's cutsheet is now (SharePoint item id),
  // to tell highlights that still fit from ones drawn on a replaced file.
  const [fileRefs, setFileRefs] = useState<Map<string, string>>(new Map());
  const allRfis = useStore((s) => s.rfis);
  const allChangeOrders = useStore((s) => s.changeOrders);
  const coStatus = (n: string) => allChangeOrders.find((c) => c.projectId === projectId && c.number === n)?.status;

  // Writes to submittal_items are RLS-gated to project-team members (admins
  // bypass). Cutsheet auto-attach writes back to those rows, so a non-member's
  // sync would silently fail — only run/offer it for editors.
  const canEdit = isAdmin || (!!projectId && myProjectIds.has(projectId));
  // A revision that left Draft is frozen: only the client's response
  // (status, per-item approval) and RFIs can still change. Revise to edit.
  const isDraft = submittal?.status === 'Draft';
  const editable = canEdit && isDraft;

  // Auto-pull repository cutsheets for any item that's still missing one when
  // an existing submittal is opened. Previously this only ran at populate
  // time, so submittals built before a cutsheet was added to the repository
  // never picked it up.
  useEffect(() => {
    if (!submittal || !editable || !isSupabaseConfigured()) return;
    if (autoSyncedRef.current === submittal.id) return;
    const hasCandidates = submittal.items.some((it) => !it.cutSheetData && !it.cutsheetRepositoryId);
    if (!hasCandidates) return;
    autoSyncedRef.current = submittal.id;
    void attachRepoCutsheets(submittal.id).catch((err) =>
      console.warn('[SubmittalDetail] auto cutsheet sync failed:', err));
  }, [submittal, editable, attachRepoCutsheets]);

  // A following Draft Rev 0 catches up with the current BoM when opened.
  const followsBom = !!submittal?.followsBom && isDraft;
  useEffect(() => {
    if (followsBom && canEdit && submittalId) syncDraftWithBoM(submittalId);
  }, [followsBom, canEdit, submittalId, bomItems.length, syncDraftWithBoM]);

  // Only lines that have highlights need their current file looked up.
  const highlighted = (submittal?.items ?? []).filter((i) => i.cutsheetHighlights?.boxes.length && hasCutsheet(i));
  const fileRefsKey = highlighted
    .map((i) => `${i.id}:${i.cutsheetRepositoryId ?? ''}:${i.cutsheetStagingId ?? ''}:${i.cutSheetData?.length ?? 0}`)
    .join('|');
  useEffect(() => {
    if (!fileRefsKey) return;
    let cancelled = false;
    const lines = (useStore.getState().submittals.find((x) => x.id === submittalId)?.items ?? [])
      .filter((i) => i.cutsheetHighlights?.boxes.length && hasCutsheet(i));
    currentFileRefs(lines)
      .then((refs) => { if (!cancelled) setFileRefs(refs); })
      .catch((err) => console.warn('[SubmittalDetail] cutsheet file lookup failed:', err));
    return () => { cancelled = true; };
  }, [fileRefsKey, submittalId]);
  const highlightStateOf = (item: SubmittalItem): HighlightState =>
    hasCutsheet(item) ? highlightState(item, fileRefs.get(item.id)) : 'none';

  const [revising, setRevising] = useState(false);
  const [detailsForm, setDetailsForm] = useState<{ title: string; preparedBy: string; submittedTo: string; notes: string } | null>(null);

  if (!submittal) return <div className="p-8 text-text-secondary">Submittal not found.</div>;

  // Revisions of this project's package, newest first; and the line lineage
  // (carried-from chain) so RFIs raised on an earlier revision's line show here.
  const projectRevisions = allSubmittals
    .filter((x) => x.projectId === submittal.projectId)
    .sort((a, b) => (b.revNumber ?? 0) - (a.revNumber ?? 0));
  const openDraft = projectRevisions.find((x) => x.status === 'Draft');
  const lineage = buildLineage(projectRevisions);
  const priorLineById = new Map(
    projectRevisions.flatMap((r) => [...r.items, ...(r.removedItems ?? [])]).map((i) => [i.id, i]),
  );
  const revLabel = `Rev ${submittal.revNumber ?? 0}`;
  // Lines on the same cutsheet file: printed once, highlighted per line.
  const linesOnFile = new Map<string, SubmittalItem[]>();
  for (const i of submittal.items) {
    const k = cutsheetLinkKey(i);
    if (k) linesOnFile.set(k, [...(linesOnFile.get(k) ?? []), i]);
  }
  const sheetGroup = (item: SubmittalItem): SubmittalItem[] => {
    const k = cutsheetLinkKey(item);
    return k ? linesOnFile.get(k) ?? [item] : [item];
  };
  const shareCandidates = (item: SubmittalItem) => {
    const k = cutsheetLinkKey(item);
    const seen = new Set<string>();
    // One line per file, so the list doesn't repeat a shared sheet.
    return submittal.items.filter((c) => {
      const ck = cutsheetLinkKey(c);
      if (!ck || ck === k || c.id === item.id || seen.has(ck)) return false;
      seen.add(ck);
      return true;
    });
  };

  const handleSubmitRevision = () => {
    // Approved External changes the Draft hasn't taken in yet (§10.1 E6).
    if (project) {
      const changes = computePackageChanges({
        project,
        revisions: projectRevisions,
        bom: bomItems,
        changeOrders: allChangeOrders.filter((c) => c.projectId === projectId),
        coSettings: [],
      });
      const unreviewed = (changes?.groups ?? []).filter((g) => g.needsReview).map((g) => g.co.number);
      if (unreviewed.length && !confirm(
        `${unreviewed.join(', ')} ${unreviewed.length === 1 ? 'is' : 'are'} approved in D-Tools but not in ${revLabel}. `
        + `Submit anyway? You can add ${unreviewed.length === 1 ? 'it' : 'them'} with Review changes on the package page first.`,
      )) return;
    }
    if (!confirm(`Submit ${revLabel}? This freezes it: lines, cutsheets, notes and order become read-only. You can still record the client's response, and Revise starts Rev ${(submittal.revNumber ?? 0) + 1} for changes.`)) return;
    try {
      updateSubmittal(submittalId!, { status: 'Submitted' });
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    }
  };
  const handleStatus = (status: SubmittalStatus) => {
    try {
      updateSubmittal(submittalId!, { status });
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    }
  };
  const handleRevise = async () => {
    setRevising(true);
    try {
      const id = await reviseSubmittal(submittal.id);
      navigate(`/projects/${projectId}/submittals/${id}`);
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    } finally {
      setRevising(false);
    }
  };

  const handleSyncCutsheets = async () => {
    setSyncingCutsheets(true);
    setCutsheetSyncMsg(null);
    try {
      const { attached, checked } = await attachRepoCutsheets(submittalId!);
      setCutsheetSyncMsg(
        attached > 0
          ? `Attached ${attached} cutsheet${attached === 1 ? '' : 's'} from the repository.`
          : checked === 0
            ? 'All items already have cutsheets.'
            : 'No new repository matches found.',
      );
    } catch (err) {
      console.error('Cutsheet sync failed:', err);
      setCutsheetSyncMsg(`Sync failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSyncingCutsheets(false);
    }
  };

  const handleAddItem = (e: React.FormEvent) => {
    e.preventDefault();
    addItem(submittalId!, { ...itemForm, locations: [], sortOrder: submittal.items.length });
    setShowAddItem(false);
    setItemForm({ manufacturer: '', model: '', description: '', category: 'Display', qty: 1, notes: '', sortOrder: 0 });
  };

  const handleCSVImport = (items: ImportedItem[]) => {
    items.forEach((item, i) => {
      const idx = submittal.items.length + i;

      if (item.cutSheetFile) {
        if (isSupabaseConfigured()) {
          // Upload to Supabase Storage
          const file = item.cutSheetFile;
          uploadFile('cutsheets', projectId!, file).then((url) => {
            const sub = useStore.getState().submittals.find((s) => s.id === submittalId);
            const addedItem = sub?.items.find((it) => it.sortOrder === idx);
            if (addedItem) {
              updateItem(submittalId!, addedItem.id, { cutSheetData: url, cutSheetPath: item.cutSheetName });
            }
          }).catch((err) => console.error('Cutsheet upload failed:', err));
        } else {
          // Fallback: convert to base64 for demo mode
          const reader = new FileReader();
          reader.onload = (e) => {
            const base64 = (e.target?.result as string).split(',')[1];
            const sub = useStore.getState().submittals.find((s) => s.id === submittalId);
            const addedItem = sub?.items.find((it) => it.sortOrder === idx);
            if (addedItem) {
              updateItem(submittalId!, addedItem.id, { cutSheetData: base64, cutSheetPath: item.cutSheetName });
            }
          };
          reader.readAsDataURL(item.cutSheetFile);
        }
      }

      addItem(submittalId!, {
        manufacturer: item.manufacturer,
        model: item.model,
        description: item.description,
        category: item.category,
        qty: item.qty,
        notes: item.notes,
        locations: item.locations || [],
        sortOrder: idx,
        cutSheetPath: item.cutSheetName || undefined,
      });
    });
  };

  const handleCutSheetUpload = async (itemId: string, chosen: File) => {
    let file = chosen;
    const item = submittal.items.find((i) => i.id === itemId);
    if (!item) return;
    setUploadingItemId(itemId);
    try {
      // Strip-and-convert: markups in the file become this line's highlights,
      // and only the clean file is uploaded.
      const prepared = await prepareCutsheetUpload(file);
      file = prepared.file;
      if (isSupabaseConfigured()) {
        // Upload directly to a temp Storage bucket to bypass the ~5MB edge
        // function body limit — image-heavy PDFs easily exceed that threshold.
        // The edge function downloads from here, forwards to SharePoint, then
        // deletes the temp file.
        const tempPath = `${crypto.randomUUID()}_${file.name.replace(/[^A-Za-z0-9._-]+/g, '_')}`;
        const { error: storageErr } = await supabase.storage
          .from('cutsheet-temp')
          .upload(tempPath, file, { cacheControl: '300', upsert: false });
        if (storageErr) throw storageErr;

        // Route through SharePoint staging. The edge function dedupes
        // against the approved repository first — if a match exists,
        // we attach that instead of staging a duplicate.
        const { data: { user } } = await supabase.auth.getUser();
        const { data, error } = await supabase.functions.invoke<{
          matched?: { repositoryId: string; sharepointPath: string };
          staged?: { stagingId: string; sharepointPath: string };
        }>('sharepoint-cutsheet', {
          body: {
            op: 'uploadStaging',
            storagePath: tempPath,
            filename: file.name,
            manufacturer: item.manufacturer,
            model: item.model,
            projectId: projectId,
            sourceContext: 'submittal_builder',
            uploadedByUserId: user?.id ?? null,
          },
        });
        if (error) throw error;

        if (data?.matched) {
          // Already in the approved repo — attach as a repository cutsheet.
          const path = data.matched.sharepointPath.split('/').pop() ?? data.matched.sharepointPath;
          updateItem(submittalId!, itemId, {
            cutsheetRepositoryId: data.matched.repositoryId,
            cutSheetName: path,
            // The file's markups were drawn on the upload, not on the
            // repository's copy: keep them, flagged for a check.
            ...(prepared.boxes.length ? { cutsheetHighlights: { fileRef: `upload:${crypto.randomUUID()}`, boxes: prepared.boxes } } : {}),
          });
        } else if (data?.staged) {
          const stagingId = data.staged.stagingId;
          const refs = prepared.boxes.length ? await currentFileRefs([{ id: itemId, cutsheetStagingId: stagingId }]) : new Map<string, string>();
          const ref = refs.get(itemId);
          updateItem(submittalId!, itemId, {
            cutsheetStagingId: stagingId,
            cutSheetName: file.name,
            ...(ref ? { cutsheetHighlights: { fileRef: ref, boxes: prepared.boxes } } : {}),
          });
        } else {
          throw new Error('SharePoint upload returned no result');
        }
      } else {
        // Demo mode: read as base64 and store in-memory (legacy path, no SharePoint).
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = (e) => {
            const result = (e.target?.result as string) ?? '';
            resolve(result.split(',')[1] ?? '');
          };
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        const ref = prepared.boxes.length ? (await currentFileRefs([{ id: itemId, cutSheetData: base64 }])).get(itemId) : undefined;
        updateItem(submittalId!, itemId, {
          cutSheetPath: file.name, cutSheetData: base64,
          ...(ref ? { cutsheetHighlights: { fileRef: ref, boxes: prepared.boxes } } : {}),
        });
      }
      if (prepared.note) alert(prepared.note);
    } catch (err) {
      console.error('Cutsheet upload failed:', err);
      alert(`Cutsheet upload failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setUploadingItemId(null);
    }
  };

  const customOrder = [...submittal.items].sort((a, b) => a.sortOrder - b.sortOrder);
  // Approval only shows once the package is out of Draft; ignore a stale
  // approval sort when the column is hidden.
  const activeSort = sort?.key === 'approval' && submittal.status === 'Draft' ? null : sort;
  const sortedItems = activeSort
    ? [...customOrder].sort((a, b) => {
        let cmp = 0;
        if (activeSort.key === 'manufacturer') {
          cmp = a.manufacturer.localeCompare(b.manufacturer, undefined, { sensitivity: 'base' })
            || a.model.localeCompare(b.model, undefined, { sensitivity: 'base', numeric: true });
        } else if (activeSort.key === 'approval') {
          cmp = APPROVAL_RANK[a.approvalState ?? 'pending'] - APPROVAL_RANK[b.approvalState ?? 'pending'];
        } else {
          cmp = cutsheetRank(a) - cutsheetRank(b);
        }
        // Ties keep the custom order.
        return (activeSort.dir === 'asc' ? cmp : -cmp) || a.sortOrder - b.sortOrder;
      })
    : customOrder;
  const canReorder = editable && !activeSort;

  // Header click cycles ascending → descending → off (back to custom order).
  const toggleSort = (key: SortKey) => {
    setSort((cur) => {
      if (!cur || cur.key !== key) return { key, dir: 'asc' };
      if (cur.dir === 'asc') return { key, dir: 'desc' };
      return null;
    });
  };

  const endDrag = () => { setDragId(null); setDropTarget(null); setArmedId(null); };
  const handleDrop = () => {
    if (!dragId || !dropTarget || dragId === dropTarget.id) { endDrag(); return; }
    const ids = customOrder.map((i) => i.id).filter((id) => id !== dragId);
    const at = ids.indexOf(dropTarget.id);
    ids.splice(dropTarget.after ? at + 1 : at, 0, dragId);
    reorderItems(submittalId!, ids);
    endDrag();
  };

  // Per-item approval is editable while the package is Submitted or R&R.
  // Hidden in Draft (no submission yet) and locked in Approved (the package
  // status forces every item to 'approved' — any change reopens the package).
  const itemApprovalEditable = submittal.status === 'Submitted' || submittal.status === 'Revise & Resubmit';
  const showApprovalColumn = submittal.status !== 'Draft';

  // The trash button soft-removes: the item moves to the Excluded items
  // section intact (cutsheet, rooms, notes, approval) and can be restored.
  const handleRemoveItem = (itemId: string) => {
    const item = submittal.items.find((i) => i.id === itemId);
    try {
      removeItem(submittalId!, itemId, user?.fullName ?? '');
      if (item) setRemovedToast({ id: itemId, label: `${item.manufacturer} ${item.model}`.trim() });
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    }
  };
  const handleRestoreItem = (itemId: string) => {
    restoreItem(submittalId!, itemId);
    setRemovedToast((t) => (t?.id === itemId ? null : t));
  };
  const handlePurgeItem = (itemId: string, label: string) => {
    if (!confirm(`Delete ${label} permanently? Its cutsheet link, rooms and notes are lost, and this can't be undone.`)) return;
    try {
      deleteItem(submittalId!, itemId);
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    }
  };
  const removedItems = [...(submittal.removedItems ?? [])].sort((a, b) =>
    (b.removedAt ?? '').localeCompare(a.removedAt ?? ''),
  );
  // BoM rows the auto-populate filtered out (labor + house manufacturers)
  // that aren't already in the submittal. Recomputes whenever items change,
  // so adding one back removes it from this list automatically. Removed items
  // count as "in the submittal" here so one never shows in both groups.
  const excludedRows = listExcludedForSubmittal(bomItems, [...submittal.items, ...removedItems]);
  const excludedTotal = removedItems.length + excludedRows.length;

  const handleAddExcluded = (row: typeof excludedRows[number]) => {
    addItem(submittalId!, {
      manufacturer: row.manufacturer,
      model: row.model,
      description: row.description,
      category: 'Other',
      qty: row.qty,
      notes: '',
      locations: [],
      sortOrder: submittal.items.length,
    });
  };

  return (
    <div className="p-8 max-w-[1400px]">
      <button onClick={() => navigate(`/projects/${projectId}/submittals`)} className="flex items-center gap-1 text-sm text-text-secondary hover:text-accent mb-4 transition-colors">
        <ArrowLeft size={14} /> Back to Submittals
      </button>

      {/* Header */}
      <div className="bg-surface-2 rounded-xl border border-border shadow-sm p-6 mb-6">
        <div className="flex items-start justify-between mb-4">
          <div>
            <h2 className="text-xl font-bold text-accent flex items-center gap-2">
              {submittal.title}
              {editable && (
                <button
                  onClick={() => setDetailsForm({ title: submittal.title, preparedBy: submittal.preparedBy, submittedTo: submittal.submittedTo, notes: submittal.notes })}
                  className="p-1 rounded text-text-secondary hover:text-accent"
                  title="Edit package details"
                >
                  <Pencil size={14} />
                </button>
              )}
            </h2>
            <div className="flex items-center gap-3 mt-1 text-sm text-text-secondary">
              <span className="font-mono font-semibold text-accent">{revLabel}</span>
              <span>&middot;</span>
              <span>Prepared by {submittal.preparedBy || '—'}</span>
              <span>&middot;</span>
              <span>For {submittal.submittedTo || '—'}</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <StatusBadge status={submittal.status} />
            {isDraft ? (
              canEdit && (
                <button onClick={handleSubmitRevision} className="btn-orange text-sm" title={`Mark ${revLabel} as sent to the client. This freezes it.`}>
                  <Send size={14} /> Submit {revLabel}
                </button>
              )
            ) : (
              canEdit && (
                <select
                  value={submittal.status}
                  onChange={(e) => handleStatus(e.target.value as SubmittalStatus)}
                  className="input text-sm py-1.5"
                  title="Record the client's response"
                >
                  <option>Submitted</option>
                  <option>Approved</option>
                  <option>Revise & Resubmit</option>
                </select>
              )
            )}
          </div>
        </div>
        {submittal.notes && <p className="text-sm text-text-secondary">{submittal.notes}</p>}
        {!isDraft && (
          <div className="mt-4 flex items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-sm text-fg-2">
            <Lock size={15} className="text-accent shrink-0" />
            <span className="flex-1">
              {revLabel} was submitted{submittal.submittedAt ? ` on ${new Date(submittal.submittedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` : ''} and is read-only.
              {' '}Record the client's response with the status menu; make changes in a new revision.
            </span>
            {canEdit && (openDraft ? (
              <button onClick={() => navigate(`/projects/${projectId}/submittals/${openDraft.id}`)} className="btn-secondary text-sm whitespace-nowrap">
                Open Rev {openDraft.revNumber} (Draft)
              </button>
            ) : projectRevisions[0]?.id === submittal.id ? (
              <button onClick={handleRevise} disabled={revising} className="btn-orange text-sm whitespace-nowrap disabled:opacity-60">
                {revising ? <Loader2 size={14} className="animate-spin" /> : <GitBranch size={14} />}
                Revise → Rev {(submittal.revNumber ?? 0) + 1}
              </button>
            ) : null)}
          </div>
        )}
        {followsBom && (
          <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-border bg-surface px-4 py-3 text-sm text-fg-2">
            <Info size={15} className="text-accent shrink-0 mt-0.5" />
            <span>
              <strong className="text-accent">{revLabel} follows the D-Tools BoM.</strong> Each sync updates its lines
              until it's submitted or a change order appears. Your cutsheets, notes, RFIs, removed items and order are kept.
            </span>
          </div>
        )}
        <div className="flex gap-3 mt-4 pt-4 border-t border-border">
          <button
            disabled={exporting}
            onClick={async () => {
              if (!project) return;
              const stale = submittal.items.filter((i) => highlightStateOf(i) === 'stale');
              if (stale.length && !window.confirm(
                `${stale.length} line${stale.length === 1 ? ' has' : 's have'} highlights drawn on an older cutsheet (${stale.map((i) => i.model).join(', ')}). They won't print until checked. Export anyway?`,
              )) return;
              setExporting(true);
              try {
                const filed = await exportSubmittalPDF(submittal, project, allRfis.filter((r) => r.projectId === projectId), {
                  revisions: projectRevisions,
                  lineage,
                  changeOrders: allChangeOrders.filter((c) => c.projectId === projectId),
                });
                // The first export after a revision froze is the PDF as sent.
                if (!isDraft && !submittal.sentFileUrl && filed?.sharepointWebUrl && canEdit) {
                  updateSubmittal(submittalId!, { sentFileUrl: filed.sharepointWebUrl });
                }
              } catch (err) {
                console.error('PDF export failed:', err);
                alert(`PDF export failed: ${err instanceof Error ? err.message : String(err)}`);
              } finally {
                setExporting(false);
              }
            }}
            className="btn-primary text-sm"
          >
            {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
            {exporting ? 'Generating...' : 'Export PDF'}
          </button>
          {editable && (
            <>
              <button onClick={() => setShowCSVImport(true)} className="btn-secondary text-sm"><Upload size={14} /> Import CSV</button>
              <button onClick={() => setShowAddItem(true)} className="btn-secondary text-sm"><Plus size={14} /> Add Line Item</button>
            </>
          )}
          {editable && isSupabaseConfigured() && (
            <button
              onClick={handleSyncCutsheets}
              disabled={syncingCutsheets}
              className="btn-secondary text-sm disabled:opacity-60"
              title="Check the cutsheet repository for any items still missing a cutsheet and attach matches"
            >
              {syncingCutsheets ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
              {syncingCutsheets ? 'Syncing…' : 'Sync cutsheets from repository'}
            </button>
          )}
        </div>
        {cutsheetSyncMsg && (
          <div className="mt-3 text-xs text-fg-2">{cutsheetSyncMsg}</div>
        )}
      </div>

      {/* Excluded items: line items the user removed (restorable) plus BoM
          rows the import skipped (labor + house manufacturers). */}
      {excludedTotal > 0 && (
        <div className="bg-surface-2 rounded-xl border border-border shadow-sm mb-6 overflow-hidden">
          <button
            onClick={() => setExcludedExpanded((v) => !v)}
            className="w-full flex items-center gap-3 px-5 py-3 hover:bg-surface/50 transition-colors text-left"
          >
            <Filter size={16} className="text-orange flex-shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-accent">
                {excludedTotal} excluded item{excludedTotal === 1 ? '' : 's'}
              </div>
              <div className="text-xs text-fg-2 mt-0.5">
                {[
                  removedItems.length > 0 ? `${removedItems.length} removed from this submittal` : '',
                  excludedRows.length > 0 ? `${excludedRows.length} skipped at import (labor and house manufacturers)` : '',
                ].filter(Boolean).join(' · ')}
              </div>
            </div>
            {excludedExpanded ? <ChevronDown size={16} className="text-fg-2" /> : <ChevronRight size={16} className="text-fg-2" />}
          </button>
          {excludedExpanded && (
            <div className="border-t border-border">
              <table className="w-full">
                <thead>
                  <tr className="bg-surface/60 text-fg-2 text-left text-[11px]">
                    <th className="px-5 py-2 font-semibold uppercase tracking-[0.05em]">Manufacturer</th>
                    <th className="px-5 py-2 font-semibold uppercase tracking-[0.05em]">Model</th>
                    <th className="px-5 py-2 font-semibold uppercase tracking-[0.05em]">Description</th>
                    <th className="px-5 py-2 font-semibold uppercase tracking-[0.05em] text-center" style={{ width: 60 }}>Qty</th>
                    <th className="px-5 py-2 font-semibold uppercase tracking-[0.05em]" style={{ width: 200 }}>Reason</th>
                    <th className="px-5 py-2" style={{ width: 170 }}></th>
                  </tr>
                </thead>
                <tbody>
                  {removedItems.length > 0 && (
                    <tr className="border-t border-border-soft">
                      <td colSpan={6} className="px-5 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-[0.05em] text-fg-2">
                        Removed from this submittal
                      </td>
                    </tr>
                  )}
                  {removedItems.map((item) => {
                    const label = `${item.manufacturer} ${item.model}`.trim();
                    const when = item.removedAt
                      ? new Date(item.removedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
                      : '';
                    return (
                      <tr key={item.id} className="border-t border-border-soft">
                        <td className="px-5 py-2.5 text-[13px] text-fg-2">{item.manufacturer}</td>
                        <td className="px-5 py-2.5 text-[13px] font-mono">{item.model}</td>
                        <td className="px-5 py-2.5 text-[13px]">{item.description}</td>
                        <td className="px-5 py-2.5 text-[13px] font-mono font-semibold text-center">{item.qty}</td>
                        <td className="px-5 py-2.5 text-[12px] text-fg-2 italic">
                          Removed{item.removedByName ? ` by ${item.removedByName}` : ''}{when ? `, ${when}` : ''}
                        </td>
                        <td className="px-5 py-2.5">
                          {editable && <div className="flex items-center justify-end gap-1.5">
                            <button
                              onClick={() => handleRestoreItem(item.id)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-border text-accent hover:bg-surface transition-colors"
                              title="Put this item back in the submittal with its cutsheet, rooms and notes"
                            >
                              <RotateCcw size={12} /> Restore
                            </button>
                            <button
                              onClick={() => handlePurgeItem(item.id, label)}
                              className="p-1.5 rounded hover:bg-red-50 text-text-secondary hover:text-red-500 transition-colors"
                              title="Delete permanently"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>}
                        </td>
                      </tr>
                    );
                  })}
                  {excludedRows.length > 0 && removedItems.length > 0 && (
                    <tr className="border-t border-border-soft">
                      <td colSpan={6} className="px-5 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-[0.05em] text-fg-2">
                        Skipped at import
                      </td>
                    </tr>
                  )}
                  {excludedRows.map((row) => (
                    <tr key={row.bomItemId} className="border-t border-border-soft">
                      <td className="px-5 py-2.5 text-[13px] text-fg-2">{row.manufacturer}</td>
                      <td className="px-5 py-2.5 text-[13px] font-mono">{row.model}</td>
                      <td className="px-5 py-2.5 text-[13px]">{row.description}</td>
                      <td className="px-5 py-2.5 text-[13px] font-mono font-semibold text-center">{row.qty}</td>
                      <td className="px-5 py-2.5 text-[12px] text-fg-2 italic">{row.reason}</td>
                      <td className="px-5 py-2.5">
                        {editable && <div className="flex items-center justify-end">
                          <button
                            onClick={() => handleAddExcluded(row)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-border text-accent hover:bg-surface transition-colors"
                            title="Add this item to the submittal anyway"
                          >
                            <Plus size={12} /> Add to submittal
                          </button>
                        </div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {highlightItemId && (() => {
        const hlItem = submittal.items.find((i) => i.id === highlightItemId);
        return hlItem ? (
          <CutsheetHighlighter
            item={hlItem}
            group={sheetGroup(hlItem)}
            projectId={projectId!}
            editable={editable}
            readOnlyReason={!isDraft ? `${revLabel} was submitted and is read-only.` : 'Only the project team can edit highlights.'}
            onSave={(lineId, next) => {
              updateItem(submittalId!, lineId, { cutsheetHighlights: next });
              if (next) setFileRefs((m) => new Map(m).set(lineId, next.fileRef));
            }}
            onClose={() => setHighlightItemId(null)}
          />
        ) : null;
      })()}

      {shareItemId && (() => {
        const shareItem = submittal.items.find((i) => i.id === shareItemId);
        return shareItem ? (
          <ShareCutsheetModal
            item={shareItem}
            candidates={shareCandidates(shareItem)}
            isAdmin={isAdmin}
            onClose={() => setShareItemId(null)}
            onPick={(fromId, addToAlsoCovers) => {
              const from = submittal.items.find((i) => i.id === fromId);
              shareCutsheetFrom(submittalId!, shareItem.id, fromId);
              setShareItemId(null);
              if (addToAlsoCovers && from?.cutsheetRepositoryId) {
                addRepoAlsoCovers(from.cutsheetRepositoryId, [shareItem.model])
                  .catch((err) => alert(`Couldn't add ${shareItem.model} to Also covers: ${err instanceof Error ? err.message : String(err)}`));
              }
            }}
          />
        ) : null;
      })()}

      {notesItemId && (() => {
        const notesItem = submittal.items.find((i) => i.id === notesItemId);
        return notesItem ? (
          <SubmittalItemNotesModal
            item={notesItem}
            projectId={projectId!}
            canEditNote={editable}
            canLogRfi={canEdit}
            lineage={lineage}
            onSaveNote={(next) => updateItem(submittalId!, notesItem.id, { notes: next })}
            onClose={() => setNotesItemId(null)}
          />
        ) : null;
      })()}

      {removedToast && (
        <div
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-4 bg-navy text-white rounded-xl px-4 py-3 shadow-lg"
          role="status"
        >
          <span className="text-sm font-medium">Removed {removedToast.label}</span>
          <button
            type="button"
            onClick={() => handleRestoreItem(removedToast.id)}
            className="inline-flex items-center gap-1 text-sm font-semibold text-orange"
          >
            <Undo2 size={14} /> Undo
          </button>
        </div>
      )}

      {/* Line items table */}
      {sortedItems.length === 0 ? (
        <div className="bg-surface-2 rounded-xl border border-border shadow-sm p-12 text-center">
          <p className="text-text-secondary mb-4">No line items yet.{editable ? ' Add equipment to this submittal.' : ''}</p>
          {editable && <div className="flex items-center justify-center gap-3">
            <button onClick={() => setShowAddItem(true)} className="btn-primary"><Plus size={16} /> Add First Item</button>
            {bomItems.length > 0 && (
              <button
                onClick={() => populateFromBoM(submittalId!, projectId!)}
                className="btn-secondary"
              >
                <Upload size={16} /> Populate from Project BoM
              </button>
            )}
          </div>}
        </div>
      ) : (
        <div className="bg-surface-2 rounded-xl border border-border shadow-sm overflow-hidden">
          {/* Scrolls sideways when chips (CO tags, shared sheets, RFIs) make rows wider than the page. */}
          <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="bg-navy text-white text-left">
                <th className="w-8 px-3 py-3"></th>
                <SortHeader label="Manufacturer" sortKey="manufacturer" sort={activeSort} onToggle={toggleSort} />
                <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider">Model</th>
                <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider">Description</th>
                <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-center">Qty</th>
                {showApprovalColumn && (
                  <SortHeader label="Approval" sortKey="approval" sort={activeSort} onToggle={toggleSort} />
                )}
                <SortHeader label="Cutsheet" sortKey="cutsheet" sort={activeSort} onToggle={toggleSort} />
                <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider">Notes</th>
                <th className="w-12 px-3 py-3"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {sortedItems.map((item, i) => (
                <tr
                  key={item.id}
                  draggable={canReorder && armedId === item.id}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', item.id); // Firefox needs data to start a drag
                    setDragId(item.id);
                  }}
                  onDragOver={(e) => {
                    if (!dragId) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    const r = e.currentTarget.getBoundingClientRect();
                    const after = e.clientY > r.top + r.height / 2;
                    if (dropTarget?.id !== item.id || dropTarget.after !== after) setDropTarget({ id: item.id, after });
                  }}
                  onDrop={(e) => { e.preventDefault(); handleDrop(); }}
                  onDragEnd={endDrag}
                  className={`hover:bg-surface/50 ${i % 2 === 1 ? 'bg-surface/30' : ''} ${dragId === item.id ? 'opacity-40' : ''} ${
                    dropTarget?.id === item.id && dragId !== item.id
                      ? dropTarget.after
                        ? '[&>td]:shadow-[inset_0_-2px_0_0_var(--color-orange)]'
                        : '[&>td]:shadow-[inset_0_2px_0_0_var(--color-orange)]'
                      : ''
                  }`}
                >
                  <td className="px-3 py-3 text-text-secondary">
                    <span
                      onMouseDown={() => canReorder && setArmedId(item.id)}
                      onMouseUp={() => setArmedId(null)}
                      title={canReorder ? 'Drag to reorder' : activeSort ? 'Clear the column sort to reorder' : undefined}
                      className={`inline-flex ${canReorder ? 'cursor-grab active:cursor-grabbing hover:text-accent' : 'opacity-30 cursor-not-allowed'}`}
                    >
                      <GripVertical size={14} />
                    </span>
                  </td>
                  <td className="px-4 py-3 text-sm font-medium text-text-primary">{item.manufacturer}</td>
                  <td className="px-4 py-3 text-sm font-mono text-text-secondary">
                    {item.model}
                    {item.ownerFurnished && (
                      <span className="ml-2 align-middle text-[9px] font-sans font-semibold bg-purple-100 text-purple-700 px-1 rounded" title="Owner Furnished Equipment">OFE</span>
                    )}
                    {isDraft && item.carriedFromItemId && priorLineById.get(item.carriedFromItemId)?.approvalState === 'revise' && (
                      <span
                        className="ml-2 align-middle text-[9px] font-sans font-semibold px-1 rounded"
                        style={{ background: 'var(--color-status-warn-bg)', color: 'var(--color-status-warn-fg)' }}
                        title="The client marked this line Revise on the previous revision"
                      >
                        REVISE REQUESTED
                      </span>
                    )}
                    {item.coMarks?.map((m) => {
                      const status = coStatus(m.co);
                      return (
                        <span
                          key={m.co}
                          className={`ml-2 align-middle text-[9px] font-sans font-semibold px-1 rounded whitespace-nowrap ${
                            status === 'Rejected' ? 'bg-red-50 text-red-700' : 'bg-orange/15 text-orange-dark'
                          }`}
                          title={status === 'Pending'
                            ? `From ${m.co}, still pending in D-Tools (not contracted)`
                            : status === 'Rejected' ? `${m.co} was rejected in D-Tools: take it out from the package page` : `From ${m.co}`}
                        >
                          {coTag(m, status)}
                        </span>
                      );
                    })}
                  </td>
                  <td className="px-4 py-3 text-sm text-text-secondary max-w-[260px]">
                    <TruncatedText text={item.description} />
                  </td>
                  <td className="px-4 py-3 text-sm text-text-primary text-center font-medium">{item.qty}</td>
                  {showApprovalColumn && (
                    <td className="px-4 py-3">
                      <ItemApprovalCell
                        state={(item.approvalState ?? 'pending') as SubmittalItemApprovalState}
                        editable={itemApprovalEditable}
                        onChange={(s) => setItemApproval(submittalId!, item.id, s)}
                      />
                    </td>
                  )}
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1.5 flex-wrap">
                    {uploadingItemId === item.id ? (
                      <span className="text-xs text-text-secondary inline-flex items-center gap-1.5">
                        <Loader2 size={12} className="animate-spin" />
                        Uploading…
                      </span>
                    ) : item.cutsheetRepositoryId ? (
                      <div className="flex items-center gap-1.5">
                        <span
                          className="text-xs text-blue-700 bg-blue-50 px-2 py-0.5 rounded-full flex items-center gap-1 max-w-[140px]"
                          title="Attached from SharePoint cutsheet repository"
                        >
                          <FolderCheck size={10} className="shrink-0" />
                          <span className="truncate">{item.cutSheetName || 'Repository'}</span>
                        </span>
                        {editable && <button
                          onClick={() => updateItem(submittalId!, item.id, { cutsheetRepositoryId: undefined, cutSheetName: undefined })}
                          className="p-0.5 rounded hover:bg-red-50 text-text-secondary hover:text-red-500 transition-colors"
                          title="Detach repository cutsheet"
                        >
                          <XIcon size={12} />
                        </button>}
                      </div>
                    ) : item.cutsheetStagingId ? (
                      <div className="flex items-center gap-1.5">
                        <span
                          className="text-xs text-orange-dark bg-orange/10 px-2 py-0.5 rounded-full flex items-center gap-1 max-w-[140px]"
                          title="Uploaded to SharePoint staging — pending admin review"
                        >
                          <Clock size={10} className="shrink-0" />
                          <span className="truncate">{item.cutSheetName || 'Pending review'}</span>
                        </span>
                        {editable && <button
                          onClick={() => updateItem(submittalId!, item.id, { cutsheetStagingId: undefined, cutSheetName: undefined })}
                          className="p-0.5 rounded hover:bg-red-50 text-text-secondary hover:text-red-500 transition-colors"
                          title="Detach staged cutsheet (file remains in /Staging/ for admin to clean up)"
                        >
                          <XIcon size={12} />
                        </button>}
                      </div>
                    ) : item.cutSheetPath || item.cutSheetData ? (
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs text-green-700 bg-green-50 px-2 py-0.5 rounded-full flex items-center gap-1 max-w-[120px]">
                          <Check size={10} className="shrink-0" />
                          <span className="truncate">{item.cutSheetPath || item.cutSheetName || 'Uploaded PDF'}</span>
                        </span>
                        {editable && <button
                          onClick={() => updateItem(submittalId!, item.id, { cutSheetPath: undefined, cutSheetData: undefined, cutSheetName: undefined })}
                          className="p-0.5 rounded hover:bg-red-50 text-text-secondary hover:text-red-500 transition-colors"
                        >
                          <XIcon size={12} />
                        </button>}
                      </div>
                    ) : !editable ? (
                      <span className="text-xs text-text-secondary">No cutsheet</span>
                    ) : (
                      <label className="text-xs text-accent hover:text-orange cursor-pointer font-medium transition-colors flex items-center gap-1">
                        <FileText size={12} />
                        Upload PDF
                        <input
                          type="file"
                          accept=".pdf"
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) handleCutSheetUpload(item.id, file);
                          }}
                        />
                      </label>
                    )}
                    {uploadingItemId !== item.id && hasCutsheet(item) && (
                      <HighlightButton
                        state={highlightStateOf(item)}
                        count={item.cutsheetHighlights?.boxes.length ?? 0}
                        editable={editable}
                        onClick={() => setHighlightItemId(item.id)}
                      />
                    )}
                    {(() => {
                      const others = sheetGroup(item).filter((o) => o.id !== item.id);
                      if (!others.length) return null;
                      const names = [...new Set(others.map((o) => o.model))];
                      return (
                        <span
                          className="text-[11px] text-accent bg-navy/5 border border-navy/15 px-1.5 py-0.5 rounded-full inline-flex items-center gap-1 max-w-[170px]"
                          title={`Prints once on the same sheet as ${others.map((o) => `${o.manufacturer} ${o.model}`).join(', ')}`}
                        >
                          <Link2 size={10} className="shrink-0" />
                          <span className="truncate">Shared with {names[0]}{names.length > 1 ? ` +${names.length - 1}` : ''}</span>
                        </span>
                      );
                    })()}
                    {editable && uploadingItemId !== item.id && shareCandidates(item).length > 0 && (
                      <button
                        onClick={() => setShareItemId(item.id)}
                        className="p-0.5 rounded text-text-secondary hover:text-accent hover:bg-surface transition-colors"
                        title="Use another line's cutsheet"
                        aria-label="Use another line's cutsheet"
                      >
                        <Link2 size={12} />
                      </button>
                    )}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    {(() => {
                      const lineIds = new Set(lineage(item.id));
                      const itemRfis = allRfis.filter((r) => !!r.submittalItemId && lineIds.has(r.submittalItemId) && r.status !== 'Void');
                      const openCount = itemRfis.filter((r) => r.status === 'Open').length;
                      const hasNote = item.notes.trim().length > 0;
                      return (
                        <button
                          onClick={() => setNotesItemId(item.id)}
                          title={hasNote ? item.notes : 'Add a note or log an RFI'}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                            hasNote || itemRfis.length > 0
                              ? 'border-border text-accent hover:bg-surface'
                              : 'border-dashed border-border text-text-secondary hover:text-accent hover:bg-surface'
                          }`}
                        >
                          <StickyNote size={12} />
                          {hasNote ? 'Note' : 'Notes'}
                          {openCount > 0 ? (
                            <span className="ml-0.5 px-1.5 py-px rounded-full bg-orange text-white text-[10px] font-semibold">
                              {openCount} open RFI{openCount === 1 ? '' : 's'}
                            </span>
                          ) : itemRfis.length > 0 ? (
                            <span className="ml-0.5 text-[10px] text-text-secondary">
                              {itemRfis.length} RFI{itemRfis.length === 1 ? '' : 's'}
                            </span>
                          ) : null}
                        </button>
                      );
                    })()}
                  </td>
                  <td className="px-3 py-3">
                    {editable && <button onClick={() => handleRemoveItem(item.id)} title="Remove from submittal (you can restore it from Excluded items)" className="p-1 rounded hover:bg-red-50 text-text-secondary hover:text-red-500 transition-colors">
                      <Trash2 size={14} />
                    </button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          <div className="px-6 py-3 bg-surface/50 border-t border-border text-sm text-text-secondary">
            {sortedItems.length} items &middot; {sortedItems.reduce((a, b) => a + b.qty, 0)} total qty
            {activeSort && (
              <>
                {' '}&middot; Sorted by {activeSort.key} ({activeSort.dir === 'asc' ? 'ascending' : 'descending'}).{' '}
                <button onClick={() => setSort(null)} className="text-accent hover:text-orange font-medium">
                  Back to custom order
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Add item modal */}
      <Modal open={showAddItem} onClose={() => setShowAddItem(false)} title="Add Line Item" wide>
        <form onSubmit={handleAddItem} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <label className="block">
              <span className="text-sm font-medium text-text-primary">Manufacturer <span className="text-red-500">*</span></span>
              <input value={itemForm.manufacturer} onChange={(e) => setItemForm({ ...itemForm, manufacturer: e.target.value })} required className="input mt-1.5" placeholder="e.g. Samsung" />
            </label>
            <label className="block">
              <span className="text-sm font-medium text-text-primary">Model Number <span className="text-red-500">*</span></span>
              <input value={itemForm.model} onChange={(e) => setItemForm({ ...itemForm, model: e.target.value })} required className="input mt-1.5" placeholder="e.g. QM85C" />
            </label>
          </div>
          <label className="block">
            <span className="text-sm font-medium text-text-primary">Description</span>
            <input value={itemForm.description} onChange={(e) => setItemForm({ ...itemForm, description: e.target.value })} className="input mt-1.5" placeholder="Brief description" />
          </label>
          <div className="grid grid-cols-2 gap-4">
            <label className="block">
              <span className="text-sm font-medium text-text-primary">Category</span>
              <select value={itemForm.category} onChange={(e) => setItemForm({ ...itemForm, category: e.target.value as ItemCategory })} className="input mt-1.5">
                {categories.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="text-sm font-medium text-text-primary">Quantity</span>
              <input type="number" min={1} value={itemForm.qty} onChange={(e) => setItemForm({ ...itemForm, qty: Number(e.target.value) })} className="input mt-1.5" />
            </label>
          </div>
          <label className="block">
            <span className="text-sm font-medium text-text-primary">Notes</span>
            <textarea value={itemForm.notes} onChange={(e) => setItemForm({ ...itemForm, notes: e.target.value })} rows={2} className="input mt-1.5" />
          </label>
          <div className="flex justify-end gap-3 pt-4 border-t border-border">
            <button type="button" onClick={() => setShowAddItem(false)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Add Item</button>
          </div>
        </form>
      </Modal>

      {/* Package details (Draft only) */}
      <Modal open={!!detailsForm} onClose={() => setDetailsForm(null)} title={`${revLabel} details`}>
        {detailsForm && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              updateSubmittal(submittalId!, { ...detailsForm, title: detailsForm.title.trim() || submittal.title });
              setDetailsForm(null);
            }}
            className="space-y-4"
          >
            <label className="block">
              <span className="text-sm font-medium text-text-primary">Package title</span>
              <input value={detailsForm.title} onChange={(e) => setDetailsForm({ ...detailsForm, title: e.target.value })} className="input mt-1.5" />
            </label>
            <div className="grid grid-cols-2 gap-4">
              <label className="block">
                <span className="text-sm font-medium text-text-primary">Prepared by</span>
                <input value={detailsForm.preparedBy} onChange={(e) => setDetailsForm({ ...detailsForm, preparedBy: e.target.value })} className="input mt-1.5" />
              </label>
              <label className="block">
                <span className="text-sm font-medium text-text-primary">Submitted to</span>
                <input value={detailsForm.submittedTo} onChange={(e) => setDetailsForm({ ...detailsForm, submittedTo: e.target.value })} className="input mt-1.5" placeholder="Client contact / GC" />
              </label>
            </div>
            <label className="block">
              <span className="text-sm font-medium text-text-primary">Notes</span>
              <textarea value={detailsForm.notes} onChange={(e) => setDetailsForm({ ...detailsForm, notes: e.target.value })} rows={3} className="input mt-1.5" />
            </label>
            <div className="flex justify-end gap-3 pt-4 border-t border-border">
              <button type="button" onClick={() => setDetailsForm(null)} className="btn-secondary">Cancel</button>
              <button type="submit" className="btn-primary">Save</button>
            </div>
          </form>
        )}
      </Modal>

      {/* CSV Import modal */}
      <CSVImportModal
        open={showCSVImport}
        onClose={() => setShowCSVImport(false)}
        onImport={handleCSVImport}
      />
    </div>
  );
}

/** A column header that toggles a view sort (asc → desc → off). */
function SortHeader({
  label, sortKey, sort, onToggle,
}: {
  label: string;
  sortKey: SortKey;
  sort: SortState;
  onToggle: (key: SortKey) => void;
}) {
  const active = sort?.key === sortKey;
  const Icon = !active ? ArrowUpDown : sort.dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <th
      className="px-4 py-3 text-xs font-semibold uppercase tracking-wider"
      aria-sort={!active ? 'none' : sort.dir === 'asc' ? 'ascending' : 'descending'}
    >
      <button
        type="button"
        onClick={() => onToggle(sortKey)}
        className={`inline-flex items-center gap-1 uppercase tracking-wider transition-colors ${active ? 'text-orange' : 'text-white hover:text-orange-light'}`}
        title={`Sort by ${label.toLowerCase()}`}
      >
        {label}
        <Icon size={12} className={active ? '' : 'opacity-60'} />
      </button>
    </th>
  );
}

/**
 * One-line text that truncates with an ellipsis and, when it is actually cut
 * off, shows the full text in a popover on hover. The popover is portaled to
 * <body> with fixed positioning so the table card's overflow-hidden can't
 * clip it on the bottom rows.
 */
function TruncatedText({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);

  const show = () => {
    const el = ref.current;
    if (!el || el.scrollWidth <= el.clientWidth) return; // fits, nothing hidden
    const r = el.getBoundingClientRect();
    // Open below the cell; flip above when too close to the bottom edge.
    const above = r.bottom + 160 > window.innerHeight;
    setPos({
      left: Math.max(8, Math.min(r.left, window.innerWidth - 408)),
      top: above ? r.top - 6 : r.bottom + 6,
      above,
    });
  };

  return (
    <>
      <div ref={ref} className="truncate" onMouseEnter={show} onMouseLeave={() => setPos(null)}>
        {text}
      </div>
      {pos && createPortal(
        <div
          role="tooltip"
          className="fixed z-50 max-w-[400px] rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-text-primary shadow-lg pointer-events-none whitespace-normal break-words"
          style={{ left: pos.left, top: pos.top, transform: pos.above ? 'translateY(-100%)' : undefined }}
        >
          {text}
        </div>,
        document.body,
      )}
    </>
  );
}

// =============================================================================
// ItemApprovalCell — per-row approve / revise toggle. Only interactive while
// the package is Submitted or R&R; renders a static badge otherwise.
// =============================================================================

function ItemApprovalCell({
  state, editable, onChange,
}: {
  state: SubmittalItemApprovalState;
  editable: boolean;
  onChange: (next: SubmittalItemApprovalState) => void;
}) {
  const STATE_BADGE: Record<SubmittalItemApprovalState, { bg: string; fg: string; label: string }> = {
    pending:  { bg: 'var(--color-status-neutral-bg)', fg: 'var(--color-status-neutral-fg)', label: 'Pending'  },
    approved: { bg: 'var(--color-status-success-bg)', fg: 'var(--color-status-success-fg)', label: 'Approved' },
    revise:   { bg: 'var(--color-status-warn-bg)', fg: 'var(--color-status-warn-fg)', label: 'Revise'   },
  };
  const s = STATE_BADGE[state];

  if (!editable) {
    return (
      <span
        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold whitespace-nowrap"
        style={{ background: s.bg, color: s.fg }}
      >
        {state === 'approved' && <Check size={11} />}
        {s.label}
      </span>
    );
  }

  // Editable mode — three-segment pill: Pending · Approve · Revise
  return (
    <div className="inline-flex items-center gap-1">
      <span
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap"
        style={{ background: s.bg, color: s.fg }}
      >
        {s.label}
      </span>
      <div className="inline-flex items-center gap-1">
        {state !== 'approved' && (
          <button
            onClick={() => onChange('approved')}
            className="px-2 py-0.5 text-[11px] font-medium rounded-md text-green-700 hover:bg-green-50 border border-green-200"
            title="Approve this item"
          >
            <Check size={11} />
          </button>
        )}
        {state !== 'revise' && (
          <button
            onClick={() => onChange('revise')}
            className="px-2 py-0.5 text-[11px] font-medium rounded-md text-amber-700 hover:bg-amber-50 border border-amber-200"
            title="Mark as needing revision"
          >
            R&amp;R
          </button>
        )}
        {state !== 'pending' && (
          <button
            onClick={() => onChange('pending')}
            className="p-1 rounded-md text-fg-2 hover:bg-surface"
            title="Reset to Pending"
          >
            <RotateCcw size={11} />
          </button>
        )}
      </div>
    </div>
  );
}

/** Opens the cutsheet viewer. Shows the highlight count, or a warning when
 *  the highlights were drawn on a file that has since been replaced. */
function HighlightButton({ state, count, editable, onClick }: {
  state: HighlightState;
  count: number;
  editable: boolean;
  onClick: () => void;
}) {
  if (state === 'stale') {
    return (
      <button
        onClick={onClick}
        className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded-full inline-flex items-center gap-1 hover:bg-amber-100"
        title="The cutsheet changed since these highlights were drawn. They won't print until checked."
      >
        <AlertTriangle size={10} /> Check highlights
      </button>
    );
  }
  if (!count && !editable) return null;
  return (
    <button
      onClick={onClick}
      className={`text-[11px] font-medium px-1.5 py-0.5 rounded-full inline-flex items-center gap-1 transition-colors ${
        count ? 'text-yellow-900 bg-yellow-100 hover:bg-yellow-200' : 'text-text-secondary hover:text-accent hover:bg-surface'
      }`}
      title={count ? `${count} highlight${count === 1 ? '' : 's'}: open the cutsheet` : 'Open the cutsheet to highlight it'}
    >
      <Highlighter size={11} />
      {count ? count : 'Highlight'}
    </button>
  );
}
