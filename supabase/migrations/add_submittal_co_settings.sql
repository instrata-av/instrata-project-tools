-- Phase D: per-project change order settings for the submittal package.
--
-- Change order rows are wiped and re-inserted on every D-Tools sync, so their
-- ids aren't stable. Settings are keyed by the CO number instead (AVCO-3,
-- AVCOI-2), which D-Tools keeps.
--
-- include_in_package: Internal COs stay out of the package until someone
-- turns this on; then they're handled like External COs. Off by default
-- (no row = off).

create table if not exists public.submittal_co_settings (
  project_id          uuid not null references public.projects(id) on delete cascade,
  co_number           text not null,
  include_in_package  boolean not null default false,
  updated_by_name     text,
  updated_at          timestamptz not null default now(),
  primary key (project_id, co_number)
);

alter table public.submittal_co_settings enable row level security;

drop policy if exists "Authenticated users can view submittal_co_settings" on public.submittal_co_settings;
drop policy if exists "Members can insert submittal_co_settings" on public.submittal_co_settings;
drop policy if exists "Members can update submittal_co_settings" on public.submittal_co_settings;
drop policy if exists "Members can delete submittal_co_settings" on public.submittal_co_settings;

create policy "Authenticated users can view submittal_co_settings"
  on public.submittal_co_settings for select using (auth.uid() is not null);
create policy "Members can insert submittal_co_settings"
  on public.submittal_co_settings for insert with check (public.is_project_member(project_id));
create policy "Members can update submittal_co_settings"
  on public.submittal_co_settings for update
  using (public.is_project_member(project_id)) with check (public.is_project_member(project_id));
create policy "Members can delete submittal_co_settings"
  on public.submittal_co_settings for delete using (public.is_project_member(project_id));
