// Settings → Team Members (admins). Self sign-up is off, so this is where accounts
// come from: paste a list to create them (locked, no password), then set a
// temporary password for each person when they should get access.
import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, KeyRound, Loader2, RefreshCw, Search, Shield, ShieldCheck, UserPlus } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../contexts/AuthContext';
import { Modal } from '../Modal';
import {
  createAccounts, generatePassword, listAccounts, parsePeople, setTempPassword, MIN_PASSWORD,
  type AccountState, type CreateResult,
} from '../../lib/adminUsers';

interface Profile {
  id: string;
  email: string;
  full_name: string | null;
  role: string;
  created_at: string;
}

type Filter = 'all' | 'no_login' | 'temp_password' | 'active';

async function fetchTeam() {
  const [{ data, error }, acc] = await Promise.all([
    supabase.from('profiles').select('*').order('created_at', { ascending: true }),
    listAccounts().then(
      (rows) => ({ rows, err: '' }),
      (e: unknown) => ({ rows: null, err: e instanceof Error ? e.message : String(e) }),
    ),
  ]);
  if (error) console.error('[Settings] Failed to fetch profiles:', error);
  return { profiles: error ? null : ((data ?? []) as Profile[]), accounts: acc.rows, accountsError: acc.err };
}

export function TeamMembersSection() {
  const { user } = useAuth();
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [accounts, setAccounts] = useState<Map<string, AccountState> | null>(null);
  const [accountsError, setAccountsError] = useState('');
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [adding, setAdding] = useState(false);
  const [pwFor, setPwFor] = useState<Profile | null>(null);

  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    let live = true;
    void fetchTeam().then((r) => {
      if (!live) return;
      if (r.profiles) setProfiles(r.profiles);
      setAccounts(r.accounts ? new Map(r.accounts.map((a) => [a.id, a])) : null);
      setAccountsError(r.accountsError);
      setLoading(false);
    });
    return () => { live = false; };
  }, [reloadKey]);
  const load = () => { setLoading(true); setReloadKey((k) => k + 1); };

  const handleRoleChange = async (userId: string, newRole: string) => {
    setUpdating(userId);
    const { error } = await supabase.from('profiles').update({ role: newRole }).eq('id', userId);
    if (error) {
      console.error('[Settings] Failed to update role:', error);
      alert('Failed to update role. You may not have permission.');
    } else {
      setProfiles((prev) => prev.map((p) => (p.id === userId ? { ...p, role: newRole } : p)));
    }
    setUpdating(null);
  };

  const stateOf = (id: string) => accounts?.get(id)?.loginState;
  const counts = useMemo(() => {
    const c = { all: profiles.length, no_login: 0, temp_password: 0, active: 0 };
    for (const p of profiles) {
      const s = accounts?.get(p.id)?.loginState;
      if (s) c[s] += 1;
    }
    return c;
  }, [profiles, accounts]);

  const shown = profiles.filter((p) => {
    if (filter !== 'all' && stateOf(p.id) !== filter) return false;
    const t = q.trim().toLowerCase();
    return !t || (p.full_name ?? '').toLowerCase().includes(t) || p.email.toLowerCase().includes(t);
  });

  if (loading) {
    return (
      <div className="flex items-center justify-center py-8 text-text-secondary">
        <Loader2 size={20} className="animate-spin mr-2" />
        Loading team members...
      </div>
    );
  }

  const chip = (value: Filter, label: string) => (
    <button
      key={value}
      onClick={() => setFilter(value)}
      className={`px-2.5 py-1 rounded-full text-xs font-medium border ${filter === value ? 'bg-navy text-white border-accent' : 'bg-surface-2 text-text-secondary border-border hover:border-accent/40'}`}
    >
      {label} <span className="opacity-70">{counts[value]}</span>
    </button>
  );

  return (
    <div className="space-y-3">
      <p className="text-sm text-text-secondary">
        People can't create their own accounts. Add them here; they get a profile right away, but they
        can't sign in until you set a temporary password. They choose their own password at first sign-in.
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[180px]">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-secondary" />
          <input className="input-sm w-full" style={{ paddingLeft: 30 }} placeholder="Search people" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <button className="p-2 rounded-lg text-text-secondary hover:bg-surface" title="Reload" onClick={load}>
          <RefreshCw size={14} />
        </button>
        <button className="btn-primary text-sm" onClick={() => setAdding(true)}>
          <UserPlus size={14} /> Add people
        </button>
      </div>

      {accounts ? (
        <div className="flex flex-wrap gap-1.5">
          {chip('all', 'Everyone')}
          {chip('no_login', 'No login yet')}
          {chip('temp_password', 'Temporary password')}
          {chip('active', 'Active')}
        </div>
      ) : (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Login status isn't available ({accountsError || 'unknown error'}). Adding people and setting passwords
          need the admin-users function deployed.
        </div>
      )}

      {shown.length === 0 && <p className="text-sm text-text-secondary">No team members match.</p>}
      {shown.map((profile) => {
        const acc = accounts?.get(profile.id);
        const isMe = profile.id === user?.id;
        return (
          <div key={profile.id} className="flex items-center justify-between gap-3 p-3 rounded-lg border border-border bg-surface/30">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 shrink-0 rounded-full bg-accent/10 flex items-center justify-center">
                {profile.role === 'admin' ? <ShieldCheck size={16} className="text-accent" /> : <Shield size={16} className="text-text-secondary" />}
              </div>
              <div className="min-w-0">
                <div className="text-sm font-medium text-text-primary truncate">{profile.full_name || profile.email}</div>
                <div className="text-xs text-text-secondary truncate">{profile.email}</div>
              </div>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {acc && <LoginBadge acc={acc} />}
              {accounts && !isMe && (
                <button
                  className="flex items-center gap-1 text-xs font-medium text-accent hover:text-accent/80"
                  onClick={() => setPwFor(profile)}
                  title="Set a temporary password"
                >
                  <KeyRound size={13} /> {acc?.loginState === 'no_login' ? 'Give access' : 'Reset password'}
                </button>
              )}
              <select
                value={profile.role}
                onChange={(e) => handleRoleChange(profile.id, e.target.value)}
                disabled={updating === profile.id}
                className="text-sm border border-border rounded-lg px-2 py-1.5 bg-surface-2 focus:outline-none focus:ring-2 focus:ring-accent/20 focus:border-accent disabled:opacity-50"
              >
                <option value="admin">Admin</option>
                <option value="member">Member</option>
              </select>
            </div>
          </div>
        );
      })}

      <AddPeopleModal open={adding} onClose={() => setAdding(false)} onCreated={load} />
      <SetPasswordModal person={pwFor} onClose={() => setPwFor(null)} onSaved={load} />
    </div>
  );
}

