// Read-only Salesforce lookup for the Estimating wizard's project information
// step (Product Spec/estimating-spec.md §8, field map checked in §8.1).
//
// POST { projectId, estimateNumber? } with the user's JWT.
// Finds the project's Opportunity through the sync engine's link
// (projects.monday_presales_item_id → sf_link.sf_opportunity_id), else by
// Estimate_Number__c, and returns the fields the wizard prefills. It never
// writes to Salesforce.
//
// Secrets (same External Client App as the sync engine, integration user):
//   SF_LOGIN_URL, SF_CLIENT_ID, SF_CLIENT_SECRET, SF_API_VERSION (default 66.0)
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const SF_ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const soqlString = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

interface Address { street1: string; street2: string; city: string; state: string; zip: string; country: string }
interface Person { name: string; email: string | null; phone?: string | null; sfId: string | null }

function address(a: Record<string, unknown> | null | undefined, prefix: 'Billing' | 'Shipping'): Address | null {
  if (!a) return null;
  const street = String(a[`${prefix}Street`] ?? '').trim();
  const city = String(a[`${prefix}City`] ?? '').trim();
  const zip = String(a[`${prefix}PostalCode`] ?? '').trim();
  if (!street && !city && !zip) return null;
  const [street1, ...rest] = street.split(/\r?\n/);
  return {
    street1: street1 ?? '', street2: rest.join(', '), city,
    state: String(a[`${prefix}State`] ?? '').trim(), zip, country: String(a[`${prefix}Country`] ?? '').trim(),
  };
}

function person(r: Record<string, unknown> | null | undefined): Person | null {
  if (!r || !r.Name) return null;
  return { name: String(r.Name), email: (r.Email as string) ?? null, phone: (r.Phone as string) ?? null, sfId: (r.Id as string) ?? null };
}

async function sfToken(): Promise<{ token: string; instance: string; version: string }> {
  const loginUrl = (Deno.env.get('SF_LOGIN_URL') ?? '').replace(/\/+$/, '');
  const clientId = Deno.env.get('SF_CLIENT_ID') ?? '';
  const clientSecret = Deno.env.get('SF_CLIENT_SECRET') ?? '';
  if (!loginUrl || !clientId || !clientSecret) throw new Error('Salesforce is not configured (SF_LOGIN_URL / SF_CLIENT_ID / SF_CLIENT_SECRET).');
  const res = await fetch(`${loginUrl}/services/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error(`Salesforce sign-in failed (${res.status}).`);
  return { token: j.access_token, instance: j.instance_url, version: Deno.env.get('SF_API_VERSION') ?? '66.0' };
}

async function query<T>(sf: { token: string; instance: string; version: string }, soql: string): Promise<T[]> {
  const res = await fetch(`${sf.instance}/services/data/v${sf.version}/query?q=${encodeURIComponent(soql)}`, {
    headers: { Authorization: `Bearer ${sf.token}` },
  });
  if (!res.ok) throw new Error(`Salesforce query failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  const j = await res.json();
  return (j.records ?? []) as T[];
}

const OPP_FIELDS = [
  'Id', 'Name', 'StageName', 'Estimate_Number__c', 'Business_Unit__c', 'Branch__c', 'End_User__c',
  'Sales_Rep__r.Id', 'Sales_Rep__r.Name', 'Sales_Rep__r.Email',
  'Account.Name',
  'Account.BillingStreet', 'Account.BillingCity', 'Account.BillingState', 'Account.BillingPostalCode', 'Account.BillingCountry',
  'Account.ShippingStreet', 'Account.ShippingCity', 'Account.ShippingState', 'Account.ShippingPostalCode', 'Account.ShippingCountry',
  'Account_Contact__r.Id', 'Account_Contact__r.Name', 'Account_Contact__r.Email', 'Account_Contact__r.Phone',
  'Contract_Contact__r.Id', 'Contract_Contact__r.Name', 'Contract_Contact__r.Email', 'Contract_Contact__r.Phone',
].join(', ');

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer /, '');
  if (!jwt) return json({ error: 'Missing Authorization header' }, 401);
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: { user }, error: authErr } = await admin.auth.getUser(jwt);
  if (authErr || !user) return json({ error: 'Invalid or anonymous token' }, 401);

  let body: { projectId?: string; estimateNumber?: string; opportunityId?: string };
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON body' }, 400); }
  if (!body.projectId) return json({ error: 'projectId is required' }, 400);

  try {
    const { data: project, error: pErr } = await admin.from('projects')
      .select('id, number, monday_presales_item_id').eq('id', body.projectId).maybeSingle();
    if (pErr) throw new Error(pErr.message);
    if (!project) return json({ error: 'Project not found' }, 404);

    // 1. The sync engine's link; 2. an id the user picked; 3. the estimate number.
    let oppId: string | null = null;
    let matchedBy: 'link' | 'picked' | 'estimate_number' | null = null;
    if (project.monday_presales_item_id) {
      const { data: link } = await admin.from('sf_link')
        .select('sf_opportunity_id').eq('monday_item_id', project.monday_presales_item_id).maybeSingle();
      if (link?.sf_opportunity_id) { oppId = link.sf_opportunity_id; matchedBy = 'link'; }
    }
    if (!oppId && body.opportunityId && SF_ID.test(body.opportunityId)) { oppId = body.opportunityId; matchedBy = 'picked'; }

    const sf = await sfToken();
    let opp: Record<string, any> | undefined;
    if (oppId) {
      [opp] = await query<Record<string, any>>(sf, `SELECT ${OPP_FIELDS} FROM Opportunity WHERE Id = ${soqlString(oppId)} LIMIT 1`);
    } else {
      const est = (body.estimateNumber ?? project.number ?? '').trim();
      if (est) {
        const hits = await query<Record<string, any>>(sf,
          `SELECT ${OPP_FIELDS} FROM Opportunity WHERE Estimate_Number__c = ${soqlString(est)} ORDER BY CreatedDate DESC LIMIT 5`);
        if (hits.length > 1) {
          return json({ found: false, candidates: hits.map((h) => ({ id: h.Id, name: h.Name, stage: h.StageName, account: h.Account?.Name ?? null })) });
        }
        opp = hits[0];
        if (opp) matchedBy = 'estimate_number';
      }
    }
    if (!opp) return json({ found: false, candidates: [] });

    const [line] = await query<Record<string, any>>(sf,
      `SELECT Estimator__r.Id, Estimator__r.Name, Estimator__r.Email FROM OpportunityLineItem
       WHERE OpportunityId = ${soqlString(opp.Id)} AND isAVProduct__c = true AND Estimator__c != null
       ORDER BY CreatedDate DESC LIMIT 1`);

    const contact = person(opp.Account_Contact__r) ?? person(opp.Contract_Contact__r);
    return json({
      found: true,
      matchedBy,
      opportunity: {
        id: opp.Id,
        name: opp.Name ?? '',
        stage: opp.StageName ?? null,
        estimateNumber: opp.Estimate_Number__c ?? null,
        businessUnit: opp.Business_Unit__c ?? null,
        branch: opp.Branch__c ?? null,
        endUser: opp.End_User__c ?? null,
        accountName: opp.Account?.Name ?? null,
        billingAddress: address(opp.Account, 'Billing'),
        shippingAddress: address(opp.Account, 'Shipping'),
        salesRep: person(opp.Sales_Rep__r),
        contact,
        contactSource: person(opp.Account_Contact__r) ? 'account_contact' : contact ? 'contract_contact' : null,
        estimator: person(line?.Estimator__r),
      },
    });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 502);
  }
});
