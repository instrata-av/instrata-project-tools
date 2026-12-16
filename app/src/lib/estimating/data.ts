// Estimating — client data layer for the est_ tables
// (supabase/migrations/add_estimating.sql). Spec: Product Spec/estimating-spec.md.
//
// Everyone signed in reads; the project's pre-sales engineer(s) and admins
// write (est_can_edit, D-10). One estimate per project (D-2).
// Nothing here writes to D-Tools or Salesforce.
import { supabase, isSupabaseConfigured } from '../supabase';
import { DEFAULT_CALC, type CalcDefaults, type CalcRule, type EstimateRates, type ItemRole, type LaborRate, type LocationKind } from './calc';
import type { TravelInputs, TravelLine, TravelRates } from './travel';

// ── Records ───────────────────────────────────────────────────────────────────
export interface Address { street1: string; street2: string; city: string; state: string; zip: string; country: string }
export interface Contact { name: string; email: string | null; phone: string | null; sfContactId: string | null }
export type FieldSource = 'sf' | 'project' | 'dtools' | 'manual';
export type EstimateStatus = 'setup' | 'draft';

/** Wizard state kept on the estimate (est_estimates.setup). */
export interface EstimateSetup { step?: number; skippedLocations?: boolean }

interface Stamped { id: string; projectId: string; createdAt: string; createdBy: string | null; updatedAt: string; updatedBy: string | null }

export interface Estimate extends Stamped {
  revision: number;
  status: EstimateStatus;
  setup: EstimateSetup | null;
  clientName: string;
  projectName: string;
  estimateNumber: string;
  salespersonName: string;
  salespersonEmail: string | null;
  salespersonSfUserId: string | null;
  presalesEngineerId: string | null;
  siteAddress: Address | null;
  billingAddress: Address | null;
  businessUnit: string | null;
  branch: string | null;
  clientContact: Contact | null;
  fieldSources: Record<string, FieldSource>;
  sfOpportunityId: string | null;
  rates: EstimateRates | null;
  dtoolsProjectId: string | null;
  generatedAt: string | null;
  notes: string | null;
  /** One-way drive miles from the branch office to the site (typed, D-11). */
  branchMiles: number | null;
}

export interface EstLocation extends Stamped {
  estimateId: string;
  parentId: string | null;
  depth: number;
  name: string;
  typicalCount: number;
  kind: LocationKind;
  sortOrder: number;
  dtoolsLocationId: string | null;
  dtoolsFullName: string | null;
}

export type ApprovalStatus = 'not_required' | 'pending' | 'approved' | 'rejected';

export interface EstItem extends Stamped {
  estimateId: string;
  locationId: string;
  role: ItemRole;
  dtoolsTypeId: number | null;
  laborType: string | null;
  catalogProductId: string | null;
  manufacturer: string;
  model: string;
  partNumber: string | null;
  description: string;
  qty: number;
  unitCost: number | null;
  unitPrice: number | null;
  pricedFrom: string | null;
  pricedOn: string | null;
  isOfe: boolean;
  isOptional: boolean;
  excludeFromCalcs: boolean;
  nonBillable: boolean;
  noLabor: boolean;
  calc: CalcRule | null;
  included: boolean;
  attachmentPath: string | null;
  attachmentName: string | null;
  approvalStatus: ApprovalStatus;
  approvedBy: string | null;
  approvedAt: string | null;
  approvalNote: string | null;
  notes: string | null;
  sortOrder: number;
  dtoolsSiItemId: string | null;
  /** Travel block that generated this line (role 'travel'). */
  travelRef: string | null;
}

export interface EstItemLabor extends Stamped {
  itemId: string;
  laborType: string;
  hoursPerUnit: number;
  summary: string;
  sortOrder: number;
}

/** GSA rates a travel block used. */
export interface GsaInfo { zip: string; fiscalYear: number; city: string | null; county: string | null; state: string | null; standardRate: boolean; lodging: Record<string, number>; mie: number; fetchedAt: string }

export interface EstTravel extends Stamped {
  estimateId: string;
  label: string;
  inputs: TravelInputs;
  gsa: GsaInfo | null;
  sortOrder: number;
}

