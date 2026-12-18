// My Day on the phone (/field/my-day): the same worklist the web page shows, read
// with the web hook's loader, cached on the phone so it opens with no signal, and
// changed through an outbox. A tick, snooze, new task or read-me Log/Hide applies on
// screen at once, waits in localStorage, and sends in order when there is signal
// (FieldLayout calls flushMyDay on open, on reconnect and every minute).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from './supabase';
import { fetchWorklist, toBriefing, toItem, type BriefingRow, type ItemRow } from '../hooks/useWorklist';
import { addDays, easternDate } from '../components/worklist/format';
import type { Briefing, ReadMeItem, ReadMeState, WorkItem, WorkItemStatus } from '../components/worklist/types';

// ── Outbox ──────────────────────────────────────────────────────────────────

type Op =
  | { kind: 'status'; userId: string; id: string; status: WorkItemStatus; snoozedUntil: string | null; at: string }
  | { kind: 'add'; userId: string; tempId: string; title: string; due: string | null; at: string }
  | { kind: 'readme'; userId: string; date: string; line: ReadMeItem; state: ReadMeState | null };

const OUTBOX_KEY = 'field-myday-outbox';
const ERROR_KEY = 'field-myday-error';
const cacheKey = (userId: string) => `field-myday:${userId}`;

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function readOutbox(): Op[] {
  try { return JSON.parse(localStorage.getItem(OUTBOX_KEY) ?? '[]') as Op[]; } catch { return []; }
}
function writeOutbox(ops: Op[]): void {
  try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(ops)); } catch { /* storage full */ }
  notify();
}

/** Changes waiting to send for this user. */
export function pendingMyDay(userId: string | undefined): number {
  return userId ? readOutbox().filter((o) => o.userId === userId).length : 0;
}

export function onMyDayChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function enqueue(op: Op): void {
  let ops = readOutbox();
  // A newer tick on the same task replaces one that hasn't gone yet.
  if (op.kind === 'status') ops = ops.filter((o) => !(o.kind === 'status' && o.id === op.id));
  if (op.kind === 'readme') ops = ops.filter((o) => !(o.kind === 'readme' && o.date === op.date && o.line.id === op.line.id));
  writeOutbox([...ops, op]);
}

/** A network failure (keep the change and try later), not a refusal from the server. */
function isOffline(message: string): boolean {
  return !navigator.onLine || /failed to fetch|network|load failed|timed? ?out/i.test(message);
}

let flushing: Promise<void> | null = null;

/** Send waiting My Day changes in order. Safe to call any time; one run at a time. */
export function flushMyDay(): Promise<void> {
  if (flushing) return flushing;
  flushing = (async () => {
    try {
      if (!navigator.onLine || readOutbox().length === 0) return;
      const { data } = await supabase.auth.getSession();
      const userId = data.session?.user.id;
      if (!userId) return;
      for (;;) {
        const ops = readOutbox();
        const op = ops.find((o) => o.userId === userId);
        if (!op) break;
        const message = await send(op);
        if (message && isOffline(message)) break;
        const now = readOutbox();
        const at = now.findIndex((o) => JSON.stringify(o) === JSON.stringify(op));
        const rest = at < 0 ? now : [...now.slice(0, at), ...now.slice(at + 1)];
        if (message) {
          try { localStorage.setItem(ERROR_KEY, message); } catch { /* ignore */ }
          // A task that never saved can't be ticked either.
          writeOutbox(op.kind === 'add' ? rest.filter((o) => !(o.kind === 'status' && o.id === op.tempId)) : rest);
        } else {
          writeOutbox(rest);
        }
      }
    } finally {
      flushing = null;
      notify();
    }
  })();
  return flushing;
}

