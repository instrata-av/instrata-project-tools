// GSA per diem lookup for the Estimating travel calculator (spec §7).
//
// POST { zip: "27609", fiscalYear: 2026 } with the user's JWT.
// Returns lodging by calendar month and the M&IE rate for the ZIP and federal
// fiscal year (Oct–Sep), from gsa_perdiem_cache when fetched in the last 30
// days, else from GSA's Per Diem API v2 (api.gsa.gov/travel/perdiem/v2), which
// it then caches. ZIPs GSA doesn't list come back at the standard CONUS rate
// (standardRate: true).
//
// Secret: GSA_API_KEY (a free api.data.gov key).
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const FRESH_DAYS = 30;

interface GsaMonth { value: number; number: number }
interface GsaRate { months: { month: GsaMonth[] }; meals: number; zip: string; county: string; city: string; standardRate: string }
interface GsaResponse { rates?: { rate: GsaRate[]; state: string; year: number }[] }

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer /, '');
  if (!jwt) return json({ error: 'Missing Authorization header' }, 401);
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: { user }, error: authErr } = await admin.auth.getUser(jwt);
  if (authErr || !user) return json({ error: 'Invalid or anonymous token' }, 401);

  let body: { zip?: string; fiscalYear?: number };
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON body' }, 400); }
  const zip = String(body.zip ?? '').trim().slice(0, 5);
  const fy = Number(body.fiscalYear);
  if (!/^\d{5}$/.test(zip)) return json({ error: 'A 5-digit ZIP is required' }, 400);
  if (!Number.isInteger(fy) || fy < 2015 || fy > 2100) return json({ error: 'A fiscal year is required' }, 400);

  try {
    const { data: cached } = await admin.from('gsa_perdiem_cache').select('*').eq('zip', zip).eq('fiscal_year', fy).maybeSingle();
    if (cached && Date.now() - new Date(cached.fetched_at).getTime() < FRESH_DAYS * 86_400_000) {
      return json({ zip, fiscalYear: fy, city: cached.city, county: cached.county, state: cached.state, standardRate: cached.standard_rate,
        lodging: cached.lodging, mie: Number(cached.mie), fetchedAt: cached.fetched_at, cached: true });
    }

    const key = Deno.env.get('GSA_API_KEY');
    if (!key) return json({ error: 'GSA_API_KEY is not set. Type the lodging and M&IE rates by hand for now.' }, 503);
    const res = await fetch(`https://api.gsa.gov/travel/perdiem/v2/rates/zip/${zip}/year/${fy}`, { headers: { 'X-API-KEY': key } });
    if (!res.ok) return json({ error: `GSA per diem API returned ${res.status}` }, 502);
    const data = (await res.json()) as GsaResponse;
    const entry = data.rates?.[0];
    const rate = entry?.rate?.find((r) => r.zip === zip) ?? entry?.rate?.[0];
    if (!entry || !rate) return json({ error: `GSA has no rate for ZIP ${zip}, FY${fy}` }, 404);

    const lodging: Record<string, number> = {};
    for (const m of rate.months?.month ?? []) lodging[String(m.number)] = Number(m.value);
    const row = {
      zip, fiscal_year: fy, city: rate.city ?? null, county: rate.county ?? null, state: entry.state ?? null,
      standard_rate: String(rate.standardRate) === 'true', lodging, mie: Number(rate.meals), fetched_at: new Date().toISOString(),
    };
    const { error: upErr } = await admin.from('gsa_perdiem_cache').upsert(row);
    if (upErr) console.warn('gsa_perdiem_cache upsert failed:', upErr.message);
    return json({ zip, fiscalYear: fy, city: row.city, county: row.county, state: row.state, standardRate: row.standard_rate,
      lodging, mie: row.mie, fetchedAt: row.fetched_at, cached: false });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 502);
  }
});
