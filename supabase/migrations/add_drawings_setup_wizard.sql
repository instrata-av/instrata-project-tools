-- Drawings + BoM Scrub, round 3: the setup wizard (Seth 2026-12-15, spec §7.0).
-- Needs add_drawings_log.sql and add_drawings_bom_flow.sql.
--
--   * A new set starts in status 'setup': the wizard maps D-Tools locations,
--     builds references from the BoM, maps misc lines, then Generate writes rooms,
--     placements and misc groups and moves the set to 'in_progress'.
--     dw_sets.setup holds the wizard's own state (step, misc decisions).
--   * dw_location_map: one row per D-Tools location in the set. Its path levels
--     get a role (building / room / inside / ignore); locations that fold into the
--     same room share one typical. status 'excluded' drops the location's lines
--     out of the scrub (restorable).
--   * dw_typicals.dtools_is_new: the typical's D-Tools location is a new path
--     (for the Phase 2 push), not one that exists in D-Tools yet.
--   * dw_dtools_line_marks.location: a mark that applies in one D-Tools location
--     only (a misc line ✗'d in the wizard).
--
-- Existing sets stay 'in_progress' (treated as already generated).
-- No foreign keys to profiles beyond the house stamp columns (see
-- fix_project_member_roles_fks.sql). Safe to re-run.

-- ── dw_sets ───────────────────────────────────────────────────────────────────
alter table public.dw_sets drop constraint if exists dw_sets_status_check;
alter table public.dw_sets
  add constraint dw_sets_status_check check (status in ('setup', 'in_progress', 'scrub_sent', 'final'));
alter table public.dw_sets
  add column if not exists setup        jsonb not null default '{}'::jsonb,
  add column if not exists generated_at timestamptz;

-- ── dw_typicals ───────────────────────────────────────────────────────────────
alter table public.dw_typicals
  add column if not exists dtools_is_new boolean not null default false;

-- ── dw_dtools_line_marks: optional location scope ─────────────────────────────
alter table public.dw_dtools_line_marks
  add column if not exists location text;
drop index if exists public.uq_dw_dtools_line_marks_item;
create unique index if not exists uq_dw_dtools_line_marks_item
  on public.dw_dtools_line_marks (set_id, upper(btrim(manufacturer)), upper(btrim(model)), upper(btrim(coalesce(location, ''))));

-- ── dw_location_map ───────────────────────────────────────────────────────────
create table if not exists public.dw_location_map (
  id               uuid primary key default gen_random_uuid(),
  project_id       uuid not null references public.projects(id) on delete cascade,
  set_id           uuid not null references public.dw_sets(id) on delete cascade,
  dtools_location  text not null check (btrim(dtools_location) <> ''),   -- D-Tools FullName
  segment_roles    text[] not null default '{}',                          -- per path level: building | room | inside | ignore
  status           text not null default 'pending' check (status in ('pending', 'verified', 'excluded')),
  typical_id       uuid references public.dw_typicals(id) on delete set null,
  note             text,
  created_at       timestamptz not null default now(),
  created_by       uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at       timestamptz not null default now(),
  updated_by       uuid references public.profiles(id) on delete set null,
  unique (set_id, dtools_location)
);
create index if not exists idx_dw_location_map_typical on public.dw_location_map (typical_id);

drop trigger if exists fill_dw_location_map_project_id on public.dw_location_map;
create trigger fill_dw_location_map_project_id
  before insert or update of set_id, project_id on public.dw_location_map
  for each row execute function public.dw_fill_project_id('dw_sets', 'set_id');

drop trigger if exists stamp_dw_location_map on public.dw_location_map;
create trigger stamp_dw_location_map before insert or update on public.dw_location_map
  for each row execute function public.dw_stamp();

alter table public.dw_location_map enable row level security;
drop policy if exists "Authenticated users can view dw_location_map" on public.dw_location_map;
drop policy if exists "Editors can insert dw_location_map" on public.dw_location_map;
drop policy if exists "Editors can update dw_location_map" on public.dw_location_map;
drop policy if exists "Editors can delete dw_location_map" on public.dw_location_map;
create policy "Authenticated users can view dw_location_map" on public.dw_location_map
  for select using (auth.uid() is not null);
create policy "Editors can insert dw_location_map" on public.dw_location_map
  for insert with check (public.dw_can_edit(project_id));
create policy "Editors can update dw_location_map" on public.dw_location_map
  for update using (public.dw_can_edit(project_id)) with check (public.dw_can_edit(project_id));
create policy "Editors can delete dw_location_map" on public.dw_location_map
  for delete using (public.dw_can_edit(project_id));

notify pgrst, 'reload schema';