export interface EstimateData { locations: EstLocation[]; items: EstItem[]; labor: EstItemLabor[]; travel: EstTravel[] }
export const emptyEstimateData = (): EstimateData => ({ locations: [], items: [], labor: [], travel: [] });

export interface Region { key: string; label: string; ptBusinessUnit: string | null; laborAdjustmentPct: number; sortOrder: number }

// ── snake ↔ camel ─────────────────────────────────────────────────────────────
type Row = Record<string, unknown>;
const toCamelKey = (k: string) => k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const toSnakeKey = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const NUMERIC = new Set(['qty', 'unitCost', 'unitPrice', 'hoursPerUnit', 'typicalCount', 'depth', 'sortOrder', 'revision', 'laborAdjustmentPct', 'dtoolsTypeId', 'branchMiles']);
function camel<T>(row: Row): T {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    const ck = toCamelKey(k);
    out[ck] = NUMERIC.has(ck) && v !== null ? Number(v) : v;
  }
  return out as T;
}
function snake(patch: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (['id', 'projectId', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy', 'depth'].includes(k)) continue; // server-owned
    out[toSnakeKey(k)] = v;
  }
  return out;
}

export type EstTable = 'est_estimates' | 'est_locations' | 'est_items' | 'est_item_labor' | 'est_travel';

function fail(what: string, error: { message: string; code?: string }): never {
  if (error.code === '23505') throw new Error(`${what}: that already exists.`);
  if (error.code === '42501') throw new Error(`${what}: only the project's pre-sales engineer or an admin can edit this estimate.`);
  if (error.code === '23503') throw new Error(`${what}: it's still in use (move or delete its lines first).`);
  throw new Error(`${what}: ${error.message}`);
}

export async function estInsert<T>(table: EstTable, rows: Row | Row[]): Promise<T[]> {
  const list = (Array.isArray(rows) ? rows : [rows]).map(snake);
  if (list.length === 0) return [];
  // Rows in one batch can carry different fields; without defaultToNull:false
  // PostgREST would send null (not the column default) for the gaps.
  const { data, error } = await supabase.from(table).insert(list, { defaultToNull: false }).select('*');
  if (error) fail('Save failed', error);
  return (data ?? []).map((r) => camel<T>(r as Row));
}

export async function estUpdate<T>(table: EstTable, id: string, patch: Row): Promise<T> {
  const { data, error } = await supabase.from(table).update(snake(patch)).eq('id', id).select('*').single();
  if (error) fail('Save failed', error);
  return camel<T>(data as Row);
}

export async function estDelete(table: EstTable, ids: string | string[]): Promise<void> {
  const list = Array.isArray(ids) ? ids : [ids];
  if (list.length === 0) return;
  const { error } = await supabase.from(table).delete().in('id', list);
  if (error) fail('Delete failed', error);
}

// ── Estimate ──────────────────────────────────────────────────────────────────
export async function fetchEstimate(projectId: string): Promise<Estimate | null> {
  if (!isSupabaseConfigured()) return null;
  const { data, error } = await supabase.from('est_estimates').select('*').eq('project_id', projectId).maybeSingle();
  if (error) throw new Error(`Failed to load the estimate: ${error.message}`);
  return data ? camel<Estimate>(data as Row) : null;
}

/** Start a new estimate in the wizard (status 'setup'), with the prefilled header. */
export async function createEstimate(projectId: string, header: Partial<Estimate>): Promise<Estimate> {
  const { data, error } = await supabase.from('est_estimates')
    .insert({ ...snake(header as Row), project_id: projectId, status: 'setup' }).select('*').single();
  if (error) fail('Could not start the estimate', error);
  return camel<Estimate>(data as Row);
}

export async function loadEstimateData(estimateId: string): Promise<EstimateData> {
  const [locs, items] = await Promise.all([
    supabase.from('est_locations').select('*').eq('estimate_id', estimateId).order('sort_order').order('created_at'),
    supabase.from('est_items').select('*').eq('estimate_id', estimateId).order('sort_order').order('created_at'),
  ]);
  if (locs.error) throw new Error(`Locations: ${locs.error.message}`);
  if (items.error) throw new Error(`Lines: ${items.error.message}`);
  const itemRows = (items.data ?? []).map((r) => camel<EstItem>(r as Row));
  const labor: EstItemLabor[] = [];
  const ids = itemRows.map((i) => i.id);
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await supabase.from('est_item_labor').select('*').in('item_id', ids.slice(i, i + 150)).order('sort_order');
    if (error) throw new Error(`Labor: ${error.message}`);
    labor.push(...(data ?? []).map((r) => camel<EstItemLabor>(r as Row)));
  }
  // est_travel arrives with add_estimating_travel.sql; until then there is no travel.
  const trav = await supabase.from('est_travel').select('*').eq('estimate_id', estimateId).order('sort_order').order('created_at');
  if (trav.error && trav.error.code !== '42P01' && trav.error.code !== 'PGRST205') throw new Error(`Travel: ${trav.error.message}`);
  const travel = (trav.data ?? []).map((r) => camel<EstTravel>(r as Row));
  return { locations: (locs.data ?? []).map((r) => camel<EstLocation>(r as Row)), items: itemRows, labor, travel };
}

