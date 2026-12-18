// Field Notes (/field/notes): the phone app for logging project notes and photos on
// site (Wiki Notes phase 2, Product Spec/wiki-notes-spec.md §9). One of the apps in the
// Instrata phone app (/field). Works with no signal: notes wait in the phone's queue and
// FieldLayout sends them when signal returns; Claude files each note into the wiki.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ChevronRight, Loader2, Plus, Search, Sparkles, WifiOff, AlertTriangle, RotateCcw, Trash2, Image as ImageIcon, CloudUpload, Star, X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { FieldComposer } from '../components/field/FieldComposer';
import { FieldCard, FieldEyebrow, FieldHeader, OnlinePill } from '../components/field/FieldShell';
import { useFieldUser, useOnline } from '../lib/fieldUser';
import { KIND_ICON } from '../components/wiki/noteKindIcons';
import { NoteBody } from '../components/wiki/NoteEditor';
import { cachedProjects, fetchFieldProjects, projectLabel, lastProjectId, rememberProject, type FieldProject } from '../lib/fieldProjects';
import { listQueue, onQueueChange, processQueue, discardQueued, skipOriginals, type QueuedNote } from '../lib/fieldQueue';
import { fetchProjectNotes, fetchFilings, filingCounts, noteDay, type ProjectNote, type NoteFiling } from '../lib/projectNotes';
import { fetchNotePhotos, type NotePhoto } from '../lib/notePhotos';

type View = 'home' | 'pick' | 'compose';