/** Runs one change; returns an error message, or null when it saved. */
async function send(op: Op): Promise<string | null> {
  try {
    if (op.kind === 'status') {
      if (op.id.startsWith('tmp-')) return null; // its task never saved; nothing to tick
      const { error } = await supabase.from('worklist_items').update({ status: op.status, snoozed_until: op.snoozedUntil }).eq('id', op.id);
      return error ? `That change didn't save: ${error.message}` : null;
    }
    if (op.kind === 'add') {
      const { data, error } = await supabase
        .from('worklist_items')
        .insert({
          source: 'manual', kind: 'do', title: op.title, from_label: 'manual',
          due: op.due, due_basis: op.due ? 'stated' : 'none', urgency: 3, urgency_reason: 'Added by you',
        })
        .select('id')
        .single();
      if (error) return `"${op.title}" didn't save: ${error.message}`;
      // Ticks on the new task made before it saved now point at the real row.
      const realId = String((data as { id: string }).id);
      writeOutbox(readOutbox().map((o) => (o.kind === 'status' && o.id === op.tempId ? { ...o, id: realId } : o)));
      return null;
    }
    const target = op.line.projectId ? { scope: 'project', projectId: op.line.projectId } : { scope: 'personal' };
    const { error } = await supabase.rpc('set_readme_state', {
      p_date: op.date, p_readme_id: op.line.id, p_state: op.state, p_text: op.line.text.trim(),
      p_source: op.line.source, p_link: op.line.link ?? null,
      p_scope: op.state === 'logged' ? target.scope : null,
      p_project_id: op.state === 'logged' && target.scope === 'project' ? target.projectId ?? null : null,
    });
    return error ? `That read-me change didn't save: ${error.message}` : null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

// ── Cache ───────────────────────────────────────────────────────────────────

interface Snapshot {
  savedAt: string;
  today: string;
  briefings: BriefingRow[];
  rows: ItemRow[];
  /** Read-me states for the latest briefing: readme_id -> state + text snapshot. */
  readMe: { date: string | null; states: Record<string, { state: ReadMeState; text: string }> };
}

function readCache(userId: string | undefined): Snapshot | null {
  if (!userId) return null;
  try { return JSON.parse(localStorage.getItem(cacheKey(userId)) ?? 'null') as Snapshot | null; } catch { return null; }
}

/** Open tasks in the list last loaded on this phone, for the launcher tile. */
export function cachedOpenCount(userId: string | undefined): number | null {
  const snap = readCache(userId);
  return snap ? snap.rows.filter((r) => r.status === 'open' && r.kind !== 'question').length : null;
}

async function fetchSnapshot(userId: string): Promise<Snapshot> {
  const f = await fetchWorklist(userId);
  if (f.error) throw new Error(f.error);
  const date = f.briefings[0]?.briefing_date ?? null;
  const states: Snapshot['readMe']['states'] = {};
  if (date) {
    const { data, error } = await supabase
      .from('worklist_readme_state').select('readme_id, state, readme_text').eq('user_id', userId).eq('briefing_date', date);
    if (!error) {
      for (const r of (data ?? []) as { readme_id: string; state: ReadMeState; readme_text: string }[]) {
        states[r.readme_id] = { state: r.state, text: r.readme_text };
      }
    }
  }
  const snap: Snapshot = { savedAt: new Date().toISOString(), today: f.today, briefings: f.briefings, rows: f.rows, readMe: { date, states } };
  try { localStorage.setItem(cacheKey(userId), JSON.stringify(snap)); } catch { /* storage full: skip the cache */ }
  return snap;
}

// ── Hook ────────────────────────────────────────────────────────────────────

export interface FieldMyDay {
  loading: boolean;
  /** When the list on screen was loaded (it may be from an earlier visit while offline). */
  savedAt: string | null;
  error: string | null;
  dismissError: () => void;
  today: string;
  briefing: Omit<Briefing, 'items' | 'closedSinceLast'> | null;
  /** True when the latest briefing is from an earlier day. */
  stale: boolean;
  items: WorkItem[];
  /** Changes on this phone not sent yet. */
  waiting: number;
  readMeState: (line: ReadMeItem) => ReadMeState | undefined;
  setStatus: (id: string, status: WorkItemStatus) => void;
  addTask: (title: string, due: string | null) => void;
  setReadMe: (line: ReadMeItem, state: ReadMeState | null) => void;
  reload: () => void;
}

export function useFieldMyDay(userId: string | undefined, online: boolean): FieldMyDay {
  const [snap, setSnap] = useState<Snapshot | null>(() => readCache(userId));
  const [loading, setLoading] = useState(() => !readCache(userId));
  const [error, setError] = useState<string | null>(null);
  const [ops, setOps] = useState<Op[]>(() => readOutbox());

  const reload = useCallback(() => {
    if (!userId || !navigator.onLine) return;
    fetchSnapshot(userId)
      .then((s) => { setSnap(s); setError(null); })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [userId]);

  // Load on open and whenever signal returns; refetch after the outbox empties.
  useEffect(() => { if (online) reload(); }, [online, reload]);
  useEffect(() => onMyDayChange(() => {
    const next = readOutbox();
    setOps((prev) => {
      if (prev.length > 0 && next.length === 0 && navigator.onLine) setTimeout(reload, 300);
      return next;
    });
    const err = localStorage.getItem(ERROR_KEY);
    if (err) { setError(err); localStorage.removeItem(ERROR_KEY); }
  }), [reload]);
  useEffect(() => {
    const vis = () => { if (document.visibilityState === 'visible' && navigator.onLine) reload(); };
    document.addEventListener('visibilitychange', vis);
    return () => document.removeEventListener('visibilitychange', vis);
  }, [reload]);

  const mine = useMemo(() => ops.filter((o) => o.userId === userId), [ops, userId]);
  const today = snap?.today && snap.today >= easternDate() ? snap.today : easternDate();

  // The cached rows with the waiting changes laid on top.
  const view = useMemo(() => {
    const rows = new Map((snap?.rows ?? []).map((r) => [r.id, { ...r }]));
    const added: ItemRow[] = [];
    for (const o of mine) {
      if (o.kind === 'add') {
        added.push({
          id: o.tempId, source_key: o.tempId, source: 'manual', kind: 'do', title: o.title, from_label: 'manual',
          summary: null, link: null, due: o.due, due_basis: o.due ? 'stated' : 'none', urgency: 3,
          urgency_reason: 'Added by you', user_urgency: null, effective_urgency: 3, status: 'open',
          snoozed_until: null, closed_at: null, closed_by: null, first_seen: o.at, options: null, answer: null,
        });
      }
    }
    for (const a of added) rows.set(a.id, a);
    for (const o of mine) {
      if (o.kind !== 'status') continue;
      const r = rows.get(o.id);
      if (!r) continue;
      const closed = o.status === 'done' || o.status === 'dismissed';
      Object.assign(r, { status: o.status, snoozed_until: o.snoozedUntil, closed_at: closed ? o.at : null, closed_by: closed ? 'user' : null });
    }
    const visible = [...rows.values()].filter((r) =>
      r.status === 'open' || r.status === 'snoozed' || (r.closed_at && easternDate(r.closed_at) === today));
    const latest = snap?.briefings[0];
    return { items: visible.map((r) => toItem(r, today)), briefing: latest ? toBriefing(latest) : null };
  }, [snap, mine, today]);

  const briefingDate = view.briefing?.date ?? null;

  const readMeState = useCallback((line: ReadMeItem): ReadMeState | undefined => {
    const text = line.text.trim().slice(0, 500);
    const pending = [...mine].reverse().find((o) => o.kind === 'readme' && o.date === briefingDate && o.line.id === line.id);
    if (pending && pending.kind === 'readme') return pending.state ?? undefined;
    if (snap?.readMe.date !== briefingDate) return undefined;
    const s = snap?.readMe.states[line.id];
    return s && s.text === text ? s.state : undefined;
  }, [mine, snap, briefingDate]);

  const kick = () => { if (navigator.onLine) void flushMyDay(); };

  const setStatus = useCallback((id: string, status: WorkItemStatus) => {
    if (!userId) return;
    enqueue({ kind: 'status', userId, id, status, snoozedUntil: status === 'snoozed' ? addDays(easternDate(), 1) : null, at: new Date().toISOString() });
    kick();
  }, [userId]);

  const addTask = useCallback((title: string, due: string | null) => {
    if (!userId || !title.trim()) return;
    enqueue({ kind: 'add', userId, tempId: `tmp-${Date.now()}`, title: title.trim(), due, at: new Date().toISOString() });
    kick();
  }, [userId]);

  const setReadMe = useCallback((line: ReadMeItem, state: ReadMeState | null) => {
    if (!userId || !briefingDate) return;
    enqueue({ kind: 'readme', userId, date: briefingDate, line, state });
    kick();
  }, [userId, briefingDate]);

  return {
    loading: loading && online,
    savedAt: snap?.savedAt ?? null,
    error,
    dismissError: () => setError(null),
    today,
    briefing: view.briefing,
    stale: !!view.briefing && view.briefing.date !== today,
    items: view.items,
    waiting: mine.length,
    readMeState,
    setStatus,
    addTask,
    setReadMe,
    reload,
  };
}