export async function canEditEstimate(projectId: string): Promise<boolean> {
  if (!isSupabaseConfigured()) return true;
  const { data, error } = await supabase.rpc('est_can_edit', { _project_id: projectId });
  if (error) { console.warn('[estimating] est_can_edit:', error.message); return false; }
  return data === true;
}

// ── Regions, rates, calc defaults ─────────────────────────────────────────────
export async function fetchRegions(): Promise<Region[]> {
  if (!isSupabaseConfigured()) return [];
  const { data, error } = await supabase.from('est_regions').select('*').eq('active', true).order('sort_order');
  if (error) throw new Error(`Failed to load regions: ${error.message}`);
  return (data ?? []).map((r) => camel<Region>(r as Row));
}

/** The app's projects.business_unit ('Instrata SE') → region key ('Southeast'). */
export const regionFromBusinessUnit = (bu: string | null | undefined, regions: Region[]): string | null => {
  if (!bu) return null;
  const t = bu.trim().toLowerCase();
  return regions.find((r) => r.key.toLowerCase() === t || r.label.toLowerCase() === t || (r.ptBusinessUnit ?? '').toLowerCase() === t)?.key ?? null;
};

async function fetchCalcDefaults(): Promise<CalcDefaults> {
  const { data, error } = await supabase.from('review_config').select('key, value').like('key', 'est\\_%');
  if (error) throw new Error(`Failed to load estimating settings: ${error.message}`);
  const v = new Map((data ?? []).map((r) => [r.key as string, Number(r.value)]));
  const n = (k: string, d: number) => (Number.isFinite(v.get(k)) ? (v.get(k) as number) : d);
  return {
    defaultMarginPct: n('est_default_margin_pct', DEFAULT_CALC.defaultMarginPct),
    misc: { costPct: n('est_misc_cost_pct', DEFAULT_CALC.misc.costPct), marginPct: n('est_misc_margin_pct', DEFAULT_CALC.misc.marginPct!) },
    sh: { costPct: n('est_sh_cost_pct', DEFAULT_CALC.sh.costPct), pricePct: n('est_sh_price_pct', DEFAULT_CALC.sh.pricePct!) },
    protect: { costPct: n('est_protect_cost_pct', DEFAULT_CALC.protect.costPct), pricePct: n('est_protect_price_pct', DEFAULT_CALC.protect.pricePct!) },
    travelMarginPct: n('est_travel_margin_pct', DEFAULT_CALC.travelMarginPct),
  };
}