export function FieldPage() {
  const { session } = useAuth();
  const { firstName } = useFieldUser();
  const online = useOnline();
  const [view, setView] = useState<View>('home');
  const [projects, setProjects] = useState<FieldProject[]>(() => cachedProjects());
  const [projectsErr, setProjectsErr] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(() => lastProjectId());
  const [queue, setQueue] = useState<QueuedNote[]>([]);
  const [justSaved, setJustSaved] = useState(false);

  // Projects: cached list first, then fresh when online.
  useEffect(() => {
    if (!online || !session) return;
    fetchFieldProjects(session.user.id)
      .then((p) => { setProjects(p); setProjectsErr(null); })
      .catch((e: unknown) => setProjectsErr(e instanceof Error ? e.message : String(e)));
  }, [online, session]);

  // Queue: follow changes (FieldLayout does the sending).
  useEffect(() => {
    const refresh = () => { void listQueue().then(setQueue).catch(() => setQueue([])); };
    refresh();
    return onQueueChange(refresh);
  }, []);

  const project = useMemo(() => projects.find((p) => p.id === projectId) ?? null, [projects, projectId]);
  const waiting = queue.length;

  const choose = (p: FieldProject) => { rememberProject(p.id); setProjectId(p.id); setView('home'); };

  return (
    <>
      <FieldHeader
        eyebrow={view === 'home' ? 'Instrata' : 'Field Notes'}
        title={view === 'pick' ? 'Choose a project' : view === 'compose' ? 'New note' : 'Field Notes'}
        back={view === 'home' ? '/field' : () => setView('home')}
        right={<OnlinePill online={online} waiting={waiting} />}
      >
        {view === 'compose' && project && <div className="text-xs text-white/75 mt-1 truncate">{projectLabel(project)}</div>}
      </FieldHeader>

      {view === 'pick' && <ProjectPicker projects={projects} error={projectsErr} online={online} currentId={projectId} onPick={choose} />}

      {view === 'compose' && project && (
        <FieldComposer
          project={project}
          onDone={(saved) => { setView('home'); setJustSaved(saved); }}
        />
      )}

      {view === 'home' && (
        <main className="flex-1 px-4 py-4 space-y-5" style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}>
          <div>
            <FieldEyebrow>Project</FieldEyebrow>
            <button
              type="button"
              onClick={() => setView('pick')}
              className="w-full text-left bg-surface-2 border border-border rounded-xl shadow-sm px-4 py-3.5 flex items-center gap-3 active:bg-surface"
            >
              <span className="w-1 self-stretch rounded-full bg-orange flex-shrink-0" aria-hidden />
              <div className="flex-1 min-w-0">
                {project ? (
                  <>
                    <div className="text-base font-semibold text-accent truncate">{project.name}</div>
                    <div className="text-xs text-fg-2 truncate">{[project.number, project.client].filter(Boolean).join(' · ')}</div>
                  </>
                ) : (
                  <div className="text-base text-fg-2">{projects.length ? 'Choose a project' : online ? 'Loading projects…' : 'Connect once to load your projects'}</div>
                )}
              </div>
              <span className="text-xs font-semibold text-accent flex-shrink-0">Change</span>
              <ChevronRight size={18} className="text-fg-3 -ml-1" />
            </button>
          </div>

          <button
            type="button"
            disabled={!project}
            onClick={() => { setJustSaved(false); setView('compose'); }}
            className="w-full inline-flex items-center justify-center gap-2 py-3.5 rounded-xl bg-navy text-white text-base font-semibold shadow-sm active:bg-navy-dark disabled:opacity-40"
          >
            <Plus size={20} /> New note
          </button>

          {justSaved && (
            <p className="text-sm text-fg-2 m-0 text-center">
              Saved. {online ? 'Sending now; Claude files it into the wiki.' : "It'll send when you have signal (open the app again then)."}
            </p>
          )}

          {queue.length > 0 && <QueueList queue={queue} />}

          {project && <RecentNotes projectId={project.id} online={online} refreshKey={queue.length} firstName={firstName} />}

          <div className="pt-2 text-center text-xs text-fg-3 space-y-1">
            {project && online && <div><Link to={`/projects/${project.id}/wiki`} className="text-accent underline">Open this project's wiki</Link></div>}
          </div>
        </main>
      )}
    </>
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
  const row = (p: FieldProject) => {
    const current = p.id === currentId;
    return (
      <li key={p.id}>
        <button type="button" onClick={() => onPick(p)} className={`w-full text-left px-4 py-3 flex items-center gap-3 active:bg-surface ${current ? 'bg-orange/5' : ''}`}>
          {p.mine
            ? <Star size={15} className="text-orange fill-orange flex-shrink-0" aria-label="Your project" />
            : <span className="w-[15px] flex-shrink-0" aria-hidden />}
          <div className="flex-1 min-w-0">
            <div className={`text-[15px] truncate ${current ? 'font-semibold text-accent' : 'font-medium text-fg'}`}>{p.name}</div>
            <div className="text-xs text-fg-3 truncate">{[p.number, p.client].filter(Boolean).join(' · ') || ' '}</div>
          </div>
          {current && <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-orange flex-shrink-0">Current</span>}
        </button>
      </li>
    );
  };
  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="px-4 pb-3 bg-navy">
        <label className="flex items-center gap-2 rounded-lg px-3 py-2 bg-white text-fg focus-within:ring-[3px] focus-within:ring-orange/30">
          <Search size={16} className="text-fg-3 flex-shrink-0" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, number or client" autoFocus enterKeyHint="search"
            className="flex-1 min-w-0 bg-transparent outline-none text-base placeholder:text-fg-3" aria-label="Search projects" />
          {q && <button type="button" onClick={() => setQ('')} className="text-fg-3 p-0.5" aria-label="Clear search"><X size={16} /></button>}
        </label>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
        {error && <p className="text-xs text-status-danger-fg m-0">{error}</p>}
        {!online && <p className="text-xs text-fg-3 m-0">Offline: showing the list from the last time you had signal.</p>}
        {mine.length > 0 && (
          <div>
            <FieldEyebrow>Your projects · {mine.length}</FieldEyebrow>
            <FieldCard><ul className="m-0 p-0 list-none divide-y divide-border-soft">{mine.map(row)}</ul></FieldCard>
          </div>
        )}
        {others.length > 0 && (
          <div>
            <FieldEyebrow>All projects{others.length > 200 ? ' · first 200, search to narrow' : ''}</FieldEyebrow>
            <FieldCard><ul className="m-0 p-0 list-none divide-y divide-border-soft">{others.slice(0, 200).map(row)}</ul></FieldCard>
          </div>
        )}
        {filtered.length === 0 && <p className="text-sm text-fg-3 text-center py-6 m-0">No projects match.</p>}
      </div>
    </div>
  );
}

function QueueList({ queue }: { queue: QueuedNote[] }) {
  return (
    <div>
      <FieldEyebrow className="flex items-center gap-1"><CloudUpload size={12} /> On this phone, not sent yet</FieldEyebrow>
      <FieldCard>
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
                  <div className={`text-xs mt-1 inline-flex items-center gap-1 ${q.status === 'failed' ? 'text-status-danger-fg' : 'text-fg-2'}`}>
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
                          className="text-xs font-medium text-status-danger-fg inline-flex items-center gap-1"><Trash2 size={12} /> Delete</button>
                      ) : null}
                    </div>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      </FieldCard>
    </div>
  );
}

function RecentNotes({ projectId, online, refreshKey, firstName }: { projectId: string; online: boolean; refreshKey: number; firstName: string | null }) {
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
      <FieldEyebrow>Recent notes on this project</FieldEyebrow>
      {err && <p className="text-xs text-status-danger-fg m-0 px-1">{err}</p>}
      {notes === null ? (
        <div className="py-6 flex justify-center text-fg-3"><Loader2 className="animate-spin" size={18} /></div>
      ) : notes.length === 0 ? (
        <p className="text-sm text-fg-3 m-0 px-1">No notes yet{firstName ? `, ${firstName}` : ''}.</p>
      ) : (
        <ul className="m-0 p-0 list-none bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden divide-y divide-border-soft">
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
                      <div className="text-sm font-semibold text-fg flex items-center gap-1.5">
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
                          <span className="inline-flex items-center gap-1 text-status-danger-fg"><AlertTriangle size={11} /> Filing failed (retry in the wiki)</span>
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
