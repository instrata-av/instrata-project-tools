-- Project team roles (Seth, 2026-12-15).
--
-- Each project team member (project_members) can hold one or more project
-- roles. The role list is a table so roles can be added later without code:
-- seeded with pre-sales engineer, post-sales engineer, programmer, project
-- manager, field engineer and purchasing.
--
-- Expected minimum: a pre-sales engineer on every Pre-Sales project; a pre-sales
-- and a post-sales engineer on every Post-Sales project. The app warns when one
-- is missing; nothing here enforces it.
--
-- Roles also drive Drawings + BoM Scrub access (replacing projects.owner_id /
-- legacy_engineer_id, which are empty on every project; kept as a fallback):
--   dw_can_send:   admin, or the project's post-sales engineer
--   dw_can_review: admin, or the project's pre-sales engineer
-- and who the drawing-scrub function notifies.
--
-- Access: everyone signed in reads roles (so a reviewer who isn't on the team
-- still sees who is); project team members and admins assign them (the same
-- rule as project_members). Admins manage the role list.
--
-- Safe to re-run.

-- ── Role list ─────────────────────────────────────────────────────────────────
create table if not exists public.project_roles (
  key         text primary key check (key ~ '^[a-z][a-z_]*$'),
  label       text not null check (btrim(label) <> ''),
  sort_order  integer not null default 0,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

insert into public.project_roles (key, label, sort_order) values
  ('pre_sales_engineer',  'Pre-sales engineer',  10),
  ('post_sales_engineer', 'Post-sales engineer', 20),
  ('programmer',          'Programmer',          30),
  ('project_manager',     'Project manager',     40),
  ('field_engineer',      'Field engineer',      50),
  ('purchasing',          'Purchasing',          60)
on conflict (key) do nothing;

alter table public.project_roles enable row level security;
drop policy if exists "Authenticated users can view project roles" on public.project_roles;
drop policy if exists "Admins manage project roles" on public.project_roles;
create policy "Authenticated users can view project roles" on public.project_roles
  for select using (auth.uid() is not null);
create policy "Admins manage project roles" on public.project_roles
  for all using (public.is_admin()) with check (public.is_admin());

-- ── Roles held by team members ────────────────────────────────────────────────
create table if not exists public.project_member_roles (
  project_id  uuid not null,
  user_id     uuid not null,
  role_key    text not null references public.project_roles(key) on update cascade,
  created_at  timestamptz not null default now(),
  -- No foreign keys to profiles here: with one, PostgREST sees a second path
  -- between project_members and profiles and breaks the Team modal's embed
  -- (see fix_project_member_roles_fks.sql).
  created_by  uuid default auth.uid(),
  primary key (project_id, user_id, role_key),
  -- Removing someone from the team removes their roles.
  foreign key (project_id, user_id) references public.project_members(project_id, user_id) on delete cascade
);

create index if not exists idx_project_member_roles_role on public.project_member_roles (project_id, role_key);
create index if not exists idx_project_member_roles_user on public.project_member_roles (user_id);

alter table public.project_member_roles enable row level security;
drop policy if exists "Authenticated users can view project member roles" on public.project_member_roles;
drop policy if exists "Team members assign project roles" on public.project_member_roles;
drop policy if exists "Team members remove project roles" on public.project_member_roles;
create policy "Authenticated users can view project member roles" on public.project_member_roles
  for select using (auth.uid() is not null);
create policy "Team members assign project roles" on public.project_member_roles
  for insert with check (public.is_project_member(project_id));
create policy "Team members remove project roles" on public.project_member_roles
  for delete using (public.is_project_member(project_id));

-- ── Helper ────────────────────────────────────────────────────────────────────
create or replace function public.has_project_role(_project_id uuid, _role text)
returns boolean
language sql security definer stable set search_path = public
as $$
  select exists (
    select 1 from public.project_member_roles
    where project_id = _project_id and user_id = auth.uid() and role_key = _role
  );
$$;

revoke all on function public.has_project_role(uuid, text) from public, anon;
grant execute on function public.has_project_role(uuid, text) to authenticated, service_role;

-- ── Drawings + BoM Scrub access by role (add_drawings_log.sql, D-5) ──────────
create or replace function public.dw_can_send(_project_id uuid)
returns boolean
language sql security definer stable set search_path = public
as $$
  select public.is_admin()
      or public.has_project_role(_project_id, 'post_sales_engineer')
      or exists (select 1 from public.projects where id = _project_id and owner_id = auth.uid());
$$;

create or replace function public.dw_can_review(_project_id uuid)
returns boolean
language sql security definer stable set search_path = public
as $$
  select public.is_admin()
      or public.has_project_role(_project_id, 'pre_sales_engineer')
      or exists (select 1 from public.projects where id = _project_id and legacy_engineer_id = auth.uid());
$$;
