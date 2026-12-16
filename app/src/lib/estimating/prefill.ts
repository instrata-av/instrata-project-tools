// Wizard step 1 prefill (spec §2.2, Salesforce field map §8.1). Pure: takes
// what the page already has (project record, its D-Tools header, role holders,
// the Salesforce lookup) and returns header values with their source.
// Order per field follows the spec; a field the user typed (source 'manual')
// is never overwritten.
import type { Project } from '../../types';
import { parseAddress, regionFromBusinessUnit, type Address, type Contact, type Estimate, type FieldSource, type Region, type SfOpportunityInfo } from './data';

export type HeaderField =
  | 'clientName' | 'projectName' | 'estimateNumber' | 'salesperson' | 'presalesEngineerId'
  | 'siteAddress' | 'billingAddress' | 'businessUnit' | 'branch' | 'clientContact';

export const REQUIRED_FIELDS: HeaderField[] = [
  'clientName', 'projectName', 'estimateNumber', 'salesperson', 'presalesEngineerId', 'siteAddress', 'billingAddress', 'businessUnit',
];

export interface PrefillInput {
  project: Project | undefined;
  regions: Region[];
  presalesEngineerIds: string[];
  sf: SfOpportunityInfo | null;
}

type HeaderPatch = Partial<Pick<Estimate,
  'clientName' | 'projectName' | 'estimateNumber' | 'salespersonName' | 'salespersonEmail' | 'salespersonSfUserId' |
  'presalesEngineerId' | 'siteAddress' | 'billingAddress' | 'businessUnit' | 'branch' | 'clientContact' | 'sfOpportunityId'>>;

const has = (s: string | null | undefined) => !!s && !!s.trim();
const hasAddr = (a: Address | null | undefined) => !!a && (has(a.street1) || has(a.city) || has(a.zip));

/** Salesforce region names map straight onto est_regions keys. */
const sfRegion = (bu: string | null | undefined, regions: Region[]) => regionFromBusinessUnit(bu, regions);

export function buildPrefill(input: PrefillInput, current: Partial<Estimate> = {}): { patch: HeaderPatch; sources: Record<string, FieldSource> } {
  const { project, regions, presalesEngineerIds, sf } = input;
  const dt = project?.dtoolsGmMeta?.header;
  const sources: Record<string, FieldSource> = { ...(current.fieldSources ?? {}) };
  const patch: HeaderPatch = {};
  const manual = (f: HeaderField) => sources[f] === 'manual';

  const pick = <K extends keyof HeaderPatch>(f: HeaderField, key: K, options: [FieldSource, HeaderPatch[K] | null | undefined, boolean][]) => {
    if (manual(f)) return;
    for (const [src, value, ok] of options) {
      if (ok) { patch[key] = value as HeaderPatch[K]; sources[f] = src; return; }
    }
  };

  pick('clientName', 'clientName', [
    ['sf', sf?.accountName, has(sf?.accountName)],
    ['project', project?.client, has(project?.client)],
    ['dtools', dt?.clientName, has(dt?.clientName)],
  ]);
  pick('projectName', 'projectName', [
    ['sf', sf?.name, has(sf?.name)],
    ['project', project?.name, has(project?.name)],
    ['dtools', dt?.projectName, has(dt?.projectName)],
  ]);
  pick('estimateNumber', 'estimateNumber', [
    ['sf', sf?.estimateNumber, has(sf?.estimateNumber)],
    ['project', project?.number, has(project?.number)],
    ['dtools', dt?.quoteNumber, has(dt?.quoteNumber)],
  ]);
  if (!manual('salesperson')) {
    if (sf?.salesRep && has(sf.salesRep.name)) {
      patch.salespersonName = sf.salesRep.name; patch.salespersonEmail = sf.salesRep.email; patch.salespersonSfUserId = sf.salesRep.sfId;
      sources.salesperson = 'sf';
    } else if (has(dt?.salesRep)) {
      patch.salespersonName = dt!.salesRep; sources.salesperson = 'dtools';
    }
  }
  pick('presalesEngineerId', 'presalesEngineerId', [
    ['project', presalesEngineerIds[0], presalesEngineerIds.length > 0],
  ]);
  const projAddr = parseAddress(project?.address);
  const dtSite = parseAddress(dt?.siteAddress);
  pick('siteAddress', 'siteAddress', [
    ['dtools', dtSite, hasAddr(dtSite)],
    ['sf', sf?.shippingAddress, hasAddr(sf?.shippingAddress)],
    ['project', projAddr, hasAddr(projAddr)],
  ]);
  const dtBill = parseAddress(dt?.billingAddress);
  pick('billingAddress', 'billingAddress', [
    ['sf', sf?.billingAddress, hasAddr(sf?.billingAddress)],
    ['dtools', dtBill, hasAddr(dtBill)],
  ]);
  const sfBu = sfRegion(sf?.businessUnit, regions);
  const projBu = regionFromBusinessUnit(project?.businessUnit, regions);
  const dtBu = regionFromBusinessUnit(dtRegion(project?.dtoolsGmMeta?.custom?.subsidiary), regions);
  pick('businessUnit', 'businessUnit', [
    ['sf', sfBu, !!sfBu],
    ['project', projBu, !!projBu],
    ['dtools', dtBu, !!dtBu],
  ]);
  pick('branch', 'branch', [
    ['sf', sf?.branch, has(sf?.branch)],
    ['dtools', project?.dtoolsGmMeta?.custom?.branch, has(project?.dtoolsGmMeta?.custom?.branch)],
  ]);
  if (!manual('clientContact') && sf?.contact && has(sf.contact.name)) {
    const c: Contact = { name: sf.contact.name, email: sf.contact.email, phone: sf.contact.phone ?? null, sfContactId: sf.contact.sfId };
    patch.clientContact = c; sources.clientContact = 'sf';
  }
  if (sf) patch.sfOpportunityId = sf.id;
  return { patch, sources };
}

/** D-Tools CF27 holds a region code (SE / SW / NE / MA). */
function dtRegion(code: string | null | undefined): string | null {
  const c = (code ?? '').trim().toUpperCase();
  return ({ SE: 'Southeast', SW: 'Southwest', NE: 'Northeast', MA: 'Mid-Atlantic', LA: 'Louisiana' } as Record<string, string>)[c] ?? null;
}