/** The region's labor rates and the calc defaults, as an estimate keeps them (seed values kept for D-9). */
export async function seedRates(region: string): Promise<EstimateRates> {
  const [rates, regions, calc] = await Promise.all([
    supabase.from('est_labor_rates').select('labor_type, unit_cost, unit_price').eq('region', region).eq('active', true).order('sort_order'),
    fetchRegions(),
    fetchCalcDefaults(),
  ]);
  if (rates.error) throw new Error(`Failed to load labor rates: ${rates.error.message}`);
  const labor: Record<string, LaborRate> = {};
  for (const r of rates.data ?? []) {
    const cost = Number(r.unit_cost), price = Number(r.unit_price);
    labor[r.labor_type as string] = { cost, price, seedCost: cost, seedPrice: price };
  }
  return { labor, laborAdjustmentPct: regions.find((x) => x.key === region)?.laborAdjustmentPct ?? 0, calc };
}

// ── Salesforce lookup (read-only edge function) ───────────────────────────────
export interface SfPerson { name: string; email: string | null; phone?: string | null; sfId: string | null }
export interface SfOpportunityInfo {
  id: string; name: string; stage: string | null; estimateNumber: string | null; businessUnit: string | null; branch: string | null;
  endUser: string | null; accountName: string | null; billingAddress: Address | null; shippingAddress: Address | null;
  salesRep: SfPerson | null; contact: SfPerson | null; contactSource: 'account_contact' | 'contract_contact' | null; estimator: SfPerson | null;
}
export type SfLookup =
  | { found: true; matchedBy: 'link' | 'picked' | 'estimate_number'; opportunity: SfOpportunityInfo }
  | { found: false; candidates: { id: string; name: string; stage: string | null; account: string | null }[] };

export async function lookupSalesforce(projectId: string, opts: { estimateNumber?: string; opportunityId?: string } = {}): Promise<SfLookup> {
  const { data, error } = await supabase.functions.invoke('sf-opportunity', { body: { projectId, ...opts } });
  if (error) {
    let msg = error.message;
    try { const ctx = (error as { context?: Response }).context; if (ctx) msg = (await ctx.json()).error ?? msg; } catch { /* keep */ }
    throw new Error(`Salesforce lookup failed: ${msg}`);
  }
  return data as SfLookup;
}

// ── Catalog search with pricing (search_catalog RPC) ──────────────────────────
export interface PricedCatalogHit {
  id: string; manufacturer: string; modelNumber: string; partNumber: string | null; description: string;
  cost: number | null; unitPrice: number | null; pricedFrom: string | null; priceDate: string | null; discontinued: boolean;
}

export async function searchCatalogPriced(term: string, limit = 20): Promise<PricedCatalogHit[]> {
  const t = term.trim();
  if (!t || !isSupabaseConfigured()) return [];
  const { data, error } = await supabase.rpc('search_catalog', { search_term: t, page_from: 0, page_to: limit - 1 });
  if (error) throw new Error(`Catalog search failed: ${error.message}`);
  type R = { id: string; manufacturer: string; model_number: string; part_number: string | null; description: string | null; cost: number | null; unit_price: number | null; priced_from: string | null; preferred_vendor: string | null; price_date: string | null };
  const rows = (data ?? []) as R[];
  const disc = new Set<string>();
  if (rows.length) {
    const { data: d } = await supabase.from('product_catalog').select('id').in('id', rows.map((r) => r.id)).eq('discontinued', true);
    for (const r of d ?? []) disc.add((r as { id: string }).id);
  }
  return rows.map((r) => ({
    id: r.id, manufacturer: r.manufacturer, modelNumber: r.model_number, partNumber: r.part_number, description: r.description ?? '',
    cost: r.cost === null ? null : Number(r.cost), unitPrice: r.unit_price === null ? null : Number(r.unit_price),
    pricedFrom: vendorOnly(r.priced_from) ?? vendorOnly(r.preferred_vendor), priceDate: r.price_date, discontinued: disc.has(r.id),
  }));
}

/** D-Tools "Priced From" often carries a date ("Almo 2-12-26", "Synnex 11/30/2026"); keep the vendor. */
export function vendorOnly(s: string | null | undefined): string | null {
  const v = (s ?? '').replace(/\s+\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\s*$/, '').replace(/\s+\d{1,2}[/-]\d{4}\s*$/, '').trim();
  return v || null;
}