function LoginBadge({ acc }: { acc: AccountState }) {
  if (acc.loginState === 'no_login') {
    return <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600">No login yet</span>;
  }
  if (acc.loginState === 'temp_password') {
    return (
      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800" title="Hasn't chosen their own password yet">
        Temporary password
      </span>
    );
  }
  return (
    <span className="text-xs text-text-secondary">
      {acc.lastSignInAt ? `Last in ${new Date(acc.lastSignInAt).toLocaleDateString()}` : 'Never signed in'}
    </span>
  );
}

function AddPeopleModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [results, setResults] = useState<CreateResult[] | null>(null);
  const [error, setError] = useState('');
  const parsed = useMemo(() => parsePeople(text), [text]);

  const close = () => { setText(''); setResults(null); setError(''); onClose(); };

  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      const all: CreateResult[] = [];
      for (let i = 0; i < parsed.people.length; i += 200) {
        all.push(...await createAccounts(parsed.people.slice(i, i + 200)));
      }
      setResults(all);
      onCreated();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setSaving(false);
  };

  const created = results?.filter((r) => r.result === 'created').length ?? 0;
  const existed = results?.filter((r) => r.result === 'exists').length ?? 0;
  const failed = results?.filter((r) => r.result === 'invalid' || r.result === 'error') ?? [];

  return (
    <Modal open={open} onClose={close} title="Add people" wide>
      {results ? (
        <div className="space-y-3">
          <p className="text-sm text-text-primary">
            <strong>{created}</strong> account{created === 1 ? '' : 's'} created
            {existed > 0 && <>, <strong>{existed}</strong> already had one</>}.
            New accounts are locked until you set a password with <em>Give access</em>.
          </p>
          {failed.length > 0 && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 space-y-0.5">
              {failed.map((f) => <div key={f.email}>{f.email}: {f.message ?? f.result}</div>)}
            </div>
          )}
          <div className="flex justify-end"><button className="btn-primary" onClick={close}>Done</button></div>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-text-secondary">
            Paste one person per line: <code>Name, email</code>, two columns from Excel, or just the email.
            Nobody is emailed and nobody can sign in yet.
          </p>
          <textarea
            className="input font-mono text-xs"
            rows={10}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={'Pat Manager, pat.manager@instrata.com\nErin Engineer\terin.engineer@instrata.com'}
          />
          {parsed.people.length > 0 && (
            <div className="rounded-lg border border-border max-h-56 overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="bg-surface/60 text-left text-text-secondary sticky top-0">
                  <tr><th className="px-3 py-1.5 font-semibold">Name</th><th className="px-3 py-1.5 font-semibold">Email</th></tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {parsed.people.map((p) => (
                    <tr key={p.email}>
                      <td className="px-3 py-1.5">{p.fullName || <span className="text-text-secondary italic">no name</span>}</td>
                      <td className="px-3 py-1.5">{p.email}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {parsed.bad.length > 0 && (
            <p className="text-xs text-amber-700">
              Skipping {parsed.bad.length} line{parsed.bad.length === 1 ? '' : 's'} with no email: {parsed.bad.slice(0, 3).join(' · ')}{parsed.bad.length > 3 ? ' …' : ''}
            </p>
          )}
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex justify-end gap-2">
            <button className="btn-secondary" onClick={close}>Cancel</button>
            <button className="btn-primary disabled:opacity-60" disabled={saving || parsed.people.length === 0} onClick={() => void submit()}>
              {saving && <Loader2 size={14} className="animate-spin" />}
              Add {parsed.people.length || ''} {parsed.people.length === 1 ? 'person' : 'people'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function SetPasswordModal({ person, onClose, onSaved }: { person: Profile | null; onClose: () => void; onSaved: () => void }) {
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  // A fresh suggestion each time the dialog opens for someone.
  const [forId, setForId] = useState<string | null>(null);
  if (person && person.id !== forId) {
    setForId(person.id);
    setPassword(generatePassword());
    setDone(false); setError(''); setCopied(false);
  }

  const copy = async () => {
    await navigator.clipboard.writeText(password);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const save = async () => {
    if (!person) return;
    setSaving(true);
    setError('');
    try {
      await setTempPassword(person.id, password);
      setDone(true);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setSaving(false);
  };

  const close = () => { setForId(null); setPassword(''); onClose(); };
  const name = person?.full_name || person?.email || '';

  return (
    <Modal open={!!person} onClose={close} title={done ? 'Password set' : `Temporary password for ${name}`}>
      <div className="space-y-4">
        {done ? (
          <p className="text-sm text-text-primary">
            {name} can now sign in with <strong>{person?.email}</strong> and this password. They'll be asked to choose
            their own the first time. Send it to them yourself; it isn't shown again.
          </p>
        ) : (
          <p className="text-sm text-text-secondary">
            This unlocks the account and replaces any password it had. Nothing is emailed.
          </p>
        )}
        <div className="flex items-center gap-2">
          <input
            className="input font-mono"
            value={password}
            readOnly={done}
            onChange={(e) => setPassword(e.target.value)}
            aria-label="Temporary password"
          />
          <button className="btn-secondary shrink-0" onClick={() => void copy()} title="Copy">
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
          {!done && (
            <button className="btn-secondary shrink-0" onClick={() => setPassword(generatePassword())} title="New suggestion">
              <RefreshCw size={14} />
            </button>
          )}
        </div>
        {!done && password.length < MIN_PASSWORD && (
          <p className="text-xs text-amber-700">At least {MIN_PASSWORD} characters.</p>
        )}
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          {done ? (
            <button className="btn-primary" onClick={close}>Done</button>
          ) : (
            <>
              <button className="btn-secondary" onClick={close}>Cancel</button>
              <button className="btn-primary disabled:opacity-60" disabled={saving || password.length < MIN_PASSWORD} onClick={() => void save()}>
                {saving && <Loader2 size={14} className="animate-spin" />} Set password
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
