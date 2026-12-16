-- Fix for add_project_member_roles.sql (2026-12-15).
--
-- project_member_roles had foreign keys to both project_members and profiles
-- (user_id, created_by). PostgREST then saw a second, many-to-many path
-- between project_members and profiles, and the Team modal's embed
-- `project_members?select=user_id,profiles(...)` failed with PGRST201
-- ("more than one relationship was found").
--
-- Keep only the composite key to project_members (it already guarantees the
-- person is on the team, and cascades when they're removed) and the role key.
-- The app reads names from profiles by user id instead of embedding.
--
-- Safe to re-run.
alter table public.project_member_roles drop constraint if exists project_member_roles_user_id_fkey;
alter table public.project_member_roles drop constraint if exists project_member_roles_created_by_fkey;
alter table public.project_member_roles drop constraint if exists project_member_roles_project_id_fkey;

-- Make PostgREST reload its schema cache now.
notify pgrst, 'reload schema';
