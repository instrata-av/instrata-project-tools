// Admin account management, through the admin-users edge function (service role).
// Self sign-up is off: admins create accounts here and hand out temporary passwords.
import { supabase } from './supabase';

export type LoginState = 'no_login' | 'temp_password' | 'active';

export interface AccountState {
  id: string;
  email: string;
  loginState: LoginState;
  lastSignInAt: string | null;
  tempPasswordSetAt: string | null;
}

export interface NewAccount {
  email: string;
  fullName: string;
}

export interface CreateResult {
  email: string;
  result: 'created' | 'exists' | 'invalid' | 'error';
  message?: string;
}

export const MIN_PASSWORD = 10;

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T & { error?: string }>('admin-users', { body });
  if (error) {
    // The function's own message is in the response body.
    let msg = error.message;
    try {
      const ctx = (error as { context?: Response }).context;
      const j = ctx ? await ctx.json() : null;
      if (j?.error) msg = j.error;
    } catch { /* keep the generic message */ }
    throw new Error(msg);
  }
  if (data && (data as { error?: string }).error) throw new Error((data as { error: string }).error);
  return data as T;
}

export async function listAccounts(): Promise<AccountState[]> {
  return (await call<{ accounts: AccountState[] }>({ op: 'list' })).accounts;
}

export async function createAccounts(users: NewAccount[]): Promise<CreateResult[]> {
  return (await call<{ results: CreateResult[] }>({ op: 'create', users })).results;
}

export async function setTempPassword(userId: string, password: string): Promise<void> {
  await call<{ ok: true }>({ op: 'set_password', userId, password });
}

/** A readable random password: no 0/O, 1/l/I. */
export function generatePassword(length = 14): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

/**
 * Read pasted people: one per line, "Name, email", "email, Name", tab-separated
 * Excel columns, "Name <email>", or a bare email. A header row is skipped.
 */
export function parsePeople(text: string): { people: NewAccount[]; bad: string[] } {
  const people: NewAccount[] = [];
  const bad: string[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    // A quoted "Last, First" becomes "First Last".
    const t = line.trim().replace(/"([^",]+),\s*([^"]+)"/g, '$2 $1');
    if (!t) continue;
    const m = t.match(/[^\s<>,;\t"']+@[^\s<>,;\t"']+\.[^\s<>,;\t"']+/);
    if (!m) {
      if (!/e-?mail/i.test(t)) bad.push(t); // a header row isn't a problem
      continue;
    }
    const email = m[0].toLowerCase();
    if (seen.has(email)) continue;
    seen.add(email);
    const rest = t.replace(m[0], ' ')
      .split(/[\t,;<>"]+/)
      .map((x) => x.trim())
      .filter(Boolean);
    people.push({ email, fullName: rest.join(' ').replace(/\s+/g, ' ').trim() });
  }
  return { people, bad };
}
