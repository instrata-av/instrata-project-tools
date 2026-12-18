// My projects on My Day: your own initiatives ("Project Tools rollout", "2027
// AVSS kickoff"), separate from jobs. Each has a name, optional start and end
// dates, its own tasks, and any My Day items you add to it
// (worklist_items.my_project_id). Owner-only, like the rest of My Day.
//
// Linked My Day items come from two places: a query for every linked item (so
// closed ones still count toward progress) and the page's live worklist, which
// wins for any item it holds. That way a link or a checkbox on the worklist
// shows here at once, before realtime catches up.
//
// Until add_my_projects.sql is applied the tables are missing; `available` is
// then false and the page hides the card.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { SAMPLE_MY_PROJECTS, SAMPLE_MY_PROJECT_TASKS } from '../components/worklist/sampleData';
import type {
  MyProject, MyProjectItem, MyProjectProgress, MyProjectTask, WorkItem, WorkItemKind, WorkItemStatus,
} from '../components/worklist/types';
import type { WorklistMode } from './useWorklist';

interface ProjectRow {
  id: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  archived_at: string | null;
  created_at: string;
}
interface TaskRow {
  id: string;
  project_id: string;
  title: string;
  due: string | null;
  done_at: string | null;
  created_at: string;
}
interface LinkedRow {
  id: string;
  my_project_id: string;
  title: string;
  kind: WorkItemKind;
  status: WorkItemStatus;
  due: string | null;
  link: string | null;
}

const toProject = (r: ProjectRow): MyProject => ({
  id: r.id,
  name: r.name,
  startDate: r.start_date ?? undefined,
  endDate: r.end_date ?? undefined,
  archivedAt: r.archived_at ?? undefined,
  createdAt: r.created_at,
});
const toTask = (r: TaskRow): MyProjectTask => ({
  id: r.id,
  projectId: r.project_id,
  title: r.title,
  due: r.due ?? undefined,
  done: r.done_at != null,
  createdAt: r.created_at,
});
const toLinked = (r: LinkedRow): MyProjectItem => ({
  id: r.id,
  projectId: r.my_project_id,
  title: r.title,
  kind: r.kind,
  status: r.status,
  due: r.due ?? undefined,
  link: r.link ?? undefined,
});

/** Missing table or column: the migration isn't applied yet. */
const notMigrated = (e: { code?: string } | null) =>
  !!e && (e.code === '42P01' || e.code === 'PGRST205' || e.code === '42703');

export interface ProjectInput {
  name: string;
  startDate: string | null;
  endDate: string | null;
}

export interface MyProjects {
  /** False until the migration is applied (live mode only). */
  available: boolean;
  loading: boolean;
  error: string | null;
  dismissError: () => void;
  /** Active projects, oldest first. */
  projects: MyProject[];
  archived: MyProject[];
  tasksOf: (projectId: string) => MyProjectTask[];
  itemsOf: (projectId: string) => MyProjectItem[];
  /** Done of total, over project tasks plus linked My Day items (dismissed items don't count). */
  progressOf: (projectId: string) => MyProjectProgress;
  /** Resolves to the new project's id, or null if it didn't save. */
  create: (input: ProjectInput) => Promise<string | null>;
  update: (id: string, input: ProjectInput) => void;
  setArchived: (id: string, archived: boolean) => void;
  remove: (id: string) => void;
  addTask: (projectId: string, title: string, due: string | null) => void;
  toggleTask: (taskId: string) => void;
  removeTask: (taskId: string) => void;
}