/** The catalog's D-Tools default labor for a product ("Install" × hours), if any. */
export async function catalogDefaultLabor(productId: string): Promise<{ laborType: string; hours: number }[]> {
  const { data, error } = await supabase.from('product_catalog').select('labor_types, unit_labor_hours').eq('id', productId).maybeSingle();
  if (error || !data) return [];
  const hours = Number(data.unit_labor_hours);
  const types = String(data.labor_types ?? '').split(/[;,]/).map((s) => s.trim()).filter(Boolean);
  if (!types.length || !Number.isFinite(hours) || hours <= 0) return [];
  // D-Tools exports one hours figure for the item; it goes on the first labor type.
  return [{ laborType: types[0], hours }];
}

// ── Travel (Phase 3) ──────────────────────────────────────────────────────────
/** Travel settings (review_config) plus the estimate's Travel Hours rate and travel margin. */
export async function fetchTravelRates(est: Estimate): Promise<TravelRates> {
  const { data, error } = await supabase.from('review_config').select('key, value')
    .in('key', ['est_mileage_rate', 'est_airfare_east', 'est_airfare_west', 'est_rental_car_day']);
  if (error) throw new Error(`Failed to load travel settings: ${error.message}`);
  const v = new Map((data ?? []).map((r) => [r.key as string, Number(r.value)]));
  const num = (k: string, d: number) => (Number.isFinite(v.get(k)) ? (v.get(k) as number) : d);
  const th = est.rates?.labor['Travel Hours'] ?? { cost: 50.05, price: 95 };
  return {
    marginPct: est.rates?.calc.travelMarginPct ?? 20,
    mileageRate: num('est_mileage_rate', 0.76),
    airfareEast: num('est_airfare_east', 300),
    airfareWest: num('est_airfare_west', 600),
    rentalCarDay: num('est_rental_car_day', 55),
    travelHours: { cost: th.cost, price: th.price },
  };
}

export async function lookupGsaPerDiem(zip: string, fiscalYear: number): Promise<GsaInfo> {
  const { data, error } = await supabase.functions.invoke('gsa-perdiem', { body: { zip, fiscalYear } });
  if (error) {
    let msg = error.message;
    try { const ctx = (error as { context?: Response }).context; if (ctx) msg = (await ctx.json()).error ?? msg; } catch { /* keep */ }
    throw new Error(`GSA lookup failed: ${msg}`);
  }
  return data as GsaInfo;
}

/** Replace a travel block's lines in Technical Services with freshly calculated ones. */
export async function saveTravelLines(estimateId: string, locationId: string, travelId: string, lines: TravelLine[], sortBase: number): Promise<EstItem[]> {
  const { error } = await supabase.from('est_items').delete().eq('travel_ref', travelId);
  if (error) fail('Save failed', error);
  return estInsert<EstItem>('est_items', lines.map((l, k) => ({
    estimateId, locationId, role: 'travel', dtoolsTypeId: 2, manufacturer: COMPANY, model: l.model, description: l.description,
    qty: l.qty, unitCost: l.unitCost, unitPrice: l.unitPrice, travelRef: travelId, sortOrder: sortBase + k,
  })));
}

