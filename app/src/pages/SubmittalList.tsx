// Submittal package landing page. A project has ONE submittal package,
// tracked as revisions (Rev 0, Rev 1, …); see
// Product Spec/submittal-revisions-spec.md.
//
// First open: with D-Tools linked and the BoM synced, Rev 0 is created as a
// Draft straight away (lines, exclusions and repository cutsheets ready).
// Not linked: Connect D-Tools links the whole project (Project Quote, BoM,
// change orders) and Rev 0 follows once the BoM lands. A Draft Rev 0 on a
// project with no change orders follows the BoM on every sync.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { FileText, Link2, Loader2, RefreshCw, GitBranch, Trash2, ExternalLink, Info, FilePlus2 } from 'lucide-react';
import { useStore } from '../store';
import { useAuth } from '../contexts/AuthContext';
import { StatusBadge } from '../components/StatusBadge';
import { ProjectHeader } from '../components/ProjectHeader';
import { PhaseRibbon } from '../components/PhaseRibbon';
import { DToolsImportPicker, type DToolsListedProject } from '../components/DToolsImportPicker';
import { isSupabaseConfigured } from '../lib/supabase';
import { PackageChangesSection } from '../components/PackageChanges';
import { ReviewChangesModal, type ReviewSelection } from '../components/ReviewChangesModal';
import { computePackageChanges } from '../utils/submittalChanges';
import type { Submittal } from '../types';

const fmtDate = (iso?: string) =>
  iso ? new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';

