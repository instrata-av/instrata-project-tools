// The Instrata phone app's home screen (/field): one tile per app. Field Notes and
// Directory for everyone; My Day for admins (it's Seth's personal worklist).
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { NotebookPen, BookUser, Sun, ChevronRight, type LucideIcon } from 'lucide-react';
import logoWhite from '../../assets/instrata-logo-white.png';
import { listQueue, onQueueChange } from '../../lib/fieldQueue';
import { cachedOpenCount, onMyDayChange, pendingMyDay } from '../../lib/fieldMyDay';
import { cachedProjects, lastProjectId } from '../../lib/fieldProjects';
import { FieldEyebrow, OnlinePill } from '../../components/field/FieldShell';
import { useFieldUser, useOnline } from '../../lib/fieldUser';

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export function FieldHome() {
  const online = useOnline();
  const { userId, isAdmin, firstName } = useFieldUser();
  const [notesWaiting, setNotesWaiting] = useState(0);
  const [, setDayTick] = useState(0);

  useEffect(() => {
    const refresh = () => { void listQueue().then((q) => setNotesWaiting(q.length)).catch(() => setNotesWaiting(0)); };
    refresh();
    return onQueueChange(refresh);
  }, []);
  useEffect(() => onMyDayChange(() => setDayTick((t) => t + 1)), []);
  const dayWaiting = pendingMyDay(userId);

  const lastProject = cachedProjects().find((p) => p.id === lastProjectId());
  const openTasks = isAdmin ? cachedOpenCount(userId) : null;

  return (
    <>
      <header className="bg-navy text-white px-5 pb-6" style={{ paddingTop: 'max(1rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center justify-between gap-3">
          <img src={logoWhite} alt="Instrata" className="h-7 w-auto" />
          <OnlinePill online={online} waiting={notesWaiting + dayWaiting} />
        </div>
        <div className="mt-6 text-[10px] font-bold uppercase tracking-[0.15em] text-orange">Project Tools</div>
        <h1 className="text-2xl font-bold m-0 mt-1 tracking-[-0.01em] text-white">
          {greeting()}{firstName ? `, ${firstName}` : ''}
        </h1>
      </header>

      <main className="flex-1 px-4 py-5 space-y-3" style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}>
        <FieldEyebrow>Apps</FieldEyebrow>
        <AppTile
          to="/field/notes"
          icon={NotebookPen}
          title="Field Notes"
          detail={lastProject ? `Last: ${lastProject.name}` : 'Notes and photos into the project wiki'}
          badge={notesWaiting ? `${notesWaiting} not sent` : undefined}
        />
        <AppTile to="/field/directory" icon={BookUser} title="Directory" detail="Call or email a vendor contact" />
        {isAdmin && (
          <AppTile
            to="/field/my-day"
            icon={Sun}
            title="My Day"
            detail="Your worklist and read-me"
            badge={dayWaiting ? `${dayWaiting} not sent` : openTasks != null ? `${openTasks} open` : undefined}
          />
        )}

        <div className="pt-4 text-center text-xs text-fg-3">
          <Link to="/" className="underline">Open full Project Tools</Link>
        </div>
      </main>
    </>
  );
}

function AppTile({ to, icon: Icon, title, detail, badge }: { to: string; icon: LucideIcon; title: string; detail: ReactNode; badge?: string }) {
  return (
    <Link
      to={to}
      className="flex items-center gap-4 bg-surface-2 border border-border rounded-xl shadow-sm px-4 py-4 active:bg-surface no-underline"
    >
      <span className="w-12 h-12 rounded-xl bg-navy text-white inline-flex items-center justify-center flex-shrink-0 relative">
        <Icon size={24} />
        <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-[4px] bg-orange border-2 border-surface-2" aria-hidden />
      </span>
      <span className="flex-1 min-w-0">
        <span className="block text-base font-semibold text-accent">{title}</span>
        <span className="block text-xs text-fg-2 truncate">{detail}</span>
      </span>
      {badge && (
        <span className="text-[11px] font-semibold rounded-full px-2 py-0.5 bg-orange/10 text-orange-dark flex-shrink-0">{badge}</span>
      )}
      <ChevronRight size={18} className="text-fg-3 flex-shrink-0" />
    </Link>
  );
}
