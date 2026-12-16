// Estimating (pre-sales). Spec: Product Spec/estimating-spec.md.
// Start a new estimate opens the wizard (project information → locations →
// Generate); after that the tabs open the estimate's sections. Phase 1:
// Equipment and Locations; the other tabs arrive in later phases. Nothing
// here writes to D-Tools or Salesforce yet.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { AlertTriangle, Calculator, CloudDownload, Loader2, Plus, UserCheck, X } from 'lucide-react';
import { useStore } from '../store';
import { useAuth } from '../contexts/AuthContext';
import { ProjectHeader } from '../components/ProjectHeader';
import { PhaseRibbon } from '../components/PhaseRibbon';
import {
  canEditEstimate, createEstimate, fetchEstimate, fetchRegions, lookupSalesforce, type Estimate, type EstimateData, type Region,
} from '../lib/estimating/data';
import { buildPrefill } from '../lib/estimating/prefill';
import { assignToProject, fetchRoleHolders, PRE_SALES_ENGINEER } from '../lib/projectRoles';
import { EstimateContext, resyncSeedsFor, saveEstimate, useComputed, useEstimateData } from '../components/estimating/useEstimate';
import { EstimateWizard } from '../components/estimating/EstimateWizard';
import { EquipmentTab } from '../components/estimating/EquipmentTab';
import { LocationTree } from '../components/estimating/LocationTree';
import { TotalsStrip } from '../components/estimating/TotalsStrip';
import { LaborTab } from '../components/estimating/LaborTab';
import { CalculatedTab } from '../components/estimating/CalculatedTab';
import { ProjectLaborTab } from '../components/estimating/ProjectLaborTab';
import { WarrantyTab } from '../components/estimating/WarrantyTab';
import { ReviewSummary } from '../components/estimating/ReviewSummary';
import { ExportCsvButton } from '../components/estimating/ExportCsv';
import { reviewEstimate } from '../lib/estimating/review';
import { locationPath } from '../lib/estimating/tree';
import { loadEstimateData } from '../lib/estimating/data';

const TABS = [
  { key: 'equipment', label: 'Equipment', phase: 1 },
  { key: 'labor', label: 'Labor', phase: 1 },
  { key: 'locations', label: 'Locations', phase: 1 },
  { key: 'calculated', label: 'Calculated Items', phase: 1 },
  { key: 'travel', label: 'Travel', phase: 3 },
  { key: 'project-labor', label: 'Project Labor', phase: 1 },
  { key: 'warranty', label: 'Warranty', phase: 1 },
] as const;
type TabKey = typeof TABS[number]['key'];

const COMING: Record<string, string> = {
  travel: 'The GSA-based travel calculator (hotel and per diem by site ZIP, mileage, airfare, rental car, travel hours) arrives in Phase 3.',
};

