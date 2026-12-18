// My Day on the phone (/field/my-day): tick tasks off, snooze or dismiss them, add a
// quick task, and Log or Hide read-me lines, with or without signal. Triage rules,
// the reviewed log and project links stay on the web page. Data: lib/fieldMyDay.ts.
import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import {
  Check, Plus, Clock, X, ExternalLink, Bookmark, BookmarkCheck, EyeOff, Undo2, ChevronDown, Loader2, Sparkles,
} from 'lucide-react';
import { useFieldMyDay } from '../../lib/fieldMyDay';
import { FieldHeader, FieldCard, FieldEyebrow, OnlinePill } from '../../components/field/FieldShell';
import { useFieldUser, useOnline } from '../../lib/fieldUser';
import { formatDue, URGENCY_STYLE } from '../../components/worklist/format';
import { KIND_LABEL, URGENCY_LABEL, type ReadMeItem, type Urgency, type WorkItem, type WorkItemKind } from '../../components/worklist/types';

type KindFilter = 'all' | Exclude<WorkItemKind, 'question'>;

function shortDate(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function FieldMyDay() {
  const online = useOnline();
  const { userId, isAdmin } = useFieldUser();
  const md = useFieldMyDay(userId, online);
  const [filter, setFilter] = useState<KindFilter>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ id: string; text: string } | null>(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  if (!isAdmin) return <Navigate to="/field" replace />;

  const tasks = md.items.filter((i) => i.kind !== 'question');
  const questions = md.items.filter((i) => i.kind === 'question' && i.status === 'open');
  const open = tasks.filter((i) => i.status === 'open');
  const done = tasks.filter((i) => i.status === 'done');
  const later = tasks.filter((i) => i.status === 'snoozed' || i.status === 'dismissed');
  const visible = filter === 'all' ? open : open.filter((i) => i.kind === filter);
  const byUrgency: Record<Urgency, WorkItem[]> = { 1: [], 2: [], 3: [], 4: [] };
  for (const i of visible) byUrgency[i.urgency].push(i);
  const count = (k: KindFilter) => (k === 'all' ? open.length : open.filter((i) => i.kind === k).length);

  const close = (item: WorkItem, status: 'done' | 'snoozed' | 'dismissed') => {
    md.setStatus(item.id, status);
    setOpenId(null);
    setToast({ id: item.id, text: status === 'done' ? 'Done' : status === 'snoozed' ? 'Snoozed until tomorrow' : 'Dismissed' });
  };

  return (
    <>
      <FieldHeader eyebrow="My Day" title={shortDate(md.today)} back="/field" right={<OnlinePill online={online} waiting={md.waiting} />} />

      <main className="flex-1 px-4 py-4 space-y-4" style={{ paddingBottom: 'max(5rem, calc(env(safe-area-inset-bottom) + 4rem))' }}>
        {md.error && (
          <div role="alert" className="flex items-start justify-between gap-3 bg-status-danger-bg border border-red-200 rounded-xl px-3 py-2.5 text-sm text-status-danger-fg">
            <span>{md.error}</span>
            <button type="button" onClick={md.dismissError} aria-label="Dismiss" className="flex-shrink-0"><X size={15} /></button>
          </div>
        )}
        {!online && md.savedAt && (
          <p className="text-xs text-fg-3 m-0">
            Offline: the list from {new Date(md.savedAt).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}. Changes wait on this phone and send when you have signal.
          </p>
        )}
        {md.stale && md.briefing && (
          <div className="bg-status-warn-bg border border-yellow-300/60 rounded-xl px-3 py-2.5 text-sm text-status-warn-fg">
            Today's briefing hasn't run yet. Showing open items, with the read-me from {shortDate(md.briefing.date)}.
          </div>
        )}

        {md.loading ? (
          <div className="py-10 flex justify-center text-fg-3"><Loader2 className="animate-spin" size={20} /></div>
        ) : !md.savedAt && !online ? (
          <p className="text-sm text-fg-3 text-center py-8 m-0">Connect once to load your list.</p>
        ) : (
          <>
            {/* Urgency summary */}
            <div className="grid grid-cols-4 gap-2">
              {([1, 2, 3, 4] as Urgency[]).map((u) => (
                <div key={u} className="bg-surface-2 border border-border rounded-xl px-2 py-2 shadow-sm text-center">
                  <div className="text-xl font-bold text-accent tabular-nums leading-tight">{open.filter((i) => i.urgency === u).length}</div>
                  <div className={`inline-block mt-1 text-[10px] font-semibold rounded-full px-1.5 py-0.5 ${URGENCY_STYLE[u]}`}>{URGENCY_LABEL[u]}</div>
                </div>
              ))}
            </div>

            <AddTask onAdd={md.addTask} />

            <div className="flex gap-1.5 overflow-x-auto -mx-1 px-1">
              {(['all', 'respond', 'do', 'decide'] as KindFilter[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setFilter(k)}
                  className={`text-xs font-semibold px-3 py-1.5 rounded-full border whitespace-nowrap ${filter === k ? 'bg-navy text-white border-navy' : 'bg-surface-2 text-fg-2 border-border'}`}
                >
                  {k === 'all' ? 'All' : KIND_LABEL[k]} <span className="opacity-60">{count(k)}</span>
                </button>
              ))}
            </div>

            {([1, 2, 3, 4] as Urgency[]).map((u) => byUrgency[u].length === 0 ? null : (
              <div key={u}>
                <FieldEyebrow>{URGENCY_LABEL[u]} · {byUrgency[u].length}</FieldEyebrow>
                <FieldCard>
                  <ul className="m-0 p-0 list-none divide-y divide-border-soft">
                    {byUrgency[u].map((i) => (
                      <TaskRow
                        key={i.id}
                        item={i}
                        today={md.today}
                        open={openId === i.id}
                        onToggle={() => setOpenId(openId === i.id ? null : i.id)}
                        onClose={(s) => close(i, s)}
                      />
                    ))}
                  </ul>
                </FieldCard>
              </div>
            ))}
            {visible.length === 0 && <p className="text-sm text-fg-2 text-center py-4 m-0">Nothing here. Nice.</p>}

            {questions.length > 0 && (
              <p className="text-xs text-fg-3 m-0 inline-flex items-center gap-1.5">
                <Sparkles size={12} className="text-violet-600" /> Claude has {questions.length} question{questions.length === 1 ? '' : 's'} for you on the web page.
              </p>
            )}

            {(done.length > 0 || later.length > 0) && (
              <details className="group">
                <summary className="list-none cursor-pointer text-xs text-fg-3 px-1 inline-flex items-center gap-1">
                  <ChevronDown size={13} className="group-open:rotate-180 transition-transform" />
                  {done.length} done today · {later.length} snoozed or dismissed
                </summary>
                <FieldCard className="mt-2">
                  <ul className="m-0 p-0 list-none divide-y divide-border-soft">
                    {[...done, ...later].map((i) => (
                      <li key={i.id} className="flex items-center gap-3 px-4 py-2.5">
                        <span className={`flex-1 min-w-0 text-sm truncate ${i.status === 'done' ? 'line-through text-fg-3' : 'text-fg-2'}`}>{i.title}</span>
                        <span className="text-[11px] text-fg-3 flex-shrink-0">{i.status === 'done' ? 'Done' : i.status === 'snoozed' ? 'Snoozed' : 'Dismissed'}</span>
                        <button type="button" onClick={() => md.setStatus(i.id, 'open')} className="text-xs font-semibold text-accent flex-shrink-0">Undo</button>
                      </li>
                    ))}
                  </ul>
                </FieldCard>
              </details>
            )}

            {md.briefing && md.briefing.readMe.length > 0 && (
              <ReadMe lines={md.briefing.readMe} stateOf={md.readMeState} onSet={md.setReadMe} />
            )}
          </>
        )}

        <div className="pt-2 text-center text-xs text-fg-3">
          <Link to="/my-day" className="underline">Open My Day in full Project Tools</Link>
        </div>
      </main>

      {toast && (
        <div
          className="fixed inset-x-4 z-20 flex items-center justify-between gap-3 bg-navy text-white rounded-xl px-4 py-3 shadow-lg"
          style={{ bottom: 'max(1rem, env(safe-area-inset-bottom))' }}
          role="status"
        >
          <span className="text-sm font-medium">{toast.text}</span>
          <button
            type="button"
            onClick={() => { md.setStatus(toast.id, 'open'); setToast(null); }}
            className="inline-flex items-center gap-1 text-sm font-semibold text-orange"
          >
            <Undo2 size={14} /> Undo
          </button>
        </div>
      )}
    </>
  );
}

