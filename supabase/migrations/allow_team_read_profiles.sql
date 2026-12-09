-- Let every signed-in user read the team directory (profiles).
--
-- Until now a member could read only their own profile row; only admins saw
-- everyone. Anything that shows another person's name therefore came up blank
-- or "Unassigned" for members, even though the data was there:
--   - Schedule & Milestones owners (owner_ids resolve against profiles)
--   - project team lists (project_members -> profiles embed)
--   - bug report reporters, D-Tools review "ran by", and similar embeds
--
-- profiles holds directory information only (id, email, full_name, role,
-- created_at, is_ops_coordinator), the same things the app already shows
-- teammates. Writes are unchanged: members still update only their own row,
-- and enforce_profile_role_immutable stops anyone but an admin changing a role.
-- Anonymous (signed-out) requests still see nothing.
--
-- Run once in the Supabase SQL Editor. Safe to re-run.

drop policy if exists "Signed-in users read the team directory" on public.profiles;
create policy "Signed-in users read the team directory"
  on public.profiles
  for select
  to authenticated
  using (auth.uid() is not null);

-- Check: should list this policy next to the existing ones.
select policyname, cmd, roles
from pg_policies
where schemaname = 'public' and tablename = 'profiles'
order by policyname;
