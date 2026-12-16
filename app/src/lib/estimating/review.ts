// Auto-review flags for an estimate (spec §9). Pure.
//   * "fix": the estimate fails auto-review until these are resolved.
//   * "approve": passes auto-review, but a manager must approve before the
//     quote goes to the client (custom products with their quote file, changed
//     calculations, Premier Protect off, changed labor rates).
// The manager queue itself comes in Phase 6; this is what feeds it.
import { isCalcModified, lineIssues, LINE_ISSUE_LABEL, type CalcDefaults, type EstimateRates, type ItemRole } from './calc.ts';

export type ReviewTab = 'equipment' | 'labor' | 'calculated' | 'project-labor' | 'warranty';
export interface ReviewFlag { level: 'fix' | 'approve'; tab: ReviewTab; label: string; detail: string; itemId?: string }

export interface ReviewItem {
  id: string; role: ItemRole; manufacturer: string; model: string; locationName: string;
  unitCost: number | null; unitPrice: number | null; pricedFrom: string | null; pricedOn: string | null;
  attachmentPath: string | null; isOfe: boolean; noLabor: boolean; included: boolean; laborType: string | null;
  calc: { costPct: number; pricePct?: number; marginPct?: number } | null; approvalStatus: string;
}

export function reviewEstimate(items: ReviewItem[], laborCount: Map<string, number>, rates: EstimateRates | null): ReviewFlag[] {
  const out: ReviewFlag[] = [];
  const calc: CalcDefaults | undefined = rates?.calc;
  const name = (i: ReviewItem) => [i.manufacturer, i.model].filter(Boolean).join(' ') || 'Unnamed line';

  for (const i of items) {
    if (i.role === 'equipment' || i.role === 'custom') {
      const issues = lineIssues({
        role: i.role, manufacturer: i.manufacturer, model: i.model, unitCost: i.unitCost, unitPrice: i.unitPrice,
        pricedFrom: i.pricedFrom, pricedOn: i.pricedOn, attachmentPath: i.attachmentPath, isOfe: i.isOfe,
        noLabor: i.noLabor, laborCount: laborCount.get(i.id) ?? 0,
      });
      const labor = issues.filter((x) => x === 'missing_labor');
      const pricing = issues.filter((x) => x !== 'missing_labor');
      if (pricing.length) out.push({ level: 'fix', tab: 'equipment', itemId: i.id, label: name(i), detail: `${i.locationName}: ${pricing.map((x) => LINE_ISSUE_LABEL[x]).join(', ')}` });
      if (labor.length) out.push({ level: 'fix', tab: 'labor', itemId: i.id, label: name(i), detail: `${i.locationName}: no labor quoted` });
      if (i.role === 'custom' && !i.isOfe && i.attachmentPath && pricing.length === 0 && i.approvalStatus !== 'approved') {
        out.push({ level: 'approve', tab: 'equipment', itemId: i.id, label: name(i), detail: `${i.locationName}: custom product priced from ${i.pricedFrom ?? 'a quote'}` });
      }
    }
    if (i.role === 'project_labor' && !(i.laborType && rates?.labor[i.laborType])) {
      if (!i.model.trim() || i.unitCost === null || i.unitPrice === null) {
        out.push({ level: 'fix', tab: 'project-labor', itemId: i.id, label: i.model || 'Project cost line', detail: 'Name, cost and price required' });
      }
    }
    if (calc && (i.role === 'calc_misc' || i.role === 'calc_sh') && isCalcModified(i.role, i.calc, calc)) {
      out.push({ level: 'approve', tab: 'calculated', itemId: i.id, label: `${i.role === 'calc_misc' ? 'Misc' : 'S&H'} changed`, detail: i.locationName });
    }
    if (i.role === 'warranty_protect' && !i.included) {
      out.push({ level: 'approve', tab: 'warranty', itemId: i.id, label: 'Premier Protect not included', detail: 'Switched off on this estimate' });
    }
  }
  for (const [type, r] of Object.entries(rates?.labor ?? {})) {
    if (r.seedCost !== undefined && (r.cost !== r.seedCost || r.price !== r.seedPrice)) {
      out.push({ level: 'approve', tab: 'labor', label: `${type} rate changed`, detail: `${r.cost}/${r.price} per hour (region rate ${r.seedCost}/${r.seedPrice})` });
    }
  }
  return out;
}