function TaskRow({ item: i, today, open, onToggle, onClose }: {
  item: WorkItem; today: string; open: boolean; onToggle: () => void; onClose: (s: 'done' | 'snoozed' | 'dismissed') => void;
}) {
  const due = i.due ? formatDue(i.due, today) : null;
  const pending = i.id.startsWith('tmp-');
  return (
    <li>
      <div className="flex items-start gap-3 px-4 py-3">
        <button
          type="button"
          onClick={() => onClose('done')}
          className="mt-0.5 w-6 h-6 rounded-full border-2 border-border flex-shrink-0 inline-flex items-center justify-center text-transparent active:border-status-success-fg active:text-status-success-fg"
          aria-label={`Mark done: ${i.title}`}
        >
          <Check size={14} strokeWidth={3} />
        </button>
        <button type="button" onClick={onToggle} className="flex-1 min-w-0 text-left" aria-expanded={open}>
          <div className={`text-[15px] font-medium text-fg ${open ? '' : 'line-clamp-2'}`}>{i.title}</div>
          <div className="mt-1 flex items-center gap-1.5 flex-wrap text-[11px] text-fg-3">
            <span className="font-semibold text-fg-2">{KIND_LABEL[i.kind]}</span>
            {i.from && i.from !== 'manual' && <span className="truncate max-w-[12rem]">· {i.from}</span>}
            {due && <span className={due.overdue ? 'text-status-danger-fg font-semibold' : ''}>· {due.label}</span>}
            {i.carriedDays >= 3 && <span className="text-status-warn-fg">· {i.carriedDays + 1} days on the list</span>}
            {pending && <span className="text-orange-dark">· not sent yet</span>}
          </div>
        </button>
      </div>
      {open && (
        <div className="pr-4 pb-3 pl-[3.25rem] space-y-2.5">
          {i.summary && <p className="text-sm text-fg-2 m-0 whitespace-pre-wrap">{i.summary}</p>}
          {i.urgencyReason && <p className="text-xs text-fg-3 m-0">{i.urgencyReason}</p>}
          <div className="flex gap-2 flex-wrap">
            {i.link && /^https?:\/\//i.test(i.link) && (
              <a href={i.link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold px-3 py-2 rounded-lg border border-border bg-surface-2 text-accent">
                <ExternalLink size={13} /> Open
              </a>
            )}
            <button type="button" onClick={() => onClose('snoozed')} className="inline-flex items-center gap-1 text-xs font-semibold px-3 py-2 rounded-lg border border-border bg-surface-2 text-fg-2">
              <Clock size={13} /> Tomorrow
            </button>
            <button type="button" onClick={() => onClose('dismissed')} className="inline-flex items-center gap-1 text-xs font-semibold px-3 py-2 rounded-lg border border-border bg-surface-2 text-fg-2">
              <X size={13} /> Dismiss
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

function AddTask({ onAdd }: { onAdd: (title: string, due: string | null) => void }) {
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    onAdd(title.trim(), due || null);
    setTitle('');
    setDue('');
  };
  return (
    <form onSubmit={submit} className="bg-surface-2 border border-border rounded-xl shadow-sm px-3 py-2 flex items-center gap-2">
      <Plus size={18} className="text-fg-3 flex-shrink-0" />
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Add a task"
        aria-label="New task"
        enterKeyHint="done"
        className="flex-1 min-w-0 text-base bg-transparent outline-none placeholder:text-fg-3"
      />
      <input
        type="date"
        value={due}
        onChange={(e) => setDue(e.target.value)}
        aria-label="Due date"
        className="w-[7.5rem] text-xs text-fg-2 bg-transparent border border-border rounded-md px-1.5 py-1.5"
      />
      <button type="submit" disabled={!title.trim()} className="text-sm font-semibold px-3 py-1.5 rounded-lg bg-navy text-white disabled:opacity-40">
        Add
      </button>
    </form>
  );
}

function ReadMe({ lines, stateOf, onSet }: {
  lines: ReadMeItem[]; stateOf: (l: ReadMeItem) => 'logged' | 'hidden' | undefined; onSet: (l: ReadMeItem, s: 'logged' | 'hidden' | null) => void;
}) {
  const shown = lines.filter((l) => stateOf(l) !== 'hidden');
  const hidden = lines.filter((l) => stateOf(l) === 'hidden');
  return (
    <div>
      <FieldEyebrow>Read me · {shown.length}</FieldEyebrow>
      <FieldCard>
        <ul className="m-0 p-0 list-none divide-y divide-border-soft">
          {shown.map((l) => {
            const logged = stateOf(l) === 'logged';
            const link = l.link && /^https?:\/\//i.test(l.link) ? l.link : null;
            return (
              <li key={l.id} className="flex items-start gap-2 px-4 py-3">
                <div className="flex-1 min-w-0">
                  {link ? (
                    <a href={link} target="_blank" rel="noreferrer" className="text-sm text-fg">{l.text}</a>
                  ) : (
                    <span className="text-sm text-fg">{l.text}</span>
                  )}
                  {logged && (
                    <div className="mt-1 text-[11px] text-status-success-fg inline-flex items-center gap-1">
                      <BookmarkCheck size={11} /> Logged{l.projectId ? ' to the project' : ' to your second brain'}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onSet(l, logged ? null : 'logged')}
                  className={`p-2 -m-1 rounded-lg ${logged ? 'text-status-success-fg' : 'text-fg-3'}`}
                  aria-label={logged ? 'Undo log' : 'Log to second brain'}
                >
                  {logged ? <BookmarkCheck size={18} /> : <Bookmark size={18} />}
                </button>
                <button type="button" onClick={() => onSet(l, 'hidden')} className="p-2 -m-1 rounded-lg text-fg-3" aria-label="Hide">
                  <EyeOff size={18} />
                </button>
              </li>
            );
          })}
          {shown.length === 0 && <li className="px-4 py-3 text-sm text-fg-3">All read.</li>}
        </ul>
        {hidden.length > 0 && (
          <details className="border-t border-border-soft">
            <summary className="px-4 py-2.5 text-xs text-fg-3 cursor-pointer">{hidden.length} hidden</summary>
            <ul className="m-0 p-0 list-none">
              {hidden.map((l) => (
                <li key={l.id} className="flex items-center gap-3 px-4 py-2 text-xs text-fg-3">
                  <span className="flex-1 min-w-0 truncate">{l.text}</span>
                  <button type="button" onClick={() => onSet(l, null)} className="font-semibold text-accent">Show</button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </FieldCard>
    </div>
  );
}
