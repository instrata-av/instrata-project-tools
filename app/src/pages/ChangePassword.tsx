// Shown instead of the app when an admin has set a temporary password: the person
// picks their own before going on.
import { useState } from 'react';
import type { FormEvent } from 'react';
import { supabase } from '../lib/supabase';
import { MIN_PASSWORD } from '../lib/adminUsers';
import { useAuth } from '../contexts/AuthContext';
import instrataLogo from '../assets/instrata-logo-white.png';

export function ChangePassword({ onDone }: { onDone: () => void }) {
  const { signOut } = useAuth();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (password.length < MIN_PASSWORD) { setError(`Use at least ${MIN_PASSWORD} characters.`); return; }
    if (password !== confirm) { setError("The two passwords don't match."); return; }
    setSaving(true);
    const { error: err } = await supabase.auth.updateUser({ password, data: { must_change_password: false } });
    setSaving(false);
    if (err) {
      setError(/same/i.test(err.message) ? 'Choose a password different from the temporary one.' : err.message);
      return;
    }
    onDone();
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-navy px-4">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <img src={instrataLogo} alt="Instrata" className="mx-auto h-10 w-auto object-contain" />
          <div className="mt-1 text-[10px] font-bold uppercase tracking-[0.15em] text-orange">Project Tools</div>
        </div>
        <div className="rounded-xl bg-surface-2 p-8 shadow-lg">
          <h1 className="mb-2 text-center text-xl font-semibold text-text-primary">Choose your password</h1>
          <p className="mb-6 text-center text-sm text-text-secondary">
            You signed in with a temporary password. Pick your own to continue.
          </p>
          {error && (
            <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
          )}
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="new-password" className="mb-1 block text-sm font-medium text-text-secondary">New password</label>
              <input
                id="new-password"
                type="password"
                autoComplete="new-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="input"
                placeholder={`At least ${MIN_PASSWORD} characters`}
              />
            </div>
            <div>
              <label htmlFor="confirm-password" className="mb-1 block text-sm font-medium text-text-secondary">Confirm new password</label>
              <input
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                required
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                className="input"
              />
            </div>
            <button
              type="submit"
              disabled={saving}
              className="w-full rounded-lg bg-orange py-2.5 text-sm font-semibold text-white transition-colors hover:bg-orange-dark disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save password'}
            </button>
          </form>
          <p className="mt-6 text-center text-sm text-text-secondary">
            <button type="button" className="font-medium text-accent hover:text-accent/80" onClick={() => void signOut()}>
              Sign out
            </button>
          </p>
        </div>
      </div>
    </div>
  );
}
