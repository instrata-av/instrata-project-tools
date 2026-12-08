// Admin user management. Self sign-up is off, so this is how accounts get made.
//
// POST body { op, ... } — every op needs a signed-in admin:
//   list                                  login state for every account
//   create       { users: [{ email, fullName }] }
//                                         make accounts with no password, and locked (banned),
//                                         so not even a magic link gets them in. The person has a
//                                         profile, so they can be named as an owner or added to
//                                         a team before they have access.
//   set_password { userId, password }     set a temporary password and unlock the account; the
//                                         app makes the person choose their own password the
//                                         first time they sign in
//
// Runs with the service-role key, so the admin check below is the only gate.

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient, type SupabaseClient, type User } from 'https://esm.sh/@supabase/supabase-js@2';

const MAX_CREATE = 500;
const MIN_PASSWORD = 10;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOCKED = '876000h'; // ~100 years: the account exists but can't sign in

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(), 'Content-Type': 'application/json' } });

type LoginState = 'no_login' | 'temp_password' | 'active';

interface AccountRow {
  id: string;
  email: string;
  loginState: LoginState;
  lastSignInAt: string | null;
  tempPasswordSetAt: string | null;
}

function loginState(u: User): LoginState {
  const meta = (u.user_metadata ?? {}) as Record<string, unknown>;
  const bannedUntil = (u as User & { banned_until?: string | null }).banned_until;
  if (bannedUntil && new Date(bannedUntil).getTime() > Date.now()) return 'no_login';
  if (meta.must_change_password) return 'temp_password';
  return 'active';
}

async function listAll(supa: SupabaseClient): Promise<User[]> {
  const out: User[] = [];
  for (let page = 1; page < 50; page++) {
    const { data, error } = await supa.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    out.push(...data.users);
    if (data.users.length < 1000) break;
  }
  return out;
}

async function opList(supa: SupabaseClient) {
  const users = await listAll(supa);
  const accounts: AccountRow[] = users.map((u) => ({
    id: u.id,
    email: u.email ?? '',
    loginState: loginState(u),
    lastSignInAt: u.last_sign_in_at ?? null,
    tempPasswordSetAt: ((u.app_metadata ?? {}) as Record<string, unknown>).temp_password_set_at as string ?? null,
  }));
  return json({ accounts });
}

async function opCreate(supa: SupabaseClient, body: any, adminId: string) {
  const raw: unknown[] = Array.isArray(body.users) ? body.users : [];
  if (raw.length === 0) return json({ error: 'No users given' }, 400);
  if (raw.length > MAX_CREATE) return json({ error: `At most ${MAX_CREATE} at a time` }, 400);

  const existing = new Set((await listAll(supa)).map((u) => (u.email ?? '').toLowerCase()));
  const results: { email: string; result: 'created' | 'exists' | 'invalid' | 'error'; message?: string }[] = [];
  const seen = new Set<string>();

  for (const r of raw) {
    const row = (r ?? {}) as Record<string, unknown>;
    const email = String(row.email ?? '').trim().toLowerCase();
    const fullName = String(row.fullName ?? '').trim().slice(0, 200);
    if (!EMAIL_RE.test(email)) { results.push({ email, result: 'invalid', message: 'Not an email address' }); continue; }
    if (existing.has(email) || seen.has(email)) { results.push({ email, result: 'exists' }); continue; }
    seen.add(email);
    const { error } = await supa.auth.admin.createUser({
      email,
      email_confirm: true,
      user_metadata: { full_name: fullName },
      app_metadata: { created_by: adminId },
      ban_duration: LOCKED,
    });
    if (error) results.push({ email, result: 'error', message: error.message });
    else results.push({ email, result: 'created' });
  }
  return json({ results });
}

async function opSetPassword(supa: SupabaseClient, body: any, adminId: string) {
  const userId = String(body.userId ?? '');
  const password = String(body.password ?? '');
  if (!userId) return json({ error: 'userId is required' }, 400);
  if (userId === adminId) return json({ error: 'Change your own password from your account, not here' }, 400);
  if (password.length < MIN_PASSWORD) return json({ error: `Password must be at least ${MIN_PASSWORD} characters` }, 400);

  const { data: got, error: getErr } = await supa.auth.admin.getUserById(userId);
  if (getErr || !got.user) return json({ error: 'No such user' }, 404);
  const u = got.user;
  const { error } = await supa.auth.admin.updateUserById(userId, {
    password,
    ban_duration: 'none',
    user_metadata: { ...(u.user_metadata ?? {}), must_change_password: true },
    app_metadata: { ...(u.app_metadata ?? {}), temp_password_set_at: new Date().toISOString(), temp_password_set_by: adminId },
  });
  if (error) return json({ error: error.message }, 400);
  return json({ ok: true });
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders() });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer /, '');
  if (!jwt) return json({ error: 'Missing Authorization header' }, 401);
  const { data: { user }, error: authErr } = await supa.auth.getUser(jwt);
  if (authErr || !user) return json({ error: 'Invalid session' }, 401);
  const { data: profile } = await supa.from('profiles').select('role').eq('id', user.id).maybeSingle();
  if (profile?.role !== 'admin') return json({ error: 'Admins only' }, 403);

  let body: any = {};
  try { body = await req.json(); } catch { /* empty body */ }

  try {
    switch (String(body.op ?? '')) {
      case 'list': return await opList(supa);
      case 'create': return await opCreate(supa, body, user.id);
      case 'set_password': return await opSetPassword(supa, body, user.id);
      default: return json({ error: 'Unknown op' }, 400);
    }
  } catch (e) {
    console.error('[admin-users]', e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
