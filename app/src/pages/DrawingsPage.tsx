// Drawings + BoM Scrub (post-sales). Spec v0.2: Product Spec/drawings-bom-scrub-spec.md.
// CAD owns the drawing: engineers take a snapshot of the set's DXF (Snapshot
// tab), the Scrub tab compares the latest snapshot with the live D-Tools project,
// line notes say why, and pre-sales reviews the changes on the Pre-sales review
// tab. Locations optionally maps D-Tools locations (and excludes labor ones).
// Nothing is written to D-Tools. The v0.1 typed log (Log, Rooms & Typicals,
// Sheets & Revisions, setup wizard) is retired; its files stay until Phase 1 ships.
import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { PencilRuler, Plus, Loader2, AlertTriangle, X } from 'lucide-react';
import { useStore } from '../store';
import { ProjectHeader } from '../components/ProjectHeader';
import { PhaseRibbon } from '../components/PhaseRibbon';
import { createSet, dwUpdate, fetchPermissions, fetchSets, type DrawingPermissions, type DrawingSet } from '../lib/drawings';
import { DrawingsContext, useDrawingSet } from '../components/drawings/useDrawingSet';
import { SnapshotTab } from '../components/drawings/SnapshotTab';
import { ScrubTab } from '../components/drawings/ScrubTab';
import { PreSalesReviewTab } from '../components/drawings/PreSalesReviewTab';
import { LocationsTab } from '../components/drawings/LocationsTab';

const TABS = [
  { key: 'snapshot', label: 'Snapshot' },
  { key: 'scrub', label: 'Scrub' },
  { key: 'review', label: 'Pre-sales review' },
  { key: 'locations', label: 'Locations' },
] as const;
type TabKey = typeof TABS[number]['key'];

const DEFAULT_SET_NAME = 'AV - INSTALL';

export function DrawingsPage() {
  const { projectId = '' } = useParams();
  const project = useStore((s) => s.projects.find((p) => p.id === projectId));
  const [params, setParams] = useSearchParams();
  const tab = (TABS.some((t) => t.key === params.get('tab')) ? params.get('tab') : 'snapshot') as TabKey;
  const setTab = (t: TabKey) => setParams((p) => { p.set('tab', t); return p; }, { replace: true });

  const [sets, setSets] = useState<DrawingSet[] | null>(null);
  const [perms, setPerms] = useState<DrawingPermissions>({ canEdit: false, canSend: false, canReview: false });
  const [pageError, setPageError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const setId = params.get('set') ?? sets?.[0]?.id ?? null;
  const set = useMemo(() => sets?.find((s) => s.id === setId) ?? null, [sets, setId]);
  const state = useDrawingSet(set?.id ?? null);

  useEffect(() => {
    let live = true;
    Promise.all([fetchSets(projectId), fetchPermissions(projectId)])
      .then(([s, p]) => { if (live) { setSets(s); setPerms(p); } })
      .catch((e) => { if (live) { setSets([]); setPageError(e instanceof Error ? e.message : String(e)); } });
    return () => { live = false; };
  }, [projectId]);

  const newSet = async () => {
    const name = sets && sets.length > 0 ? window.prompt('Name of the new drawing set', '')?.trim() : DEFAULT_SET_NAME;
    if (!name) return;
    setCreating(true);
    try {
      const s = await createSet(projectId, name);
      setSets((prev) => [...(prev ?? []), s]);
      setParams((p) => { p.set('set', s.id); return p; }, { replace: true });
    } catch (e) {
      setPageError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  const error = pageError ?? state.error;

  /** Save fields on the set itself (status, wizard state) and keep the page's copy in step. */
  const patchSet = async (patch: Partial<Pick<DrawingSet, 'status' | 'setup' | 'generatedAt' | 'completeAt' | 'completeBy'>>) => {
    if (!set) return undefined;
    try {
      const saved = await dwUpdate<DrawingSet>('dw_sets', set.id, patch);
      setSets((prev) => prev?.map((s) => (s.id === saved.id ? saved : s)) ?? prev);
      return saved;
    } catch (e) {
      setPageError(e instanceof Error ? e.message : String(e));
      return undefined;
    }
  };


  return (
    <div className="px-8 pt-7 pb-10 max-w-[1600px]">
      {project && <ProjectHeader project={project} />}
      <div className="mt-5">
        <PhaseRibbon phase="Post-Sales" toolLabel="Drawings" toolIcon={PencilRuler} />
      </div>

      {error && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-status-danger-fg/30 bg-status-danger-bg px-4 py-2.5 text-sm text-status-danger-fg">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <div className="flex-1">{error}</div>
          <button onClick={() => { setPageError(null); state.setError(null); }} className="opacity-70 hover:opacity-100" aria-label="Dismiss"><X size={16} /></button>
        </div>
      )}

      {sets === null ? (
        <div className="flex items-center gap-2 text-sm text-fg-2 py-10"><Loader2 size={16} className="animate-spin" /> Loading drawing sets…</div>
      ) : sets.length === 0 ? (
        <div className="bg-surface-2 border border-border rounded-xl p-8 text-center">
          <PencilRuler size={28} className="mx-auto text-fg-3 mb-3" />
          <h2 className="text-base font-semibold text-accent m-0">No drawing set yet</h2>
          <p className="text-sm text-fg-2 mt-1 mb-4">
            Start a drawing set, then drop its DXF on the Snapshot tab. Tags, schedules and sheets are read from the drawing and compared with D-Tools; nothing is typed in.
          </p>
          {perms.canEdit ? (
            <button className="btn-primary text-sm" onClick={newSet} disabled={creating}>
              {creating ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Start “{DEFAULT_SET_NAME}”
            </button>
          ) : (
            <p className="text-xs text-fg-3">Only the project team can start a drawing log. Join the project from its overview page.</p>
          )}
        </div>
      ) : set && (
        <DrawingsContext.Provider value={{ ...state, projectId, set, perms, dtoolsLinked: !!project?.dtoolsProjectId, patchSet }}>
          {/* Set picker + tabs */}
          <div className="flex items-end justify-between gap-4 border-b border-border mb-4">
            <div className="flex gap-1">
              {TABS.map((t) => (
                <button key={t.key} onClick={() => setTab(t.key)}
                  className={`px-3.5 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
                    tab === t.key ? 'border-orange text-accent' : 'border-transparent text-fg-2 hover:text-accent'}`}>
                  {t.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 pb-1.5">
              {state.loading && <Loader2 size={14} className="animate-spin text-fg-3" />}
              <select className="input-sm" value={set.id}
                onChange={(e) => setParams((p) => { p.set('set', e.target.value); return p; }, { replace: true })}>
                {sets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              {perms.canEdit && (
                <button className="btn-secondary text-xs py-1.5 px-3" onClick={newSet} disabled={creating} title="Add another drawing set">
                  <Plus size={12} /> Set
                </button>
              )}
              {!perms.canEdit && <span className="text-xs text-fg-3">Read only</span>}
            </div>
          </div>

          {tab === 'snapshot' && <SnapshotTab onOpenScrub={() => setTab('scrub')} />}
          {tab === 'scrub' && <ScrubTab onSetStatus={(status) => setSets((prev) => prev?.map((s) => (s.id === set.id ? { ...s, status } : s)) ?? prev)} />}
          {tab === 'review' && <PreSalesReviewTab />}
          {tab === 'locations' && <LocationsTab />}
        </DrawingsContext.Provider>
      )}
    </div>
  );
}
