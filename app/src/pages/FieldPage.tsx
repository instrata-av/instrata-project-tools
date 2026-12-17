// Field Notes (/field): the phone app for logging project notes and photos on site
// (Wiki Notes phase 2, Product Spec/wiki-notes-spec.md §9). Installable to the home
// screen; works with no signal (notes wait in the phone's queue and send themselves
// when signal returns); Claude files each note into the project wiki, as on the web.
// Deliberately outside the main layout and its full data load, so it opens fast.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { registerSW } from 'virtual:pwa-register';
import {
  ChevronLeft, ChevronRight, Loader2, Plus, Search, Sparkles, Wifi, WifiOff, AlertTriangle, RotateCcw, Trash2, Image as ImageIcon, CloudUpload, Star,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { FieldComposer } from '../components/field/FieldComposer';
import { KIND_ICON } from '../components/wiki/noteKindIcons';
import { NoteBody } from '../components/wiki/NoteEditor';
import { cachedProjects, fetchFieldProjects, projectLabel, lastProjectId, rememberProject, type FieldProject } from '../lib/fieldProjects';
import { listQueue, onQueueChange, processQueue, discardQueued, skipOriginals, type QueuedNote } from '../lib/fieldQueue';
import { fetchProjectNotes, fetchFilings, filingCounts, noteDay, type ProjectNote, type NoteFiling } from '../lib/projectNotes';
import { fetchNotePhotos, type NotePhoto } from '../lib/notePhotos';

let swRegistered = false;

function useOnline(): boolean {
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

type View = 'home' | 'pick' | 'compose';

export function FieldPage() {
  const { user, session } = useAuth();
  const online = useOnline();
  const [view, setView] = useState<View>('home');
  const [projects, setProjects] = useState<FieldProject[]>(() => cachedProjects());
  const [projectsErr, setProjectsErr] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(() => lastProjectId());
  const [queue, setQueue] = useState<QueuedNote[]>([]);
  const [justSaved, setJustSaved] = useState(false);

  // Installable app: the service worker is registered from here only.
  useEffect(() => {
    if (swRegistered || !('serviceWorker' in navigator)) return;
    swRegistered = true;
    registerSW({ immediate: true });
  }, []);

  // Projects: cached list first, then fresh when online.
  useEffect(() => {
    if (!online || !session) return;
    fetchFieldProjects(session.user.id)
      .then((p) => { setProjects(p); setProjectsErr(null); })
      .catch((e: unknown) => setProjectsErr(e instanceof Error ? e.message : String(e)));
  }, [online, session]);

  // Queue: follow changes, send on open / when signal returns / on return to the app / every minute.
  useEffect(() => {
    const refresh = () => { void listQueue().then(setQueue).catch(() => setQueue([])); };
    refresh();
    const off = onQueueChange(refresh);
    void processQueue({ retryFailed: true });
    const kick = () => { void processQueue(); };
    const vis = () => { if (document.visibilityState === 'visible') void processQueue({ retryFailed: true }); };
    window.addEventListener('online', kick);
    document.addEventListener('visibilitychange', vis);
    const t = setInterval(kick, 60_000);
    return () => { off(); window.removeEventListener('online', kick); document.removeEventListener('visibilitychange', vis); clearInterval(t); };
  }, []);

  const project = useMemo(() => projects.find((p) => p.id === projectId) ?? null, [projects, projectId]);
  const waiting = queue.length;

  const choose = (p: FieldProject) => { rememberProject(p.id); setProjectId(p.id); setView('home'); };

  return (
    <div className="min-h-[100dvh] flex flex-col bg-surface text-fg">
      <header className="bg-navy text-white px-4 pb-3" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center gap-2">
          {view !== 'home' ? (
            <button type="button" onClick={() => setView('home')} className="-ml-1 p-1 rounded-lg" aria-label="Back">
              <ChevronLeft size={22} />
            </button>
          ) : null}
          <h1 className="text-lg font-semibold m-0 flex-1">
            {view === 'pick' ? 'Choose a project' : view === 'compose' ? 'New note' : 'Field Notes'}
          </h1>
          <span
            className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full ${online ? 'bg-white/15' : 'bg-orange text-white'}`}
            title={online ? 'Online' : 'No signal: notes wait on this phone'}
          >
            {online ? <Wifi size={12} /> : <WifiOff size={12} />}
            {online ? (waiting ? `${waiting} sending` : 'Online') : waiting ? `Offline · ${waiting} waiting` : 'Offline'}
          </span>
        </div>
        {view === 'compose' && project && <div className="text-xs text-white/75 mt-1 truncate">{projectLabel(project)}</div>}
      </header>

      {view === 'pick' && <ProjectPicker projects={projects} error={projectsErr} online={online} currentId={projectId} onPick={choose} />}

      {view === 'compose' && project && (
        <FieldComposer
          project={project}
          onDone={(saved) => { setView('home'); setJustSaved(saved); }}
        />
      )}

      {view === 'home' && (
        <main className="flex-1 px-4 py-4 space-y-4" style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}>
          <button
            type="button"
            onClick={() => setView('pick')}
            className="w-full text-left bg-surface-2 border border-border rounded-2xl px-4 py-3 flex items-center gap-3"
          >
            <div className="flex-1 min-w-0">
              <div className="text-[11px] uppercase tracking-wide text-fg-3 font-semibold">Project</div>
              {project ? (
                <>
                  <div className="text-base font-semibold truncate">{project.name}</div>
                  <div className="text-xs text-fg-2 truncate">{[project.number, project.client].filter(Boolean).join(' · ')}</div>
                </>
              ) : (
                <div className="text-base text-fg-2">{projects.length ? 'Choose a project' : online ? 'Loading projects…' : 'Connect once to load your projects'}</div>
              )}
            </div>
            <ChevronRight size={18} className="text-fg-3" />
          </button>

          <button
            type="button"
            disabled={!project}
            onClick={() => { setJustSaved(false); setView('compose'); }}
            className="w-full inline-flex items-center justify-center gap-2 py-4 rounded-2xl bg-navy text-white text-lg font-semibold shadow-sm disabled:opacity-40"
          >
            <Plus size={22} /> New note
          </button>

          {justSaved && (
            <p className="text-sm text-fg-2 m-0 text-center">
              Saved. {online ? 'Sending now; Claude files it into the wiki.' : "It'll send when you have signal (open the app again then)."}
            </p>
          )}

          {queue.length > 0 && <QueueList queue={queue} />}

          {project && <RecentNotes projectId={project.id} online={online} refreshKey={queue.length} userName={user?.fullName ?? null} />}

          <div className="pt-2 text-center text-xs text-fg-3 space-y-1">
            {project && online && <div><Link to={`/projects/${project.id}/wiki`} className="text-accent underline">Open this project's wiki</Link></div>}
            <div><Link to="/" className="underline">Open full Project Tools</Link></div>
          </div>
        </main>
      )}
    </div>
  );
}

function ProjectPicker({ projects, error, online, currentId, onPick }: {
  projects: FieldProject[]; error: string | null; online: boolean; currentId: string | null; onPick: (p: FieldProject) => void;
}) {
  const [q, setQ] = useState('');
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? projects.filter((p) => `${p.name} ${p.number} ${p.client}`.toLowerCase().includes(s)) : projects;
  }, [projects, q]);
  const mine = filtered.filter((p) => p.mine);
  const others = filtered.filter((p) => !p.mine);
  const row = (p: FieldProject) => (
    <li key={p.id}>
      <button type="button" onClick={() => onPick(p)} className="w-full text-left px-4 py-3 flex items-center gap-2 active:bg-surface">
        <div className="flex-1 min-w-0">
          <div className={`text-base truncate ${p.id === currentId ? 'font-semibold text-accent' : 'font-medium'}`}>{p.name}</div>
          <div className="text-xs text-fg-3 truncate">{[p.number, p.client].filter(Boolean).join(' · ') || ' '}</div>
        </div>
        {p.mine && <Star size={14} className="text-orange flex-shrink-0" />}
      </button>
    </li>
  );
  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="px-4 py-3 border-b border-border bg-surface-2">
        <label className="flex items-center gap-2 border border-border rounded-xl px-3 py-2 bg-surface">
          <Search size={16} className="text-fg-3" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search projects" autoFocus
            className="flex-1 min-w-0 bg-transparent outline-none text-base" aria-label="Search projects" />
        </label>
        {error && <p className="text-xs text-red-700 mt-2 mb-0">{error}</p>}
        {!online && <p className="text-xs text-fg-3 mt-2 mb-0">Offline: showing the list from the last time you had signal.</p>}
      </div>
      <div className="flex-1 overflow-y-auto">
        {mine.length > 0 && (
          <>
            <div className="px-4 pt-3 pb-1 text-[11px] uppercase tracking-wide font-semibold text-fg-3">Your projects</div>
            <ul className="m-0 p-0 list-none bg-surface-2 divide-y divide-border-soft">{mine.map(row)}</ul>
          </>
        )}
        {others.length > 0 && (
          <>
            <div className="px-4 pt-3 pb-1 text-[11px] uppercase tracking-wide font-semibold text-fg-3">All projects</div>
            <ul className="m-0 p-0 list-none bg-surface-2 divide-y divide-border-soft">{others.slice(0, 200).map(row)}</ul>
          </>
        )}
        {filtered.length === 0 && <p className="p-4 text-sm text-fg-3 m-0">No projects match.</p>}
      </div>
    </div>
  );
}

function QueueList({ queue }: { queue: QueuedNote[] }) {
  return (
    <section className="bg-surface-2 border border-border rounded-2xl">
      <div className="px-4 pt-3 pb-1 text-[11px] uppercase tracking-wide font-semibold text-fg-3 flex items-center gap-1">
        <CloudUpload size={12} /> On this phone, not sent yet
      </div>
      <ul className="m-0 p-0 list-none divide-y divide-border-soft">
        {queue.map((q) => {
          const Icon = KIND_ICON[q.input.kind];
          const title = q.input.title.trim() || q.input.bodyMd.split('\n').map((l) => l.replace(/^[#>*\-\s[\]x]+/i, '').trim()).find(Boolean) || 'Untitled note';
          return (
            <li key={q.id} className="px-4 py-3">
              <div className="flex items-start gap-2">
                <Icon size={15} className="text-fg-3 mt-0.5 flex-shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold truncate">{title}</div>
                  <div className="text-xs text-fg-3 truncate">{q.projectLabel}{q.photos.length ? ` · ${q.photos.length} photo${q.photos.length === 1 ? '' : 's'}` : ''}</div>
                  <div className={`text-xs mt-1 inline-flex items-center gap-1 ${q.status === 'failed' ? 'text-red-700' : 'text-fg-2'}`}>
                    {q.status === 'sending' ? <Loader2 size={12} className="animate-spin" /> : q.status === 'failed' ? <AlertTriangle size={12} /> : <WifiOff size={12} />}
                    {q.detail ?? (q.status === 'waiting' ? 'Waiting to send' : '')}
                  </div>
                  {q.status === 'failed' && (
                    <div className="flex gap-3 mt-2">
                      <button type="button" onClick={() => void processQueue({ retryFailed: true })} className="text-xs font-medium text-accent inline-flex items-center gap-1">
                        <RotateCcw size={12} /> Retry
                      </button>
                      {q.filingDone ? (
                        <button type="button" onClick={() => { if (window.confirm('Skip saving the full-size photos to SharePoint? The note and its photos stay in the wiki.')) void skipOriginals(q.id); }}
                          className="text-xs font-medium text-fg-2">Skip SharePoint copies</button>
                      ) : !q.noteId ? (
                        <button type="button" onClick={() => { if (window.confirm('Delete this note from the phone? It never reached the server.')) void discardQueued(q.id); }}
                          className="text-xs font-medium text-red-700 inline-flex items-center gap-1"><Trash2 size={12} /> Delete</button>
                      ) : null}
                    </div>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function RecentNotes({ projectId, online, refreshKey, userName }: { projectId: string; online: boolean; refreshKey: number; userName: string | null }) {
  const [notes, setNotes] = useState<ProjectNote[] | null>(null);
  const [filings, setFilings] = useState<NoteFiling[]>([]);
  const [photos, setPhotos] = useState<NotePhoto[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    fetchProjectNotes(projectId, 15)
      .then(async (all) => {
        const ids = all.filter((n) => n.bodyMd !== null).map((n) => n.id);
        const [f, p] = await Promise.all([fetchFilings(ids), fetchNotePhotos(ids)]);
        setNotes(all); setFilings(f); setPhotos(p); setErr(null);
      })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  }, [projectId]);

  useEffect(() => { if (online) load(); }, [online, load, refreshKey]);
  // While a note is filing, check back every few seconds.
  useEffect(() => {
    if (!online || !notes?.some((n) => n.filingStatus === 'pending')) return;
    const t = setTimeout(load, 5000);
    return () => clearTimeout(t);
  }, [online, notes, load]);

  if (!online && !notes) return <p className="text-sm text-fg-3 text-center m-0">Recent notes show when you have signal.</p>;

  return (
    <section>
      <div className="px-1 pb-1 text-[11px] uppercase tracking-wide font-semibold text-fg-3">Recent notes on this project</div>
      {err && <p className="text-xs text-red-700 m-0 px-1">{err}</p>}
      {notes === null ? (
        <div className="py-6 flex justify-center text-fg-3"><Loader2 className="animate-spin" size={18} /></div>
      ) : notes.length === 0 ? (
        <p className="text-sm text-fg-3 m-0 px-1">No notes yet{userName ? `, ${userName.split(' ')[0]}` : ''}.</p>
      ) : (
        <ul className="m-0 p-0 list-none bg-surface-2 border border-border rounded-2xl divide-y divide-border-soft">
          {notes.map((n) => {
            const mineFilings = filings.filter((f) => f.noteId === n.id);
            const notePhotos = photos.filter((p) => p.noteId === n.id);
            const Icon = KIND_ICON[n.kind];
            const counts = filingCounts(mineFilings);
            const isOpen = open === n.id;
            return (
              <li key={n.id}>
                <button type="button" onClick={() => setOpen(isOpen ? null : n.id)} className="w-full text-left px-4 py-3">
                  <div className="flex items-start gap-2">
                    <span className="text-xs font-mono text-fg-3 w-11 flex-shrink-0 pt-0.5">{noteDay(n.notedAt)}</span>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-semibold flex items-center gap-1.5">
                        {n.bodyMd !== null && <Icon size={13} className="text-fg-3 flex-shrink-0" />}
                        <span className="truncate">{n.title || n.text}</span>
                      </div>
                      {n.title && n.filingStatus === 'filed' && <div className="text-xs text-fg-2 mt-0.5 line-clamp-2">{n.text}</div>}
                      <div className="text-[11px] text-fg-3 mt-1 flex items-center gap-1.5 flex-wrap">
                        {n.filingStatus === 'pending' ? (
                          <span className="inline-flex items-center gap-1 text-accent"><Loader2 size={11} className="animate-spin" /> Claude is filing…</span>
                        ) : n.filingStatus === 'filed' ? (
                          <span className="inline-flex items-center gap-1"><Sparkles size={10} className="text-accent" /> {counts || 'Filed'}</span>
                        ) : n.filingStatus === 'failed' ? (
                          <span className="inline-flex items-center gap-1 text-red-700"><AlertTriangle size={11} /> Filing failed (retry in the wiki)</span>
                        ) : n.bodyMd !== null ? (
                          <span>Not filed</span>
                        ) : (
                          <span>{n.notedByName}</span>
                        )}
                        {notePhotos.length > 0 && <span className="inline-flex items-center gap-0.5">· <ImageIcon size={10} /> {notePhotos.length}</span>}
                      </div>
                    </div>
                  </div>
                </button>
                {isOpen && (
                  <div className="px-4 pb-4 space-y-3">
                    {notePhotos.length > 0 && (
                      <div className="grid grid-cols-4 gap-2">
                        {notePhotos.map((p) => (
                          <a key={p.id} href={p.sharepointUrl ?? p.thumbUrl ?? '#'} target="_blank" rel="noreferrer"
                            className="aspect-square rounded-lg overflow-hidden bg-surface border border-border block">
                            {p.thumbUrl && <img src={p.thumbUrl} alt={p.filename ?? ''} className="w-full h-full object-cover" />}
                          </a>
                        ))}
                      </div>
                    )}
                    {n.bodyMd !== null && (
                      <div className="rounded-xl border border-border-soft bg-surface px-3 py-2.5">
                        <NoteBody markdown={n.bodyMd} />
                      </div>
                    )}
                    {mineFilings.length > 0 && (
                      <ul className="m-0 p-0 list-none space-y-1">
                        {mineFilings.map((f) => (
                          <li key={f.id} className={`text-xs ${f.status === 'undone' ? 'text-fg-3 line-through' : 'text-fg-2'}`}>{f.summary}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