// ── Addresses ─────────────────────────────────────────────────────────────────
export const emptyAddress = (): Address => ({ street1: '', street2: '', city: '', state: '', zip: '', country: '' });
export const addressComplete = (a: Address | null | undefined) => !!a && !!a.street1.trim() && !!a.city.trim() && !!a.state.trim() && !!a.zip.trim();
export const formatAddress = (a: Address | null | undefined) =>
  a ? [a.street1, a.street2, [a.city, [a.state, a.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter((s) => s && s.trim()).join(', ') : '';

/** Best-effort parse of a one-line address ("104 Dartmouth Rd, Suite 200, Raleigh, NC 27609"). */
export function parseAddress(text: string | null | undefined): Address | null {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  const parts = t.split(',').map((s) => s.trim()).filter(Boolean);
  const a = emptyAddress();
  const last = parts[parts.length - 1] ?? '';
  const m = last.match(/^([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)$/);
  if (m && parts.length >= 3) {
    a.state = m[1].toUpperCase(); a.zip = m[2]; a.city = parts[parts.length - 2];
    a.street1 = parts[0]; a.street2 = parts.slice(1, -2).join(', ');
  } else {
    a.street1 = t;
  }
  return a;
}

// ── Custom-product quote files (private bucket, D-12) ─────────────────────────
export const QUOTE_BUCKET = 'estimate-quotes';
export const QUOTE_ACCEPT = 'application/pdf,image/png,image/jpeg,image/webp';

export async function uploadQuoteFile(projectId: string, itemId: string, file: File): Promise<{ path: string; name: string }> {
  if (!/^(application\/pdf|image\/(png|jpeg|webp))$/.test(file.type)) throw new Error('Upload a PDF quote or a PNG/JPEG/WebP screenshot.');
  if (file.size > 20 * 1024 * 1024) throw new Error('That file is over 20 MB.');
  const ext = (file.name.split('.').pop() || (file.type === 'application/pdf' ? 'pdf' : 'png')).toLowerCase().replace(/[^a-z0-9]/g, '');
  const path = `${projectId}/${itemId}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from(QUOTE_BUCKET).upload(path, file, { contentType: file.type, upsert: false });
  if (error) throw new Error(`Upload failed: ${error.message}`);
  return { path, name: file.name };
}

export async function quoteFileUrl(path: string): Promise<string> {
  const { data, error } = await supabase.storage.from(QUOTE_BUCKET).createSignedUrl(path, 3600);
  if (error || !data) throw new Error(`Could not open the file: ${error?.message ?? 'no URL'}`);
  return data.signedUrl;
}

export async function removeQuoteFile(path: string): Promise<void> {
  const { error } = await supabase.storage.from(QUOTE_BUCKET).remove([path]);
  if (error) console.warn('[estimating] could not remove quote file:', error.message);
}

// ── Seeded lines (Generate, and each new room location afterwards) ────────────
export const COMPANY = 'Instrata'; // the only manufacturer name system lines use (D-13)
export const LOCATION_LABOR_TYPES = ['Bench', 'Cabling', 'Commissioning', 'Programming'] as const;
export const PROJECT_LABOR_TYPES = ['Engineering', 'Mobilization', 'Training'] as const;
export const MISC_MODEL = 'Miscellaneous hardware. cables, connectors';
export const MISC_PART = 'MHCC/SIF';
export const SH_MODEL = 'S&H';
export const PROTECT_MODEL = 'Premier Protect';
export const WORKMANSHIP_MODEL = 'Workmanship Warranty';

/** The four location labor rows (at 0) plus Misc and S&H for a room location. */
export function roomSeedRows(estimateId: string, locationId: string, calc: CalcDefaults): Row[] {
  const rows: Row[] = LOCATION_LABOR_TYPES.map((t, i) => ({
    estimateId, locationId, role: 'location_labor', dtoolsTypeId: 2, laborType: t,
    manufacturer: COMPANY, model: t, qty: 0, unitCost: null, unitPrice: null, sortOrder: 1000 + i,
  }));
  rows.push(
    { estimateId, locationId, role: 'calc_misc', dtoolsTypeId: 1, manufacturer: COMPANY, model: MISC_MODEL, partNumber: MISC_PART, qty: 1, calc: calc.misc, sortOrder: 2000 },
    { estimateId, locationId, role: 'calc_sh', dtoolsTypeId: 1, manufacturer: COMPANY, model: SH_MODEL, qty: 1, calc: calc.sh, sortOrder: 2001 },
  );
  return rows;
}

/** Project labor placeholders and the two warranty lines, in Labor and Services. */
export function laborServicesSeedRows(estimateId: string, locationId: string, calc: CalcDefaults): Row[] {
  return [
    ...PROJECT_LABOR_TYPES.map((t, i) => ({
      estimateId, locationId, role: 'project_labor', dtoolsTypeId: 2, laborType: t,
      manufacturer: COMPANY, model: t, qty: 0, unitCost: null, unitPrice: null, sortOrder: i,
    })),
    { estimateId, locationId, role: 'warranty_workmanship', dtoolsTypeId: 2, manufacturer: COMPANY, model: WORKMANSHIP_MODEL,
      description: 'Included workmanship warranty (built into the final price)', qty: 1, unitCost: 0, unitPrice: 0, sortOrder: 100 },
    { estimateId, locationId, role: 'warranty_protect', dtoolsTypeId: 2, manufacturer: COMPANY, model: PROTECT_MODEL,
      qty: 1, calc: calc.protect, included: true, sortOrder: 101 },
  ];
}

/**
 * Generate: make sure the system locations exist (and a default "Room" when
 * locations were skipped), seed every room's labor/calc rows and the project
 * lines, copy the region's rates onto the estimate, and leave the wizard.
 * Safe to run again (it re-reads the estimate and only adds what's missing).
 */
export async function generateEstimate(est: Estimate): Promise<Estimate> {
  const region = est.businessUnit;
  if (!region) throw new Error('Pick the business unit before generating.');
  const rates = est.rates ?? await seedRates(region);
  // Read what's saved now (a retry after a failure must see what it created).
  const data = await loadEstimateData(est.id);
  let locations = data.locations;

  const ensure = async (kind: LocationKind, name: string, sortOrder: number) => {
    const found = locations.find((l) => l.kind === kind && (kind !== 'room' || l.parentId === null));
    if (found) return found;
    const [loc] = await estInsert<EstLocation>('est_locations', { estimateId: est.id, name, kind, sortOrder });
    locations = [...locations, loc];
    return loc;
  };
  if (!locations.some((l) => l.kind === 'room')) await ensure('room', 'Room', 0);
  const ls = await ensure('labor_services', 'Labor and Services', 9000);
  await ensure('technical_services', 'Technical Services', 9001);

  if (!data.items.some((i) => i.locationId === ls.id)) {
    await estInsert('est_items', laborServicesSeedRows(est.id, ls.id, rates.calc));
  }
  await syncSeedRows(est.id, { ...data, locations }, rates.calc);

  return estUpdate<Estimate>('est_estimates', est.id, {
    status: 'draft', rates, generatedAt: new Date().toISOString(), setup: { ...(est.setup ?? {}), step: 2 },
  });
}

const SEED_ROLES = new Set<ItemRole>(['location_labor', 'calc_misc', 'calc_sh']);
const isUntouchedSeed = (i: EstItem) =>
  (i.role === 'location_labor' && i.qty === 0 && i.unitCost === null && i.unitPrice === null) ||
  ((i.role === 'calc_misc' || i.role === 'calc_sh') && !i.notes);

/**
 * Location labor and Misc/S&H rows live on leaf room locations (rooms with no
 * sublocations) and on any location holding equipment, so a building or floor
 * parent doesn't carry empty rows into D-Tools. Adds them where missing;
 * removes untouched ones from a location that no longer needs them.
 */
export async function syncSeedRows(estimateId: string, data: EstimateData, calc: CalcDefaults): Promise<boolean> {
  const rooms = data.locations.filter((l) => l.kind === 'room');
  const hasChildren = new Set(rooms.map((l) => l.parentId).filter(Boolean) as string[]);
  const add: Row[] = [];
  const remove: string[] = [];
  for (const loc of rooms) {
    const lines = data.items.filter((i) => i.locationId === loc.id);
    const seeds = lines.filter((i) => SEED_ROLES.has(i.role));
    // A leaf, or any location that holds equipment, carries the rows.
    const needs = !hasChildren.has(loc.id) || lines.some((i) => !SEED_ROLES.has(i.role));
    if (needs && seeds.length === 0) add.push(...roomSeedRows(estimateId, loc.id, calc));
    if (!needs && seeds.length > 0 && seeds.every(isUntouchedSeed)) remove.push(...seeds.map((s) => s.id));
  }
  for (let i = 0; i < add.length; i += 200) await estInsert('est_items', add.slice(i, i + 200));
  if (remove.length) await estDelete('est_items', remove);
  return add.length > 0 || remove.length > 0;
}
