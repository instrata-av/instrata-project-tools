// Shared state for the Estimating page: the estimate, its locations/lines/labor,
// edit rights, and the computed totals (lib/estimating/calc.ts).
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  emptyEstimateData, estUpdate, loadEstimateData, syncSeedRows,
  type Estimate, type EstimateData,
} from '../../lib/estimating/data';
import { computeEstimate, DEFAULT_CALC, type CalcLocation, type EstimateRates, type EstimateResult } from '../../lib/estimating/calc';

export function useEstimateData(estimateId: string | null) {
  const [data, setData] = useState<EstimateData>(emptyEstimateData);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(estimateId);
  current.current = estimateId;

  const reload = useCallback(async () => {
    if (!estimateId) { setData(emptyEstimateData()); return; }
    setLoading(true);
    try {
      const d = await loadEstimateData(estimateId);
      if (current.current === estimateId) { setData(d); setError(null); }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [estimateId]);

  useEffect(() => { void reload(); }, [reload]);
  return { data, setData, loading, error, setError, reload };
}

export const EMPTY_RATES: EstimateRates = { labor: {}, laborAdjustmentPct: 0, calc: DEFAULT_CALC };

export function useComputed(estimate: Estimate | null, data: EstimateData): EstimateResult {
  return useMemo(() => {
    const locs: CalcLocation[] = data.locations.map((l) => ({ id: l.id, parentId: l.parentId, typicalCount: l.typicalCount, kind: l.kind, name: l.name }));
    return computeEstimate(
      locs,
      data.items.map((i) => ({
        id: i.id, locationId: i.locationId, role: i.role, laborType: i.laborType, qty: i.qty, unitCost: i.unitCost, unitPrice: i.unitPrice,
        isOfe: i.isOfe, isOptional: i.isOptional, excludeFromCalcs: i.excludeFromCalcs, included: i.included, calc: i.calc,
      })),
      data.labor.map((l) => ({ itemId: l.itemId, laborType: l.laborType, hoursPerUnit: l.hoursPerUnit })),
      estimate?.rates ?? EMPTY_RATES,
    );
  }, [estimate?.rates, data]);
}

export interface EstimateContextValue {
  projectId: string;
  estimate: Estimate;
  data: EstimateData;
  setData: React.Dispatch<React.SetStateAction<EstimateData>>;
  result: EstimateResult;
  canEdit: boolean;
  loading: boolean;
  setError: (e: string | null) => void;
  reload: () => Promise<void>;
  patchEstimate: (patch: Partial<Estimate>) => Promise<Estimate | undefined>;
  /** Re-seed location labor and Misc/S&H rows after the location tree changes. */
  resyncSeeds: (next?: EstimateData) => Promise<void>;
}

export const EstimateContext = createContext<EstimateContextValue | null>(null);

export function useEstimate(): EstimateContextValue {
  const ctx = useContext(EstimateContext);
  if (!ctx) throw new Error('useEstimate must be used inside the Estimating page');
  return ctx;
}

/** Saves header fields on the estimate. */
export async function saveEstimate(id: string, patch: Partial<Estimate>): Promise<Estimate> {
  return estUpdate<Estimate>('est_estimates', id, patch as Record<string, unknown>);
}

export async function resyncSeedsFor(estimate: Estimate, data: EstimateData): Promise<boolean> {
  if (estimate.status !== 'draft') return false;
  return syncSeedRows(estimate.id, data, (estimate.rates ?? EMPTY_RATES).calc);
}