export function useMyProjects(mode: WorklistMode, worklistItems: WorkItem[]): MyProjects {
  const { user } = useAuth();
  const userId = user?.id;
  const [projectRows, setProjectRows] = useState<MyProject[]>(() => (mode === 'sample' ? SAMPLE_MY_PROJECTS : []));
  const [taskRows, setTaskRows] = useState<MyProjectTask[]>(() => (mode === 'sample' ? SAMPLE_MY_PROJECT_TASKS : []));
  const [linkedRows, setLinkedRows] = useState<MyProjectItem[]>([]);
  const [available, setAvailable] = useState(mode === 'sample');
  const [loading, setLoading] = useState(mode === 'live');
  const [error, setError] = useState<string | null>(null);

  // ── Load ────────────────────────────────────────────────────────────────────
  const load = useCallback(() => {
    if (mode !== 'live' || !userId) return;
    void (async () => {
      const [p, t, l] = await Promise.all([
        supabase.from('my_projects').select('id, name, start_date, end_date, archived_at, created_at')
          .eq('user_id', userId).order('created_at').limit(200),
        supabase.from('my_project_tasks').select('id, project_id, title, due, done_at, created_at')
          .eq('user_id', userId).order('created_at').limit(2000),
        supabase.from('worklist_items').select('id, my_project_id, title, kind, status, due, link')
          .eq('user_id', userId).not('my_project_id', 'is', null).limit(1000),
      ]);
      setLoading(false);
      if (notMigrated(p.error) || notMigrated(t.error) || notMigrated(l.error)) {
        setAvailable(false);
        return;
      }
      const e = p.error ?? t.error ?? l.error;
      if (e) {
        setError(`Couldn't load your projects: ${e.message}`);
        return;
      }
      setAvailable(true);
      setProjectRows(((p.data ?? []) as ProjectRow[]).map(toProject));
      setTaskRows(((t.data ?? []) as TaskRow[]).map(toTask));
      setLinkedRows(((l.data ?? []) as LinkedRow[]).map(toLinked));
    })();
  }, [mode, userId]);

  useEffect(() => { load(); }, [load]);

  // Realtime: another tab, the phone, or the morning run closing a linked item.
  useEffect(() => {
    if (mode !== 'live' || !userId || !available) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refetch = () => {
      clearTimeout(timer);
      timer = setTimeout(load, 500);
    };
    const filter = `user_id=eq.${userId}`;
    const channel = supabase
      .channel(`my-projects:${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'my_projects', filter }, refetch)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'my_project_tasks', filter }, refetch)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'worklist_items', filter }, refetch)
      .subscribe();
    return () => {
      clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [mode, userId, available, load]);

  // ── Derived ─────────────────────────────────────────────────────────────────
  // The live worklist wins for any item it holds (fresher, and optimistic).
  const items = useMemo(() => {
    const held = new Map(worklistItems.map((i) => [i.id, i]));
    const out: MyProjectItem[] = [];
    for (const r of linkedRows) {
      if (!held.has(r.id)) out.push(r);
    }
    for (const i of worklistItems) {
      if (i.myProjectId && i.kind !== 'question') {
        out.push({ id: i.id, projectId: i.myProjectId, title: i.title, kind: i.kind, status: i.status, due: i.due ?? undefined, link: i.link });
      }
    }
    return out;
  }, [linkedRows, worklistItems]);

  const byProject = useMemo(() => {
    const tasks = new Map<string, MyProjectTask[]>();
    for (const t of taskRows) tasks.set(t.projectId, [...(tasks.get(t.projectId) ?? []), t]);
    const linked = new Map<string, MyProjectItem[]>();
    for (const i of items) linked.set(i.projectId, [...(linked.get(i.projectId) ?? []), i]);
    return { tasks, linked };
  }, [taskRows, items]);

  const tasksOf = useCallback((id: string) => byProject.tasks.get(id) ?? [], [byProject]);
  const itemsOf = useCallback((id: string) => byProject.linked.get(id) ?? [], [byProject]);
  const progressOf = useCallback(
    (id: string): MyProjectProgress => {
      const tasks = byProject.tasks.get(id) ?? [];
      const linked = (byProject.linked.get(id) ?? []).filter((i) => i.status !== 'dismissed');
      return {
        done: tasks.filter((t) => t.done).length + linked.filter((i) => i.status === 'done').length,
        total: tasks.length + linked.length,
      };
    },
    [byProject],
  );

  // ── Writes (optimistic; reload on failure) ──────────────────────────────────
  const write = useCallback(
    async (label: string, run: () => PromiseLike<{ error: { message: string } | null }>) => {
      const { error: e } = await run();
      if (e) {
        setError(`${label} didn't save: ${e.message}`);
        load();
      }
    },
    [load],
  );

  const create = useCallback(
    async ({ name, startDate, endDate }: ProjectInput): Promise<string | null> => {
      if (mode === 'sample') {
        const id = `mp-${Date.now()}`;
        setProjectRows((prev) => [...prev, { id, name, startDate: startDate ?? undefined, endDate: endDate ?? undefined, createdAt: new Date().toISOString() }]);
        return id;
      }
      const { data, error: e } = await supabase
        .from('my_projects')
        .insert({ name, start_date: startDate, end_date: endDate })
        .select('id, name, start_date, end_date, archived_at, created_at')
        .single();
      if (e) {
        setError(`The project didn't save: ${e.message}`);
        return null;
      }
      const added = toProject(data as ProjectRow);
      setProjectRows((prev) => (prev.some((p) => p.id === added.id) ? prev : [...prev, added]));
      return added.id;
    },
    [mode],
  );

  const update = useCallback(
    (id: string, { name, startDate, endDate }: ProjectInput) => {
      setProjectRows((prev) => prev.map((p) => (p.id === id ? { ...p, name, startDate: startDate ?? undefined, endDate: endDate ?? undefined } : p)));
      if (mode === 'sample') return;
      void write('The project change', () =>
        supabase.from('my_projects').update({ name, start_date: startDate, end_date: endDate }).eq('id', id),
      );
    },
    [mode, write],
  );

  const setArchived = useCallback(
    (id: string, archived: boolean) => {
      const archived_at = archived ? new Date().toISOString() : null;
      setProjectRows((prev) => prev.map((p) => (p.id === id ? { ...p, archivedAt: archived_at ?? undefined } : p)));
      if (mode === 'sample') return;
      void write(archived ? 'Archiving' : 'Restoring', () =>
        supabase.from('my_projects').update({ archived_at }).eq('id', id),
      );
    },
    [mode, write],
  );

  const remove = useCallback(
    (id: string) => {
      setProjectRows((prev) => prev.filter((p) => p.id !== id));
      setTaskRows((prev) => prev.filter((t) => t.projectId !== id));
      setLinkedRows((prev) => prev.filter((i) => i.projectId !== id));
      if (mode === 'sample') return;
      // Its tasks go with it; its My Day items stay, unlinked (on delete set null).
      void write('Deleting the project', () => supabase.from('my_projects').delete().eq('id', id));
    },
    [mode, write],
  );

  const addTask = useCallback(
    (projectId: string, title: string, due: string | null) => {
      if (mode === 'sample') {
        setTaskRows((prev) => [...prev, { id: `mpt-${Date.now()}`, projectId, title, due: due ?? undefined, done: false, createdAt: new Date().toISOString() }]);
        return;
      }
      void (async () => {
        const { data, error: e } = await supabase
          .from('my_project_tasks')
          .insert({ project_id: projectId, title, due })
          .select('id, project_id, title, due, done_at, created_at')
          .single();
        if (e) {
          setError(`The task didn't save: ${e.message}`);
          return;
        }
        const added = toTask(data as TaskRow);
        setTaskRows((prev) => (prev.some((t) => t.id === added.id) ? prev : [...prev, added]));
      })();
    },
    [mode],
  );

  const toggleTask = useCallback(
    (taskId: string) => {
      const task = taskRows.find((t) => t.id === taskId);
      if (!task) return;
      const done = !task.done;
      setTaskRows((prev) => prev.map((t) => (t.id === taskId ? { ...t, done } : t)));
      if (mode === 'sample') return;
      void write('That change', () =>
        supabase.from('my_project_tasks').update({ done_at: done ? new Date().toISOString() : null }).eq('id', taskId),
      );
    },
    [mode, taskRows, write],
  );

  const removeTask = useCallback(
    (taskId: string) => {
      setTaskRows((prev) => prev.filter((t) => t.id !== taskId));
      if (mode === 'sample') return;
      void write('Deleting the task', () => supabase.from('my_project_tasks').delete().eq('id', taskId));
    },
    [mode, write],
  );

  const projects = useMemo(() => projectRows.filter((p) => !p.archivedAt), [projectRows]);
  const archived = useMemo(() => projectRows.filter((p) => p.archivedAt), [projectRows]);

  return {
    available,
    loading,
    error,
    dismissError: useCallback(() => setError(null), []),
    projects,
    archived,
    tasksOf,
    itemsOf,
    progressOf,
    create,
    update,
    setArchived,
    remove,
    addTask,
    toggleTask,
    removeTask,
  };
}
