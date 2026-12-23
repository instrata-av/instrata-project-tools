// Admin-only, read-only audit of the cutsheet repository for markups.
//
// Downloads every repository file with the signed-in admin's session (the
// same SharePoint download the PDF export uses) and checks it with
// utils/cutsheetMarkupAudit. Sorts files into Clean / Removable markups /
// Possibly flattened / Couldn't read, so we can size the cleanup needed
// before the repository holds clean manufacturer sheets only. The audit
// itself never writes to a file, the repository table or usage analytics.
// Results live in this page only; download the CSV to keep them.
//
// Cleanup (Phase B): a dry run strips the "Removable markups" files in the
// browser and checks each cleaned copy, without uploading anything. The real
// strip (run when Phase C's in-app highlight layer goes live) uploads each
// cleaned copy; the edge function archives the original under
// /Cutsheets/Archive/ before overwriting the file in place. Retire takes a
// file that isn't a manufacturer cutsheet out of the repository.
//
// Phase C: before a file is stripped, its markups are copied into the
// highlight layer of every open (Draft) submittal line that uses it and has
// no highlights of its own, so those packages print the same as before.
// Submitted revisions keep the PDF as sent.

import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowLeft, Download, ExternalLink, Loader2, Play, Square as StopIcon, Eraser, FlaskConical, Archive } from 'lucide-react';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { fetchFileBytes } from '../lib/storage';
import { useAuth } from '../contexts/AuthContext';
import { PageHeader } from '../components/ui';
import { getSharepointDownloadUrl } from '../utils/cutsheetSource';
import { auditCutsheetPdf, extractMarkupBoxes, stripCutsheetMarkups, type AuditResult, type MarkupAudit } from '../utils/cutsheetMarkupAudit';
import type { CutsheetHighlights } from '../types';

interface RepoRow {
  id: string;
  manufacturer: string;
  model_number: string;
  sharepoint_item_id: string;
  sharepoint_path: string;
  markups_stripped_at: string | null;
  archived_original_path: string | null;
}

/** Per-file cleanup state, keyed by repository id. */
type CleanupState =
  | { kind: 'dry-ok'; text: string }
  | { kind: 'skip'; text: string }
  | { kind: 'working'; text: string }
  | { kind: 'done'; text: string }
  | { kind: 'failed'; text: string };

interface AuditRow extends RepoRow {
  audit: MarkupAudit;
}

/** Open (Draft) submittal lines using a repository file, with no highlights
 *  of their own: the lines a strip carries the file's markups over to. */
async function draftLinesToCarry(repositoryId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from('submittal_items')
    .select('id, cutsheet_highlights, submittals!inner(status)')
    .eq('cutsheet_repository_id', repositoryId)
    .eq('submittals.status', 'Draft');
  if (error) throw new Error(`Submittal line lookup failed: ${error.message}`);
  return (data ?? [])
    .filter((l) => !(l.cutsheet_highlights as CutsheetHighlights | null)?.boxes?.length)
    .map((l) => l.id as string);
}

const PAGE_ROWS = 1000;
const CONCURRENCY = 3;

const RESULT_META: Record<AuditResult, { label: string; bg: string; fg: string; blurb: string }> = {
  clean:      { label: 'Clean',              bg: 'var(--color-status-success-bg)', fg: 'var(--color-status-success-fg)', blurb: 'No markups, not saved by Bluebeam' },
  removable:  { label: 'Removable markups',  bg: 'var(--color-status-info-bg)',    fg: 'var(--color-status-info-fg)',    blurb: 'Live highlights/boxes code can strip' },
  flattened:  { label: 'Possibly flattened', bg: 'var(--color-status-warn-bg)',    fg: 'var(--color-status-warn-fg)',    blurb: 'Last saved by Bluebeam, no live markups: needs a look' },
  unreadable: { label: "Couldn't read",      bg: 'var(--color-status-danger-bg)',  fg: 'var(--color-status-danger-fg)',  blurb: 'Download failed or the PDF is damaged' },
};
const RESULT_ORDER: AuditResult[] = ['flattened', 'removable', 'unreadable', 'clean'];

