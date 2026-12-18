// Who is using the Instrata phone app (/field) and whether the phone has signal.
import { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';

/** The signed-in user id saved by Supabase on this device, if any (offline use). */
export function storedUserId(): string | null {
  try {
    const key = Object.keys(localStorage).find((k) => k.startsWith('sb-') && k.endsWith('-auth-token'));
    if (!key) return null;
    const parsed = JSON.parse(localStorage.getItem(key) ?? 'null') as { user?: { id?: string } } | null;
    return parsed?.user?.id ?? null;
  } catch {
    return null;
  }
}

const PROFILE_KEY = 'field-profile';

/**
 * Who is using the phone app. With no signal the profile can't load, so the id
 * comes from the saved sign-in and the name and admin flag from the last visit.
 */
export function useFieldUser(): { userId: string | undefined; isAdmin: boolean; firstName: string | null } {
  const { user, session } = useAuth();
  const userId = user?.id ?? session?.user.id ?? storedUserId() ?? undefined;
  useEffect(() => {
    if (!user) return;
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify({ id: user.id, isAdmin: user.role === 'admin', fullName: user.fullName })); } catch { /* ignore */ }
  }, [user]);
  if (user) return { userId, isAdmin: user.role === 'admin', firstName: user.fullName?.split(' ')[0] ?? null };
  try {
    const saved = JSON.parse(localStorage.getItem(PROFILE_KEY) ?? 'null') as { id: string; isAdmin: boolean; fullName: string } | null;
    if (saved && saved.id === userId) return { userId, isAdmin: saved.isAdmin, firstName: saved.fullName?.split(' ')[0] ?? null };
  } catch { /* ignore */ }
  return { userId, isAdmin: false, firstName: null };
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); };
  }, []);
  return online;
}
