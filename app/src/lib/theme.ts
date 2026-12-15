import { useSyncExternalStore } from 'react';

// Light / dark / follow-the-OS theme. The choice lives in localStorage (per
// browser, not per account). index.html applies it before React loads so the
// page never flashes the wrong theme; this module keeps it in sync afterwards.

export type ThemePreference = 'light' | 'dark' | 'system';

const STORAGE_KEY = 'pt-theme';
const media = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
const listeners = new Set<() => void>();

function readPreference(): ThemePreference {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
  } catch { /* storage blocked */ }
  return 'light';
}

let preference: ThemePreference = readPreference();

function isDark(pref: ThemePreference) {
  return pref === 'dark' || (pref === 'system' && !!media?.matches);
}

function apply() {
  const dark = isDark(preference);
  const root = document.documentElement;
  root.classList.toggle('dark', dark);
  root.style.colorScheme = dark ? 'dark' : 'light';
}

media?.addEventListener('change', () => {
  if (preference === 'system') {
    apply();
    listeners.forEach((l) => l());
  }
});

export function setThemePreference(next: ThemePreference) {
  preference = next;
  try { localStorage.setItem(STORAGE_KEY, next); } catch { /* storage blocked */ }
  apply();
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Current preference plus whether dark is actually showing. */
export function useTheme() {
  const pref = useSyncExternalStore(subscribe, () => preference);
  return { preference: pref, dark: isDark(pref), setPreference: setThemePreference };
}

// Run once at import so the class matches the stored choice even if the
// inline script in index.html was skipped.
if (typeof document !== 'undefined') apply();