async function loadRepository(): Promise<RepoRow[]> {
  const out: RepoRow[] = [];
  for (let from = 0; ; from += PAGE_ROWS) {
    const { data, error } = await supabase
      .from('cutsheet_repository')
      .select('id, manufacturer, model_number, sharepoint_item_id, sharepoint_path, markups_stripped_at, archived_original_path')
      .order('manufacturer', { ascending: true })
      .order('model_number', { ascending: true })
      .range(from, from + PAGE_ROWS - 1);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as RepoRow[]));
    if (!data || data.length < PAGE_ROWS) return out;
  }
}

function markupSummary(a: MarkupAudit): string {
  return Object.entries(a.markupTypes).map(([t, n]) => `${n} ${t}`).join(', ');
}

function csvEscape(v: string | number | boolean): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function CutsheetAuditPage() {
  const { isAdmin } = useAuth();
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [total, setTotal] = useState(0);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<AuditResult | 'all'>('all');
  const [finishedAt, setFinishedAt] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const cancelRef = useRef(false);
  const [cleanup, setCleanup] = useState<Record<string, CleanupState>>({});
  const [cleanupRunning, setCleanupRunning] = useState<null | 'dry' | 'live'>(null);
  const setRowCleanup = (id: string, state: CleanupState) => setCleanup((cur) => ({ ...cur, [id]: state }));

  const counts = useMemo(() => {
    const c: Record<AuditResult, number> = { clean: 0, removable: 0, flattened: 0, unreadable: 0 };
    for (const r of rows) c[r.audit.result]++;
    return c;
  }, [rows]);

  const visible = useMemo(() => {
    const list = filter === 'all' ? rows : rows.filter((r) => r.audit.result === filter);
    return [...list].sort((a, b) =>
      RESULT_ORDER.indexOf(a.audit.result) - RESULT_ORDER.indexOf(b.audit.result)
      || a.manufacturer.localeCompare(b.manufacturer)
      || a.model_number.localeCompare(b.model_number));
  }, [rows, filter]);

  const run = async () => {
    setRunning(true);
    setError(null);
    setRows([]);
    setFinishedAt(null);
    setStopped(false);
    cancelRef.current = false;
    let repo: RepoRow[];
    try {
      repo = await loadRepository();
    } catch (err) {
      setError(`Couldn't load the repository: ${err instanceof Error ? err.message : String(err)}`);
      setRunning(false);
      return;
    }
    setTotal(repo.length);

    // Several rows can point at the same SharePoint file: check each file once.
    const byFile = new Map<string, RepoRow[]>();
    for (const r of repo) {
      const list = byFile.get(r.sharepoint_item_id) ?? [];
      list.push(r);
      byFile.set(r.sharepoint_item_id, list);
    }
    const queue = [...byFile.entries()];

    const worker = async () => {
      while (queue.length > 0 && !cancelRef.current) {
        const [fileId, fileRows] = queue.shift()!;
        let audit: MarkupAudit;
        try {
          const url = await getSharepointDownloadUrl(fileId);
          audit = await auditCutsheetPdf(await fetchFileBytes(url));
        } catch (err) {
          audit = {
            result: 'unreadable', pages: 0, markupCount: 0, markupTypes: {}, producer: '', creator: '',
            bluebeamSaved: false, highlighterBlending: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
        setRows((cur) => [...cur, ...fileRows.map((r) => ({ ...r, audit }))]);
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    setRunning(false);
    setFinishedAt(new Date().toLocaleString());
  };

  const openFile = async (fileId: string) => {
    try {
      window.open(await getSharepointDownloadUrl(fileId), '_blank', 'noopener');
    } catch (err) {
      alert(`Couldn't open the file: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const removableRows = rows.filter((r) => r.audit.result === 'removable');
  const dryPassed = removableRows.filter((r) => cleanup[r.id]?.kind === 'dry-ok');
  const summarize = (removed: Record<string, number>) => Object.entries(removed).map(([t, n]) => `${n} ${t}`).join(', ');

  // Run one cleanup step over files with a few in flight at once.
  const overFiles = async (list: AuditRow[], step: (r: AuditRow) => Promise<void>) => {
    const queue = [...list];
    const worker = async () => {
      while (queue.length > 0) await step(queue.shift()!);
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  };

  /** Strip each file in the browser and check the cleaned copy. Uploads nothing. */
  const dryRunStrip = async () => {
    setCleanupRunning('dry');
    await overFiles(removableRows, async (r) => {
      setRowCleanup(r.id, { kind: 'working', text: 'Checking…' });
      try {
        const bytes = await fetchFileBytes(await getSharepointDownloadUrl(r.sharepoint_item_id));
        const [res, marks, lines] = await Promise.all([
          stripCutsheetMarkups(bytes), extractMarkupBoxes(bytes), draftLinesToCarry(r.id),
        ]);
        if (res.skipped || !res.bytes) {
          setRowCleanup(r.id, { kind: 'skip', text: res.skipped ?? 'Nothing to remove' });
        } else {
          const carry = marks.boxes.length && lines.length
            ? `; ${marks.boxes.length} highlight${marks.boxes.length === 1 ? '' : 's'} would carry over to ${lines.length} open draft line${lines.length === 1 ? '' : 's'}`
            : '';
          setRowCleanup(r.id, { kind: 'dry-ok', text: `Would remove ${summarize(res.removed)}${carry}; cleaned copy checks out` });
        }
      } catch (err) {
        setRowCleanup(r.id, { kind: 'failed', text: err instanceof Error ? err.message : String(err) });
      }
    });
    setCleanupRunning(null);
  };

  /** Strip for real: originals are archived by the edge function first. */
  const runStrip = async () => {
    const list = dryPassed;
    if (list.length === 0) return;
    if (!confirm(
      `Strip markups from ${list.length} repository file${list.length === 1 ? '' : 's'}?\n\n` +
      'Each original is copied to /Cutsheets/Archive/{Manufacturer}/ first, then the repository file is overwritten ' +
      'in place (same link). Its markups are copied into the highlights of open draft submittal lines that use it ' +
      'and have none of their own. Submitted revisions keep the PDF as sent.',
    )) return;
    setCleanupRunning('live');
    await overFiles(list, async (r) => {
      setRowCleanup(r.id, { kind: 'working', text: 'Stripping…' });
      try {
        const bytes = await fetchFileBytes(await getSharepointDownloadUrl(r.sharepoint_item_id));
        const [res, marks] = await Promise.all([stripCutsheetMarkups(bytes), extractMarkupBoxes(bytes)]);
        if (res.skipped || !res.bytes) {
          setRowCleanup(r.id, { kind: 'skip', text: res.skipped ?? 'Nothing to remove' });
          return;
        }
        // Carry the markups over first; undone below if the replace fails.
        // The strip leaves the page geometry alone and keeps the SharePoint
        // item id, so boxes keyed to that id stay valid on the clean file.
        const carried = marks.boxes.length ? await draftLinesToCarry(r.id) : [];
        if (carried.length) {
          const highlights: CutsheetHighlights = { fileRef: r.sharepoint_item_id, boxes: marks.boxes };
          const { error: hlErr } = await supabase.from('submittal_items').update({ cutsheet_highlights: highlights }).in('id', carried);
          if (hlErr) throw new Error(`Carrying highlights over failed: ${hlErr.message}`);
        }
        const undoCarry = async () => {
          if (carried.length) await supabase.from('submittal_items').update({ cutsheet_highlights: null }).in('id', carried);
        };
        const tempPath = `cleanup/${r.id}-${Date.now()}.pdf`;
        const { error: upErr } = await supabase.storage
          .from('cutsheet-temp')
          .upload(tempPath, new Blob([res.bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }), { upsert: false });
        if (upErr) { await undoCarry(); throw upErr; }
        const { data, error } = await supabase.functions.invoke<{ archivedOriginalPath?: string; error?: string }>('sharepoint-cutsheet', {
          body: { op: 'replaceRepositoryFile', repositoryId: r.id, storagePath: tempPath, removedCount: res.removedCount },
        });
        if (error || data?.error) {
          await undoCarry();
          throw error ?? new Error(data!.error);
        }
        const carryText = carried.length ? `; highlights carried to ${carried.length} open draft line${carried.length === 1 ? '' : 's'}` : '';
        setRowCleanup(r.id, { kind: 'done', text: `Removed ${summarize(res.removed)}${carryText}; original at ${data?.archivedOriginalPath ?? '/Archive/'}` });
      } catch (err) {
        setRowCleanup(r.id, { kind: 'failed', text: err instanceof Error ? err.message : String(err) });
      }
    });
    setCleanupRunning(null);
  };

  /** Take a non-cutsheet file out of the repository (file moves to /Archive/Retired/). */
  const retire = async (r: AuditRow) => {
    const reason = prompt(
      `Retire ${r.manufacturer} ${r.model_number} from the repository?\n\n` +
      'The file moves to /Cutsheets/Archive/Retired/ and its repository entry is deleted. Submittal lines using it ' +
      'lose their cutsheet link. Reason (kept in the function log):',
      'Not a manufacturer cutsheet',
    );
    if (reason === null) return;
    setRowCleanup(r.id, { kind: 'working', text: 'Retiring…' });
    try {
      const { data, error } = await supabase.functions.invoke<{ retiredPath?: string; unlinkedSubmittalLines?: number; error?: string }>('sharepoint-cutsheet', {
        body: { op: 'retireRepositoryEntry', repositoryId: r.id, reason },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      setRows((cur) => cur.filter((x) => x.id !== r.id));
      setTotal((t) => Math.max(0, t - 1));
      alert(`Retired. File moved to ${data?.retiredPath}. ${data?.unlinkedSubmittalLines ?? 0} submittal line(s) lost the link.`);
    } catch (err) {
      setRowCleanup(r.id, { kind: 'failed', text: err instanceof Error ? err.message : String(err) });
    }
  };

  const downloadCsv = () => {
    const header = ['Manufacturer', 'Model', 'Result', 'Live markups', 'Markup types', 'Last saved by (producer)', 'Creator', 'Saved by Bluebeam', 'Highlighter-style blending', 'Pages', 'SharePoint path', 'Error', 'Cleanup'];
    const lines = visible.map((r) => [
      r.manufacturer, r.model_number, RESULT_META[r.audit.result].label, r.audit.markupCount, markupSummary(r.audit),
      r.audit.producer, r.audit.creator, r.audit.bluebeamSaved ? 'yes' : 'no', r.audit.highlighterBlending ? 'yes' : 'no',
      r.audit.pages, r.sharepoint_path, r.audit.error ?? '',
      cleanup[r.id]?.text ?? (r.markups_stripped_at ? `Cleaned ${r.markups_stripped_at.slice(0, 10)}` : ''),
    ].map(csvEscape).join(','));
    const blob = new Blob([[header.join(','), ...lines].join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `cutsheet-markup-audit-${new Date().toISOString().slice(0, 10)}${filter === 'all' ? '' : `-${filter}`}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  if (!isAdmin) {
    return <div className="px-8 pt-7 pb-10"><div className="text-fg-2 text-sm">Admin access required.</div></div>;
  }

  const done = rows.length;

  return (
    <div className="px-8 pt-7 pb-10 max-w-[1400px]">
      <Link to="/cutsheet-review" className="inline-flex items-center gap-1 text-sm text-text-secondary hover:text-accent mb-4 transition-colors">
        <ArrowLeft size={14} /> Back to Cutsheet Review
      </Link>
      <PageHeader
        eyebrow="SharePoint · Cutsheet Repository"
        title="Repository Markup Audit"
        subtitle={
          <>
            Checks every repository file for Bluebeam highlights and other markups. Read-only: it downloads each
            file and changes nothing. Results stay on this page until you leave it, so download the CSV to keep them.
          </>
        }
        actions={
          <div className="flex gap-2">
            {rows.length > 0 && !running && (
              <button onClick={downloadCsv} className="btn-secondary"><Download size={16} /> Download CSV</button>
            )}
            {running ? (
              <button onClick={() => { cancelRef.current = true; setStopped(true); }} className="btn-secondary"><StopIcon size={14} /> Stop</button>
            ) : (
              <button onClick={run} disabled={!isSupabaseConfigured()} className="btn-primary disabled:opacity-60">
                <Play size={14} /> {rows.length > 0 ? 'Run again' : 'Run audit'}
              </button>
            )}
          </div>
        }
      />

      {!isSupabaseConfigured() && (
        <div className="mb-5 rounded-lg border border-border bg-surface-2 px-4 py-3 text-sm text-fg-2">
          The audit reads the live repository, so it needs the app connected to Supabase (not demo mode).
        </div>
      )}
      {error && (
        <div className="mb-5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-center gap-2">
          <AlertCircle size={16} /> {error}
        </div>
      )}

      {(running || total > 0) && (
        <div className="mb-5">
          <div className="flex items-center justify-between text-sm text-fg-2 mb-1.5">
            <span className="inline-flex items-center gap-2">
              {running && <Loader2 size={14} className="animate-spin" />}
              {running ? `Checked ${done} of ${total} cutsheets…` : `Checked ${done} of ${total} cutsheets${stopped && done < total ? ' (stopped)' : ''}.`}
            </span>
            {finishedAt && <span>Finished {finishedAt}</span>}
          </div>
          <div className="h-2 rounded-full bg-surface border border-border overflow-hidden">
            <div className="h-full bg-orange transition-all" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
          </div>
        </div>
      )}

      {rows.length > 0 && (
        <>
          <div className="grid grid-cols-4 gap-3 mb-5">
            {RESULT_ORDER.map((key) => {
              const m = RESULT_META[key];
              const active = filter === key;
              return (
                <button
                  key={key}
                  onClick={() => setFilter(active ? 'all' : key)}
                  className={`text-left rounded-xl border px-4 py-3 bg-surface-2 shadow-sm transition-colors ${active ? 'border-accent ring-2 ring-accent/20' : 'border-border hover:border-accent/40'}`}
                >
                  <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-semibold" style={{ background: m.bg, color: m.fg }}>{m.label}</span>
                  <div className="text-2xl font-bold text-accent mt-1.5">{counts[key]}</div>
                  <div className="text-xs text-fg-2 mt-0.5">{m.blurb}</div>
                </button>
              );
            })}
          </div>

          {removableRows.length > 0 && !running && (
            <div className="mb-5 rounded-xl border border-border bg-surface-2 shadow-sm px-5 py-4">
              <div className="flex items-start gap-4">
                <Eraser size={18} className="text-accent shrink-0 mt-0.5" />
                <div className="flex-1 text-sm text-fg-2">
                  <div className="font-semibold text-accent">Strip markups from {removableRows.length} file{removableRows.length === 1 ? '' : 's'}</div>
                  <p className="m-0 mt-1">
                    The dry run strips each file in your browser and checks the cleaned copy (same pages, no markups left)
                    without uploading anything. The real strip archives each original under /Cutsheets/Archive/ first, then
                    overwrites the repository file in place.
                  </p>
                  <p className="m-0 mt-1 text-orange-dark">
                    Planned to run when the in-app highlight layer (Phase C) goes live: until then these sheets would print
                    without highlights.
                  </p>
                  {(cleanupRunning || Object.keys(cleanup).length > 0) && (
                    <div className="mt-2 text-xs">
                      {['dry-ok', 'skip', 'done', 'failed'].map((k) => {
                        const n = removableRows.filter((r) => cleanup[r.id]?.kind === k).length;
                        const label = { 'dry-ok': 'ready', skip: 'skipped', done: 'stripped', failed: 'failed' }[k];
                        return n ? <span key={k} className="mr-3">{n} {label}</span> : null;
                      })}
                      {cleanupRunning && <span className="inline-flex items-center gap-1"><Loader2 size={12} className="animate-spin" /> working…</span>}
                    </div>
                  )}
                </div>
                <div className="flex gap-2 shrink-0">
                  <button onClick={dryRunStrip} disabled={!!cleanupRunning} className="btn-secondary disabled:opacity-60">
                    <FlaskConical size={14} /> Dry run
                  </button>
                  <button
                    onClick={runStrip}
                    disabled={!!cleanupRunning || dryPassed.length === 0}
                    className="btn-primary disabled:opacity-60"
                    title={dryPassed.length === 0 ? 'Run the dry run first' : `Strip the ${dryPassed.length} files that passed the dry run`}
                  >
                    <Eraser size={14} /> {dryPassed.length ? `Strip ${dryPassed.length} file${dryPassed.length === 1 ? '' : 's'}` : 'Strip files'}
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="bg-surface-2 rounded-xl border border-border shadow-sm overflow-hidden">
            <div className="px-5 py-2.5 border-b border-border text-xs text-fg-2 flex items-center justify-between">
              <span>{filter === 'all' ? `All ${visible.length} cutsheets` : `${visible.length} ${RESULT_META[filter].label.toLowerCase()}`}</span>
              {filter !== 'all' && <button onClick={() => setFilter('all')} className="text-accent hover:text-orange font-medium">Show all</button>}
            </div>
            <table className="w-full">
              <thead>
                <tr className="bg-navy text-white text-left text-xs uppercase tracking-wider">
                  <th className="px-4 py-2.5 font-semibold">Manufacturer</th>
                  <th className="px-4 py-2.5 font-semibold">Model</th>
                  <th className="px-4 py-2.5 font-semibold">Result</th>
                  <th className="px-4 py-2.5 font-semibold">Live markups</th>
                  <th className="px-4 py-2.5 font-semibold">Last saved by</th>
                  <th className="px-4 py-2.5 font-semibold" title="Multiply/Darken blending or a see-through fill: what a flattened highlighter leaves behind, but also common in manufacturer artwork">Highlighter blending</th>
                  <th className="px-4 py-2.5 font-semibold text-center">Pages</th>
                  <th className="px-4 py-2.5 font-semibold">Cleanup</th>
                  <th className="px-4 py-2.5"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {visible.map((r) => {
                  const m = RESULT_META[r.audit.result];
                  return (
                    <tr key={r.id} className="text-sm">
                      <td className="px-4 py-2.5 text-text-primary">{r.manufacturer}</td>
                      <td className="px-4 py-2.5 font-mono text-text-secondary">{r.model_number}</td>
                      <td className="px-4 py-2.5">
                        <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-semibold whitespace-nowrap" style={{ background: m.bg, color: m.fg }} title={r.audit.error}>
                          {m.label}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-text-secondary">{r.audit.markupCount > 0 ? markupSummary(r.audit) : '—'}</td>
                      <td className="px-4 py-2.5 text-text-secondary max-w-[240px] truncate" title={[r.audit.producer, r.audit.creator].filter(Boolean).join(' / ')}>
                        {r.audit.producer || r.audit.creator || '—'}
                      </td>
                      <td className="px-4 py-2.5 text-text-secondary">{r.audit.highlighterBlending ? 'Yes' : '—'}</td>
                      <td className="px-4 py-2.5 text-text-secondary text-center">{r.audit.pages || '—'}</td>
                      <td className="px-4 py-2.5 text-xs max-w-[260px]">
                        {(() => {
                          const c = cleanup[r.id];
                          if (c) {
                            const color = c.kind === 'failed' ? 'text-red-600' : c.kind === 'done' || c.kind === 'dry-ok' ? 'text-green-700' : 'text-fg-2';
                            return <span className={color} title={c.text}>{c.text}</span>;
                          }
                          if (r.markups_stripped_at) {
                            return <span className="text-green-700" title={r.archived_original_path ?? undefined}>Cleaned {r.markups_stripped_at.slice(0, 10)}</span>;
                          }
                          return <span className="text-fg-2">—</span>;
                        })()}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <button onClick={() => openFile(r.sharepoint_item_id)} className="inline-flex items-center gap-1 text-xs text-text-secondary hover:text-accent">
                          Open <ExternalLink size={11} />
                        </button>
                        <button
                          onClick={() => retire(r)}
                          disabled={!!cleanupRunning}
                          className="ml-3 inline-flex items-center gap-1 text-xs text-text-secondary hover:text-red-600 disabled:opacity-50"
                          title="Not a manufacturer cutsheet? Move it out of the repository"
                        >
                          <Archive size={11} /> Retire
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
