// The project list for the Field Notes app (/field): a light read (no catalog, no
// BoMs) of active projects with the signed-in user's own projects first, cached on
// the phone so the picker works with no signal. Spec: wiki-notes-spec.md §9.2.
import { supabase } from './supabase';

export interface FieldProject {
  id: string;
  name: string;
  number: string;
  client: string;
  mine: boolean;
}

const CACHE_KEY = 'field-projects';
const LAST_KEY = 'field-last-project';

export function cachedProjects(): FieldProject[] {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) ?? '[]') as FieldProject[];
  } catch {
    return [];
  }
}

export async function fetchFieldProjects(userId: string): Promise<FieldProject[]> {
  const [projects, mine] = await Promise.all([
    supabase.from('projects').select('id, name, number, client, status').order('name').limit(2000),
    supabase.from('project_members').select('project_id').eq('user_id', userId),
  ]);
  if (projects.error) throw new Error(`Couldn't load projects: ${projects.error.message}`);
  const myIds = new Set((mine.data ?? []).map((m) => String(m.project_id)));
  const list = (projects.data ?? [])
    .filter((p) => myIds.has(String(p.id)) || !/^(closed|archived|lost|cancel)/i.test(String(p.status ?? '')))
    .map((p) => ({
      id: String(p.id),
      name: String(p.name ?? ''),
      number: String(p.number ?? ''),
      client: String(p.client ?? ''),
      mine: myIds.has(String(p.id)),
    }))
    .sort((a, b) => Number(b.mine) - Number(a.mine) || a.name.localeCompare(b.name));
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(list)); } catch { /* storage full: skip the cache */ }
  return list;
}

export function projectLabel(p: Pick<FieldProject, 'name' | 'number'>): string {
  return p.number ? `${p.number} · ${p.name}` : p.name;
}

export function lastProjectId(): string | null {
  return localStorage.getItem(LAST_KEY);
}

export function rememberProject(id: string): void {
  localStorage.setItem(LAST_KEY, id);
}