export function EstimatingPage() {
  const { projectId = '' } = useParams();
  const { user, isAdmin } = useAuth();
  const project = useStore((s) => s.projects.find((p) => p.id === projectId));
  const [params, setParams] = useSearchParams();
  const tab = (TABS.some((t) => t.key === params.get('tab')) ? params.get('tab') : 'equipment') as TabKey;
  const setTab = (t: TabKey) => setParams((p) => { p.set('tab', t); return p; }, { replace: true });

  const [estimate, setEstimate] = useState<Estimate | null | undefined>(undefined);
  const [canEdit, setCanEdit] = useState(false);
  const [regions, setRegions] = useState<Region[]>([]);
  const [pageError, setPageError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const state = useEstimateData(estimate?.id ?? null);
  const result = useComputed(estimate ?? null, state.data);

  const refreshAccess = useCallback(() => canEditEstimate(projectId).then(setCanEdit), [projectId]);
  useEffect(() => {
    let live = true;
    Promise.all([fetchEstimate(projectId), canEditEstimate(projectId), fetchRegions()])
      .then(([e, c, r]) => { if (live) { setEstimate(e); setCanEdit(c); setRegions(r); } })
      .catch((e) => { if (live) { setEstimate(null); setPageError(e instanceof Error ? e.message : String(e)); } });
    return () => { live = false; };
  }, [projectId]);

  const patchEstimate = async (patch: Partial<Estimate>) => {
    if (!estimate) return undefined;
    try {
      const saved = await saveEstimate(estimate.id, patch);
      setEstimate(saved);
      return saved;
    } catch (e) {
      setPageError(e instanceof Error ? e.message : String(e));
      return undefined;
    }
  };

  const resyncSeeds = async (next?: EstimateData) => {
    if (!estimate) return;
    try {
      if (await resyncSeedsFor(estimate, next ?? state.data)) state.setData(await loadEstimateData(estimate.id));
    } catch (e) {
      setPageError(e instanceof Error ? e.message : String(e));
    }
  };

  const start = async () => {
    setStarting(true);
    try {
      const holders = await fetchRoleHolders(projectId).catch(() => []);
      const pse = holders.filter((h) => h.roleKey === PRE_SALES_ENGINEER).map((h) => h.userId);
      // Salesforce is a best effort here; the wizard has a Refresh button.
      const sf = await lookupSalesforce(projectId).catch(() => null);
      const { patch, sources } = buildPrefill({ project, regions, presalesEngineerIds: pse, sf: sf && sf.found ? sf.opportunity : null });
      const e = await createEstimate(projectId, { ...patch, fieldSources: sources, setup: { step: 1 } });
      setEstimate(e);
    } catch (e) {
      setPageError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  };

  const makeMePreSales = async () => {
    if (!user) return;
    try {
      await assignToProject(projectId, user.id, PRE_SALES_ENGINEER);
      await refreshAccess();
    } catch (e) {
      setPageError(e instanceof Error ? e.message : String(e));
    }
  };

  const error = pageError ?? state.error;
  const blockers = useMemo(() => {
    if (!estimate) return 0;
    const byId = new Map(state.data.locations.map((l) => [l.id, l]));
    const labor = new Map<string, number>();
    for (const l of state.data.labor) labor.set(l.itemId, (labor.get(l.itemId) ?? 0) + 1);
    return reviewEstimate(
      state.data.items.map((i) => { const loc = byId.get(i.locationId); return { ...i, locationName: loc ? locationPath(loc, byId) : '' }; }),
      labor, estimate.rates,
    ).filter((f) => f.level === 'fix').length;
  }, [estimate, state.data]);
  const inSetup = estimate?.status === 'setup';

  return (
    <div className="px-8 pt-7 pb-10 max-w-[1700px]">
      {project && <ProjectHeader project={project} />}
      <div className="mt-5">
        <PhaseRibbon phase="Pre-Sales" toolLabel="Estimating" toolIcon={Calculator} />
      </div>

      {error && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-status-danger-fg/30 bg-status-danger-bg px-4 py-2.5 text-sm text-status-danger-fg">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <div className="flex-1">{error}</div>
          <button onClick={() => { setPageError(null); state.setError(null); }} className="opacity-70 hover:opacity-100" aria-label="Dismiss"><X size={16} /></button>
        </div>
      )}

      {!canEdit && estimate !== undefined && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface-2 px-4 py-2.5 text-sm text-fg-2">
          <span className="flex-1">Read only. The project's pre-sales engineer and admins edit estimates.</span>
          {user && !isAdmin && (
            <button className="btn-secondary text-xs py-1.5 px-3" onClick={() => void makeMePreSales()}>
              <UserCheck size={12} /> Make me this project's pre-sales engineer
            </button>
          )}
        </div>
      )}

      {estimate === undefined ? (
        <div className="flex items-center gap-2 text-sm text-fg-2 py-10"><Loader2 size={16} className="animate-spin" /> Loading the estimate…</div>
      ) : estimate === null ? (
        <div className="bg-surface-2 border border-border rounded-xl p-8 text-center">
          <Calculator size={28} className="mx-auto text-fg-3 mb-3" />
          <h2 className="text-base font-semibold text-accent m-0">No estimate yet</h2>
          <p className="text-sm text-fg-2 mt-1 mb-5 max-w-xl mx-auto">
            Start a new estimate to quote this project here: confirm the project information (pulled from Salesforce and the project),
            lay out the locations, then build the equipment list from the catalog.
          </p>
          <div className="flex items-center justify-center gap-3">
            <button className="btn-primary text-sm" onClick={() => void start()} disabled={!canEdit || starting}>
              {starting ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Start a new estimate
            </button>
            <button className="btn-secondary text-sm" disabled title="Arrives with the D-Tools sync (Phase 4)">
              <CloudDownload size={14} /> Sync from D-Tools estimate
            </button>
          </div>
          <p className="text-[11px] text-fg-3 mt-3 mb-0">Sync from D-Tools arrives with the D-Tools sync phase.</p>
        </div>
      ) : (
        <EstimateContext.Provider value={{
          projectId, estimate, data: state.data, setData: state.setData, result, canEdit, loading: state.loading,
          setError: setPageError, reload: state.reload, patchEstimate, resyncSeeds,
        }}>
          {inSetup ? (
            <EstimateWizard regions={regions} onGenerated={(e) => { setEstimate(e); state.reload(); setTab('equipment'); }} />
          ) : (
            <>
              <div className="flex items-end justify-between gap-4 border-b border-border mb-4">
                <div className="flex gap-1 flex-wrap">
                  {TABS.map((t) => (
                    <button key={t.key} onClick={() => setTab(t.key)}
                      className={`px-3.5 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
                        tab === t.key ? 'border-orange text-accent' : 'border-transparent text-fg-2 hover:text-accent'}`}>
                      {t.label}{t.phase > 1 && <span className="ml-1 text-[9px] align-top text-fg-3">soon</span>}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2 pb-1.5 text-xs text-fg-3">
                  {state.loading && <Loader2 size={14} className="animate-spin" />}
                  <span>{estimate.estimateNumber} · {estimate.businessUnit ?? '—'}</span>
                  <ReviewSummary onOpenTab={(t) => setTab(t)} />
                  <ExportCsvButton blockers={blockers} />
                </div>
              </div>
              <TotalsStrip result={result} />
              {tab === 'equipment' && <EquipmentTab onOpenLabor={() => setTab('labor')} />}
              {tab === 'labor' && <LaborTab />}
              {tab === 'calculated' && <CalculatedTab />}
              {tab === 'project-labor' && <ProjectLaborTab />}
              {tab === 'warranty' && <WarrantyTab />}
              {tab === 'locations' && (
                <div className="bg-surface-2 border border-border rounded-xl p-5 space-y-3">
                  <p className="text-xs text-fg-2 m-0">
                    Edit the estimate's locations: up to five sublocation levels, and <b>Typical of</b> for identical rooms (quantities are per room).
                    New rooms get their Bench, Cabling, Commissioning and Programming rows and their Misc and S&amp;H lines automatically.
                  </p>
                  <LocationTree estimateId={estimate.id} locations={state.data.locations} items={state.data.items} canEdit={canEdit}
                    onChange={async (next) => { const d = { ...state.data, locations: next }; state.setData(d); await resyncSeeds(d); }}
                    onError={setPageError} />
                </div>
              )}
              {COMING[tab] && (
                <div className="bg-surface-2 border border-border rounded-xl p-6 text-sm text-fg-2">{COMING[tab]}</div>
              )}
            </>
          )}
        </EstimateContext.Provider>
      )}
    </div>
  );
}