export function SubmittalList() {
  const { projectId } = useParams();
  const navigate = useNavigate();
  const { isAdmin, user } = useAuth();
  const project = useStore((s) => s.projects.find((p) => p.id === projectId));
  const allSubmittals = useStore((s) => s.submittals);
  const allBoM = useStore((s) => s.projectBoM);
  const changeOrders = useStore((s) => s.changeOrders);
  const coSettings = useStore((s) => s.coSettings);
  const includeCoInPackage = useStore((s) => s.includeCoInPackage);
  const applyBomChanges = useStore((s) => s.applyBomChanges);
  const [reviewing, setReviewing] = useState(false);
  const myProjectIds = useStore((s) => s.myProjectIds);
  const notices = useStore((s) => s.bomFollowNotices);
  const createRev0 = useStore((s) => s.createRev0);
  const reviseSubmittal = useStore((s) => s.reviseSubmittal);
  const discardDraftRevision = useStore((s) => s.discardDraftRevision);
  const followBoMForProject = useStore((s) => s.followBoMForProject);
  const linkDToolsAndSyncBoM = useStore((s) => s.linkDToolsAndSyncBoM);
  const syncDToolsBoM = useStore((s) => s.syncDToolsBoM);

  const revisions = useMemo(
    () => allSubmittals
      .filter((x) => x.projectId === projectId)
      .sort((a, b) => (b.revNumber ?? 0) - (a.revNumber ?? 0)),
    [allSubmittals, projectId],
  );
  const bomCount = useMemo(() => allBoM.filter((b) => b.projectId === projectId).length, [allBoM, projectId]);
  // Changes since the last submitted revision, explained by change order.
  const changes = useMemo(() => {
    if (!project) return null;
    const projectCos = changeOrders.filter((c) => c.projectId === projectId);
    const bom = allBoM.filter((b) => b.projectId === projectId);
    // A Draft Rev 0 that follows the BoM with no COs has nothing to explain.
    if (projectCos.length === 0 && revisions.every((r) => r.status === 'Draft')) return null;
    return computePackageChanges({
      project,
      revisions,
      bom,
      changeOrders: projectCos,
      coSettings: coSettings.filter((c) => c.projectId === projectId),
    });
  }, [project, projectId, changeOrders, allBoM, revisions, coSettings]);
  const canEdit = isAdmin || (!!projectId && myProjectIds.has(projectId));
  const current = revisions[0];
  const draft = revisions.find((r) => r.status === 'Draft');
  const linked = !!project?.dtoolsProjectId;
  const syncing = project?.dtoolsBomStatus === 'loading';

  const [showPicker, setShowPicker] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // First open: with the BoM synced, start Rev 0 straight away. Runs once per
  // project; a failure shows here rather than retrying in a loop.
  const autoStarted = useRef<string | null>(null);
  useEffect(() => {
    if (!projectId || !canEdit || revisions.length > 0 || bomCount === 0 || syncing) return;
    if (autoStarted.current === projectId) return;
    autoStarted.current = projectId;
    setBusy('Setting up Rev 0…');
    createRev0(projectId, user?.fullName ?? '')
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(null));
  }, [projectId, canEdit, revisions.length, bomCount, syncing, createRev0, user?.fullName]);

  // A following Draft Rev 0 catches up with the current BoM on every visit.
  useEffect(() => {
    if (projectId && canEdit) followBoMForProject(projectId);
  }, [projectId, canEdit, bomCount, followBoMForProject]);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleRevise = (from: Submittal) =>
    run(`Creating Rev ${(current?.revNumber ?? 0) + 1}…`, async () => {
      const id = await reviseSubmittal(from.id);
      navigate(`/projects/${projectId}/submittals/${id}`);
    });

  const handleDiscard = (rev: Submittal) => {
    if (!confirm(`Discard Rev ${rev.revNumber} (Draft)? Its lines and edits are deleted. RFIs raised on it stay in the RFI log and move back to Rev ${(rev.revNumber ?? 1) - 1}.`)) return;
    discardDraftRevision(rev.id);
  };

  const notice = draft ? notices[draft.id] : undefined;

  // Review changes: the ticked COs and BoM changes go into the open Draft.
  const handleReview = (sel: ReviewSelection) => {
    if (!projectId) return;
    setReviewing(false);
    void run('Adding the changes to the package…', async () => {
      const notes: string[] = [];
      let revNumber = 0;
      for (const n of sel.coNumbers) {
        const res = await includeCoInPackage(projectId, n, true, user?.fullName ?? undefined);
        notes.push(...res.notes);
        revNumber = res.revNumber;
      }
      if (sel.bomTargets.length) {
        const res = await applyBomChanges(projectId, sel.bomTargets);
        notes.push(...res.notes);
        revNumber = res.revNumber;
      }
      if (notes.length) setError(`Added to Rev ${revNumber}, with notes: ${notes.join(' ')}`);
    });
  };

  // Include in package: the CO's lines go into the open Draft (or a new one).
  const handleIncludeCo = (coNumber: string, include: boolean) => {
    if (!projectId) return;
    if (include && !draft && current) {
      if (!confirm(`Every revision has been submitted. Start Rev ${(current.revNumber ?? 0) + 1} from Rev ${current.revNumber ?? 0} and add ${coNumber}'s lines to it?`)) return;
    }
    if (!include && !confirm(`Take ${coNumber}'s changes back out of Rev ${draft?.revNumber ?? 0}? Lines it added are deleted (with their cutsheet links and notes), and quantities it changed go back.`)) return;
    void run(include ? `Adding ${coNumber} to the package…` : `Taking ${coNumber} out…`, async () => {
      const res = await includeCoInPackage(projectId, coNumber, include, user?.fullName ?? undefined);
      if (res.notes.length) setError(`${coNumber} added to Rev ${res.revNumber}, with notes: ${res.notes.join(' ')}`);
    });
  };

  return (
    <div className="px-8 pt-7 pb-10 max-w-[1400px]">
      {project && <ProjectHeader project={project} />}
      <div className="mt-5">
        <PhaseRibbon phase="Post-Sales" toolLabel="Submittals" toolIcon={FileText} />
      </div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h2 className="text-[22px] font-bold text-accent m-0">Submittal Package</h2>
          <p className="text-[13px] text-fg-2 mt-1 m-0">
            One package per project, tracked as revisions. Submitting a revision freezes it; revise to make changes.
          </p>
        </div>
        {canEdit && current && !draft && (
          <button onClick={() => handleRevise(current)} disabled={!!busy} className="btn-orange disabled:opacity-60">
            <GitBranch size={16} /> Revise → Rev {(current.revNumber ?? 0) + 1}
          </button>
        )}
      </div>

      {error && (
        <div className="mb-5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      )}
      {busy && (
        <div className="mb-5 flex items-center gap-2 text-sm text-fg-2"><Loader2 size={14} className="animate-spin" /> {busy}</div>
      )}

      {revisions.length === 0 ? (
        <NoPackageYet
          linked={linked}
          syncing={syncing}
          bomCount={bomCount}
          canEdit={canEdit}
          busy={!!busy}
          onConnect={() => setShowPicker(true)}
          onSync={() => projectId && run('Syncing the D-Tools BoM…', () => syncDToolsBoM(projectId))}
          onStartEmpty={() => projectId && run('Setting up Rev 0…', () => createRev0(projectId, user?.fullName ?? ''))}
        />
      ) : (
        <>
          {draft?.followsBom && (
            <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-border bg-surface-2 px-4 py-3 text-sm text-fg-2">
              <Info size={16} className="text-accent shrink-0 mt-0.5" />
              <div>
                <strong className="text-accent">Rev {draft.revNumber} follows the D-Tools BoM.</strong>{' '}
                Each sync updates its lines until it's submitted or a change order appears. Your cutsheets, notes,
                RFIs, removed items and order are kept.
                {notice && !notice.stopped && (
                  <div className="mt-1 text-xs">
                    Last update {fmtDate(notice.at)}:{' '}
                    {[
                      notice.added.length ? `added ${notice.added.join(', ')}` : '',
                      notice.updated.length ? `updated ${notice.updated.join(', ')}` : '',
                      notice.dropped.length ? `dropped ${notice.dropped.join(', ')} (no longer in the BoM)` : '',
                    ].filter(Boolean).join('; ')}.
                  </div>
                )}
              </div>
            </div>
          )}
          {notice?.stopped && (
            <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-orange/40 bg-orange/5 px-4 py-3 text-sm text-fg-2">
              <Info size={16} className="text-orange shrink-0 mt-0.5" />
              <div>
                <strong className="text-accent">Change orders are in D-Tools,</strong> so Rev {draft?.revNumber ?? 0} stopped
                following the BoM. It's now the base bid package; changes from here on come through change orders.
              </div>
            </div>
          )}

          <div className="bg-surface-2 rounded-xl border border-border shadow-sm overflow-hidden">
            <table className="w-full">
              <thead>
                <tr className="bg-navy text-white text-left">
                  <th className="px-6 py-3 text-xs font-semibold uppercase tracking-wider">Revision</th>
                  <th className="px-6 py-3 text-xs font-semibold uppercase tracking-wider">Status</th>
                  <th className="px-6 py-3 text-xs font-semibold uppercase tracking-wider">Lines</th>
                  <th className="px-6 py-3 text-xs font-semibold uppercase tracking-wider">Created</th>
                  <th className="px-6 py-3 text-xs font-semibold uppercase tracking-wider">Submitted</th>
                  <th className="px-6 py-3 text-xs font-semibold uppercase tracking-wider">PDF as sent</th>
                  <th className="px-6 py-3"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {revisions.map((rev, i) => {
                  const basedOn = rev.basedOnId ? revisions.find((r) => r.id === rev.basedOnId) : undefined;
                  return (
                    <tr
                      key={rev.id}
                      onClick={() => navigate(`/projects/${projectId}/submittals/${rev.id}`)}
                      className={`cursor-pointer hover:bg-surface/50 transition-colors ${i % 2 === 1 ? 'bg-surface/30' : ''}`}
                    >
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm font-semibold text-accent">Rev {rev.revNumber ?? 0}</span>
                          {i === 0 && <span className="text-[10px] font-semibold uppercase tracking-wide text-orange">Current</span>}
                        </div>
                        <div className="text-xs text-fg-2 mt-0.5">
                          {rev.title}
                          {basedOn && <> · from Rev {basedOn.revNumber}</>}
                        </div>
                      </td>
                      <td className="px-6 py-4"><StatusBadge status={rev.status} /></td>
                      <td className="px-6 py-4 text-sm text-text-secondary">{rev.items.length}</td>
                      <td className="px-6 py-4 text-sm text-text-secondary">{fmtDate(rev.createdAt)}</td>
                      <td className="px-6 py-4 text-sm text-text-secondary">{fmtDate(rev.submittedAt)}</td>
                      <td className="px-6 py-4 text-sm">
                        {rev.sentFileUrl ? (
                          <a
                            href={rev.sentFileUrl}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 text-accent hover:text-orange"
                          >
                            Open <ExternalLink size={12} />
                          </a>
                        ) : (
                          <span className="text-fg-2">{rev.status === 'Draft' ? '—' : 'Not exported yet'}</span>
                        )}
                      </td>
                      <td className="px-6 py-4 text-right">
                        {canEdit && rev.status === 'Draft' && (rev.revNumber ?? 0) > 0 && (
                          <button
                            onClick={(e) => { e.stopPropagation(); handleDiscard(rev); }}
                            className="inline-flex items-center gap-1 text-xs text-text-secondary hover:text-red-500"
                            title="Discard this draft revision"
                          >
                            <Trash2 size={12} /> Discard
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {changes && (
            <PackageChangesSection
              changes={changes}
              canEdit={canEdit}
              onToggleInclude={(coNumber, include) => handleIncludeCo(coNumber, include)}
              onReview={() => setReviewing(true)}
            />
          )}
          {reviewing && changes && (
            <ReviewChangesModal changes={changes} onApply={handleReview} onClose={() => setReviewing(false)} />
          )}
        </>
      )}

      <DToolsImportPicker
        open={showPicker}
        onClose={() => setShowPicker(false)}
        onSelect={async (p: DToolsListedProject) => {
          if (!projectId) return;
          await linkDToolsAndSyncBoM(projectId, { dtoolsId: p.dtoolsId, number: p.number, projectTotal: p.projectTotal });
          setShowPicker(false);
        }}
        title="Connect this project to D-Tools"
        description="Links the whole project to D-Tools: the Project Quote, Bill of Materials and change orders sync from the selected D-Tools project. Rev 0 of the submittal package is set up from its BoM."
        errorLabel="Connect failed"
      />
    </div>
  );
}

/** Empty state before Rev 0 exists. */
function NoPackageYet({
  linked, syncing, bomCount, canEdit, busy, onConnect, onSync, onStartEmpty,
}: {
  linked: boolean;
  syncing: boolean;
  bomCount: number;
  canEdit: boolean;
  busy: boolean;
  onConnect: () => void;
  onSync: () => void;
  onStartEmpty: () => void;
}) {
  if (!canEdit) {
    return (
      <div className="bg-surface-2 rounded-xl border border-border shadow-sm p-10 text-center text-sm text-fg-2">
        No submittal package yet. A project team member starts Rev 0 by opening this page.
      </div>
    );
  }
  if (linked && (syncing || bomCount > 0)) {
    return (
      <div className="bg-surface-2 rounded-xl border border-border shadow-sm p-10 text-center text-sm text-fg-2 flex items-center justify-center gap-2">
        <Loader2 size={16} className="animate-spin" /> {syncing ? 'Syncing the D-Tools BoM…' : 'Setting up Rev 0…'}
      </div>
    );
  }
  return (
    <div className="bg-surface-2 rounded-xl border border-border shadow-sm p-10 text-center">
      <FileText size={40} className="mx-auto text-fg-2/60" />
      <h3 className="text-lg font-semibold text-accent mt-3 mb-1">
        {linked ? 'D-Tools is linked, but the BoM hasn\u2019t synced' : 'Connect D-Tools to start the package'}
      </h3>
      <p className="text-sm text-fg-2 max-w-[560px] mx-auto m-0">
        {linked
          ? 'Sync the BoM and Rev 0 is set up from it, with exclusions and repository cutsheets ready.'
          : 'Connecting links the whole project to D-Tools (Project Quote, BoM and change orders), then sets up Rev 0 from the BoM with exclusions and repository cutsheets ready.'}
      </p>
      <div className="flex items-center justify-center gap-3 mt-5">
        {linked ? (
          <button onClick={onSync} disabled={busy || !isSupabaseConfigured()} className="btn-primary disabled:opacity-60">
            <RefreshCw size={16} /> Sync BoM from D-Tools
          </button>
        ) : (
          <button onClick={onConnect} disabled={busy || !isSupabaseConfigured()} className="btn-primary disabled:opacity-60">
            <Link2 size={16} /> Connect D-Tools project
          </button>
        )}
        <button onClick={onStartEmpty} disabled={busy} className="btn-secondary disabled:opacity-60">
          <FilePlus2 size={16} /> Start without D-Tools
        </button>
      </div>
    </div>
  );
}
