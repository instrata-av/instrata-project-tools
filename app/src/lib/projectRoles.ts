// Project team roles (supabase/migrations/add_project_member_roles.sql).
// A team member (project_members) can hold several roles. Everyone signed in
// reads roles; team members and admins assign them. Roles also decide who can
// send (post-sales engineer) and review (pre-sales engineer) a BoM scrub.
import { supabase, isSupabaseConfigured } from './supabase';
import type { ProjectPhase } from '../types';

export interface ProjectRole { key: string; label: string; sortOrder: number }
export interface RoleHolder { userId: string; name: string; email: string; roleKey: string }

export const PRE_SALES_ENGINEER = 'pre_sales_engineer';
export const POST_SALES_ENGINEER = 'post_sales_engineer';

/** The roles each phase should have at a minimum (warned about, not enforced). */
export const REQUIRED_ROLES: Record<ProjectPhase, string[]> = {
  'Pre-Sales': [PRE_SALES_ENGINEER],
  'Post-Sales': [PRE_SALES_ENGINEER, POST_SALES_ENGINEER],
};

export async function fetchProjectRoles(): Promise<ProjectRole[]> {
  if (!isSupabaseConfigured()) return [];
  const { data, error } = await supabase.from('project_roles').select('key, label, sort_order').eq('active', true).order('sort_order');
  if (error) throw new Error(`Failed to load project roles: ${error.message}`);
  return (data ?? []).map((r) => ({ key: r.key, label: r.label, sortOrder: r.sort_order }));
}

/** Everyone holding a role on the project, with their name. */
export async function fetchRoleHolders(projectId: string): Promise<RoleHolder[]> {
  if (!isSupabaseConfigured()) return [];
  const { data, error } = await supabase
    .from('project_member_roles').select('user_id, role_key').eq('project_id', projectId);
  if (error) throw new Error(`Failed to load project roles: ${error.message}`);
  const rows = data ?? [];
  // Names by id (no embed: project_member_roles deliberately has no FK to profiles).
  const ids = [...new Set(rows.map((r) => r.user_id as string))];
  const people = new Map<string, { full_name: string | null; email: string }>();
  if (ids.length) {
    const { data: ps, error: pErr } = await supabase.from('profiles').select('id, full_name, email').in('id', ids);
    if (pErr) throw new Error(`Failed to load names: ${pErr.message}`);
    for (const p of ps ?? []) people.set(p.id, p);
  }
  return rows.map((r) => {
    const p = people.get(r.user_id);
    return { userId: r.user_id, roleKey: r.role_key, name: (p?.full_name || '').trim() || p?.email || 'Unknown', email: p?.email ?? '' };
  });
}

export async function setMemberRole(projectId: string, userId: string, roleKey: string, on: boolean): Promise<void> {
  const q = on
    ? supabase.from('project_member_roles').insert({ project_id: projectId, user_id: userId, role_key: roleKey })
    : supabase.from('project_member_roles').delete().eq('project_id', projectId).eq('user_id', userId).eq('role_key', roleKey);
  const { error } = await q;
  if (error && error.code !== '23505') {
    throw new Error(error.code === '42501' ? 'Only the project team or an admin can assign roles.' : `Could not save the role: ${error.message}`);
  }
}

/** Add someone to the team (if they aren't on it) and give them a role. */
export async function assignToProject(projectId: string, userId: string, roleKey: string): Promise<void> {
  const { error } = await supabase.from('project_members').insert({ project_id: projectId, user_id: userId });
  if (error && error.code !== '23505') {
    throw new Error(error.code === '42501' ? 'Only the project team or an admin can add people to this project.' : `Could not add them to the project: ${error.message}`);
  }
  await setMemberRole(projectId, userId, roleKey, true);
}

/** Signed-in users who can be assigned (the team directory). */
export async function fetchAssignableUsers(): Promise<{ id: string; name: string; email: string }[]> {
  if (!isSupabaseConfigured()) return [];
  const { data, error } = await supabase.from('profiles').select('id, full_name, email').order('full_name');
  if (error) throw new Error(`Failed to load users: ${error.message}`);
  return (data ?? []).map((p) => ({ id: p.id, name: (p.full_name || '').trim() || p.email, email: p.email }));
}

/** Required roles nobody holds yet, as labels. */
export function missingRoles(phase: ProjectPhase, holders: RoleHolder[], roles: ProjectRole[]): string[] {
  const held = new Set(holders.map((h) => h.roleKey));
  return (REQUIRED_ROLES[phase] ?? []).filter((k) => !held.has(k)).map((k) => roles.find((r) => r.key === k)?.label ?? k);
}
