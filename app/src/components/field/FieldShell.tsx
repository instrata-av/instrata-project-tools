// The frame shared by the apps in the Instrata phone app (/field): the layout that
// registers the service worker and keeps sending anything queued on the phone, and
// the navy header every screen uses. Styling follows the Instrata design system
// (navy header, orange eyebrows, white rounded-xl cards on the light surface).
import { useEffect, type ReactNode } from 'react';
import { Link, Outlet } from 'react-router-dom';
import { registerSW } from 'virtual:pwa-register';
import { ChevronLeft, Wifi, WifiOff } from 'lucide-react';
import { processQueue } from '../../lib/fieldQueue';
import { flushMyDay } from '../../lib/fieldMyDay';

let swRegistered = false;

/**
 * Wraps every /field screen. Notes and My Day changes waiting on the phone send on
 * open, when signal returns, when the app comes back to the front, and every minute,
 * whichever screen is showing.
 */
export function FieldLayout() {
  useEffect(() => {
    if (swRegistered || !('serviceWorker' in navigator)) return;
    swRegistered = true;
    registerSW({ immediate: true });
  }, []);

  useEffect(() => {
    void processQueue({ retryFailed: true });
    void flushMyDay();
    const kick = () => { void processQueue(); void flushMyDay(); };
    const vis = () => {
      if (document.visibilityState !== 'visible') return;
      void processQueue({ retryFailed: true });
      void flushMyDay();
    };
    window.addEventListener('online', kick);
    document.addEventListener('visibilitychange', vis);
    const t = setInterval(kick, 60_000);
    return () => { window.removeEventListener('online', kick); document.removeEventListener('visibilitychange', vis); clearInterval(t); };
  }, []);

  return (
    <div className="min-h-[100dvh] flex flex-col bg-surface text-fg">
      <Outlet />
    </div>
  );
}

/** Online / offline pill for the header; `waiting` counts things not sent yet. */
export function OnlinePill({ online, waiting = 0 }: { online: boolean; waiting?: number }) {
  return (
    <span
      className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-full flex-shrink-0 ${online ? 'bg-white/15 text-white' : 'bg-orange text-white'}`}
      title={online ? 'Online' : 'No signal: changes wait on this phone'}
    >
      {online ? <Wifi size={12} /> : <WifiOff size={12} />}
      {online ? (waiting ? `${waiting} sending` : 'Online') : waiting ? `Offline · ${waiting} waiting` : 'Offline'}
    </span>
  );
}

interface FieldHeaderProps {
  /** Orange eyebrow above the title (the app's name on inner screens). */
  eyebrow?: ReactNode;
  title: ReactNode;
  /** Where Back goes: a path, or a handler for in-app steps. */
  back?: string | (() => void);
  right?: ReactNode;
  /** Extra content under the title row (a search box, a subtitle). */
  children?: ReactNode;
}

export function FieldHeader({ eyebrow, title, back, right, children }: FieldHeaderProps) {
  const backCls = '-ml-1.5 p-1 rounded-lg text-white/90 active:bg-white/10';
  return (
    <header
      className="bg-navy text-white px-4 pb-3 sticky top-0 z-10"
      style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}
    >
      <div className="flex items-center gap-2 min-h-9">
        {typeof back === 'string' ? (
          <Link to={back} className={backCls} aria-label="Back"><ChevronLeft size={22} /></Link>
        ) : back ? (
          <button type="button" onClick={back} className={backCls} aria-label="Back"><ChevronLeft size={22} /></button>
        ) : null}
        <div className="flex-1 min-w-0">
          {eyebrow && (
            <div className="text-[10px] font-bold uppercase tracking-[0.15em] text-orange leading-tight">{eyebrow}</div>
          )}
          <h1 className="text-lg font-semibold m-0 leading-tight truncate text-white">{title}</h1>
        </div>
        {right}
      </div>
      {children}
    </header>
  );
}

/** Orange uppercase section label, as on the web app's cards. */
export function FieldEyebrow({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div className={`text-[10px] font-bold uppercase tracking-[0.15em] text-orange px-1 pb-1.5 ${className}`}>{children}</div>
  );
}

/** White card on the light surface: the design system's rounded-xl hairline card. */
export function FieldCard({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden ${className}`}>{children}</section>;
}
