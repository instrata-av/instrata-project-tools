import { useState, useEffect, useCallback } from 'react';
import { UserPlus, Trash2, ShieldCheck, Shield, Loader2, AlertTriangle } from 'lucide-react';
import { Modal } from './Modal';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { useStore } from '../store';
import {
  fetchProjectRoles, fetchRoleHolders, missingRoles, setMemberRole,
  type ProjectRole, type RoleHolder,
} from '../lib/projectRoles';

interface ProjectMember {
  user_id: string;
  email: string;
  full_name: string | null;
  role: string;
}

interface AvailableUser {
  id: string;
  email: string;
  full_name: string | null;
}

interface Props {
  open: boolean;
  onClose: () => void;
  projectId: string;
  projectName: string;
}

export function ProjectMembersModal({ open, onClose, projectId, projectName }: Props) {
  const { isAdmin } = useAuth();
  const phase = useStore((s) => s.projects.find((p) => p.id === projectId)?.phase);
  const isMember = useStore((s) => s.myProjectIds.has(projectId));
  // Project roles: team members and admins assign them (same rule as the team).
  const canAssignRoles = isAdmin || isMember;
  const [roles, setRoles] = useState<ProjectRole[]>([]);
  const [holders, setHolders] = useState<RoleHolder[]>([]);
  const [roleBusy, setRoleBusy] = useState<string | null>(null);
  const [members, setMembers] = useState<ProjectMember[]>([]);
  const [availableUsers, setAvailableUsers] = useState<AvailableUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [userFetchFailed, setUserFetchFailed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [selectedUserId, setSelectedUserId] = useState('');

  const fetchMembers = useCallback(async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from('project_members')
      // Name the relationship: project_member_roles is a second path to profiles.
      .select('user_id, profiles!project_members_user_id_fkey(email, full_name, role)')
      .eq('project_id', projectId);

    if (error) {
      console.error('[ProjectMembers] Failed to fetch members:', error);
      setMembers([]);
    } else {
      const mapped: ProjectMember[] = (data ?? []).map((row: any) => ({
        user_id: row.user_id,
        email: row.profiles?.email ?? 'Unknown',
        full_name: row.profiles?.full_name ?? null,
        role: row.profiles?.role ?? 'member',
      }));
      setMembers(mapped);
    }
    try {
      const [r, h] = await Promise.all([fetchProjectRoles(), fetchRoleHolders(projectId)]);
      setRoles(r); setHolders(h);
    } catch (e) {
      console.error('[ProjectMembers] Failed to load roles:', e);
    }
    setLoading(false);
  }, [projectId]);

  const toggleRole = async (userId: string, roleKey: string, on: boolean) => {
    setRoleBusy(`${userId}:${roleKey}`);
    try {
      await setMemberRole(projectId, userId, roleKey, on);
      setHolders(await fetchRoleHolders(projectId));
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Could not save the role.');
    } finally {
      setRoleBusy(null);
    }
  };
  const missing = phase ? missingRoles(phase, holders, roles) : [];

  const fetchAvailableUsers = useCallback(async () => {
    setLoadingUsers(true);
    setUserFetchFailed(false);
    const { data, error } = await supabase
      .from('profiles')
      .select('id, email, full_name');

    if (error) {
      console.error('[ProjectMembers] Failed to fetch profiles:', error);
      setUserFetchFailed(true);
    } else {
      setAvailableUsers(data ?? []);
    }
    setLoadingUsers(false);
  }, []);

  useEffect(() => {
    if (open && isSupabaseConfigured()) {
      fetchMembers();
      fetchAvailableUsers();
    }
  }, [open, fetchMembers, fetchAvailableUsers]);

  const handleAdd = async () => {
    if (!selectedUserId) return;
    setAdding(true);
    const { error } = await supabase
      .from('project_members')
      .insert({ project_id: projectId, user_id: selectedUserId });

    if (error) {
      console.error('[ProjectMembers] Failed to add member:', error);
      if (error.code === '23505') {
        alert('This user is already a member of this project.');
      } else {
        alert('Failed to add member.');
      }
    } else {
      setSelectedUserId('');
      await fetchMembers();
    }
    setAdding(false);
  };

  const handleRemove = async (userId: string) => {
    setRemoving(userId);
    const { error } = await supabase
      .from('project_members')
      .delete()
      .eq('project_id', projectId)
      .eq('user_id', userId);

    if (error) {
      console.error('[ProjectMembers] Failed to remove member:', error);
      alert('Failed to remove member.');
    } else {
      await fetchMembers();
    }
    setRemoving(null);
  };

  // Users not yet in the project
  const memberIds = new Set(members.map((m) => m.user_id));
  const nonMembers = availableUsers.filter((u) => !memberIds.has(u.id));

  if (!isSupabaseConfigured()) {
    return (
      <Modal open={open} onClose={onClose} title="Project Team">
        <p className="text-sm text-text-secondary">
          Team management requires Supabase to be configured.
        </p>
      </Modal>
    );
  }

  return (
    <Modal open={open} onClose={onClose} title={`Team — ${projectName}`}>
      {!loading && missing.length > 0 && (
        <div className="flex items-start gap-2 mb-4 rounded-lg bg-status-warn-bg text-status-warn-fg text-sm px-3 py-2">
          <AlertTriangle size={15} className="shrink-0 mt-0.5" />
          <div>
            A {phase?.toLowerCase()} project needs a {missing.join(' and a ').toLowerCase()}.
            {canAssignRoles ? ' Add them below and tick the role.' : ' Ask the project team or an admin to assign one.'}
          </div>
        </div>
      )}
      {/* Add member */}
      {isAdmin && (
        <div className="flex items-center gap-2 mb-5">
          <select
            value={selectedUserId}
            onChange={(e) => setSelectedUserId(e.target.value)}
            disabled={loadingUsers || userFetchFailed || nonMembers.length === 0}
            className="flex-1 min-w-0 text-sm border border-border rounded-lg px-3 py-2 bg-surface-2 focus:outline-none focus:ring-2 focus:ring-accent/20 focus:border-accent disabled:bg-surface disabled:text-text-secondary disabled:cursor-not-allowed"
          >
            {loadingUsers ? (
              <option value="">Loading team members...</option>
            ) : userFetchFailed ? (
              <option value="">Failed to load users — try reopening</option>
            ) : nonMembers.length === 0 ? (
              <option value="">All users are already on this project</option>
            ) : (
              <>
                <option value="">Select a user to add...</option>
                {nonMembers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.full_name || u.email} ({u.email})
                  </option>
                ))}
              </>
            )}
          </select>
          <button
            onClick={handleAdd}
            disabled={!selectedUserId || adding || loadingUsers}
            className="flex-shrink-0 flex items-center gap-1.5 px-4 py-2 bg-navy text-white text-sm font-medium rounded-lg hover:bg-navy-light transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {adding ? <Loader2 size={14} className="animate-spin" /> : <UserPlus size={14} />}
            Add
          </button>
        </div>
      )}

      {/* Members list */}
      {loading ? (
        <div className="flex items-center justify-center py-8 text-text-secondary">
          <Loader2 size={20} className="animate-spin mr-2" />
          Loading members...
        </div>
      ) : members.length === 0 ? (
        <p className="text-sm text-text-secondary text-center py-6">
          No members assigned to this project yet.
        </p>
      ) : (
        <div className="space-y-2">
          {members.map((member) => (
            <div
              key={member.user_id}
              className="flex items-start justify-between p-3 rounded-lg border border-border bg-surface/30"
            >
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-full bg-accent/10 flex items-center justify-center">
                  {member.role === 'admin' ? (
                    <ShieldCheck size={14} className="text-accent" />
                  ) : (
                    <Shield size={14} className="text-text-secondary" />
                  )}
                </div>
                <div>
                  <div className="text-sm font-medium text-text-primary">
                    {member.full_name || member.email}
                  </div>
                  <div className="text-xs text-text-secondary">{member.email}</div>
                  {roles.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {roles.map((r) => {
                        const on = holders.some((h) => h.userId === member.user_id && h.roleKey === r.key);
                        if (!on && !canAssignRoles) return null;
                        const busy = roleBusy === `${member.user_id}:${r.key}`;
                        return (
                          <button key={r.key} disabled={!canAssignRoles || busy}
                            onClick={() => toggleRole(member.user_id, r.key, !on)}
                            title={canAssignRoles ? (on ? `Remove ${r.label}` : `Make ${r.label}`) : r.label}
                            className={`text-[11px] px-2 py-0.5 rounded-full border transition-colors ${on
                              ? 'bg-accent text-surface-2 border-accent'
                              : 'border-border text-text-secondary hover:border-accent'} disabled:cursor-default`}>
                            {busy ? '…' : r.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs px-2 py-0.5 rounded-full bg-accent/10 text-accent font-medium capitalize">
                  {member.role}
                </span>
                {isAdmin && (
                  <button
                    onClick={() => handleRemove(member.user_id)}
                    disabled={removing === member.user_id}
                    className="p-1.5 rounded-lg text-text-secondary hover:text-red-600 hover:bg-red-50 transition-colors disabled:opacity-50"
                    title="Remove from project"
                  >
                    {removing === member.user_id ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Trash2 size={14} />
                    )}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
