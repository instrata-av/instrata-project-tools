-- Drawings + BoM Scrub v0.2, Phase 1: CAD snapshots (spec §6–§8,
-- Product Spec/drawings-bom-scrub-spec.md). Needs add_drawings_log.sql,
-- add_drawing_scrub.sql and add_drawings_setup_wizard.sql.
--
--   * dw_snapshots: one read of the set's drawing (DXF read in the browser):
--     tags, references, schedules, sheets, revisions, the drawing BoM, CAD
--     checks and the diff against the previous snapshot, all in `data`. The
--     scrub compares the latest snapshot with live D-Tools.
--   * dw_line_notes: the engineer's reason and note per product line in the
--     scrub (REP / OFE / BBO / KEEP / NOTE), keyed by product
--     ('MANUFACTURER|MODEL'), never by tag, so renumbering in CAD keeps them.
--   * dw_sets.complete_at / complete_by: "set complete" replaces per-sheet
--     status; a D-Tools line not on the drawings stays Pending until then.
--   * dw_scrub_runs.snapshot_id: the snapshot a run compared.
--
-- No foreign keys to profiles beyond the house stamp columns (see
-- fix_project_member_roles_fks.sql). Safe to re-run.

-- ── dw_sets: set complete ─────────────────────────────────────────────────────
alter table public.dw_sets
  add column if not exists complete_at timestamptz,
  add column if not exists complete_by uuid references public.profiles(id) on delete set null;

-- ── dw_snapshots ──────────────────────────────────────────────────────────────
create table if not exists public.dw_snapshots (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references public.projects(id) on delete cascade,
  set_id       uuid not null references public.dw_sets(id) on delete cascade,
  taken_at     timestamptz not null default now(),
  source       text not null default 'dxf_upload' check (source in ('dxf_upload', 'dwg_upload', 'sharepoint')),
  files        jsonb not null default '[]'::jsonb,     -- [{name, size, lastModified}]
  data         jsonb not null,                          -- the snapshot (app/src/lib/cadSnapshot/snapshot.ts)
  stats        jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  created_by   uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at   timestamptz not null default now(),
  updated_by   uuid references public.profiles(id) on delete set null
);
create index if not exists idx_dw_snapshots_set on public.dw_snapshots (set_id, taken_at desc);

-- ── dw_line_notes ─────────────────────────────────────────────────────────────
create table if not exists public.dw_line_notes (
  id                 uuid primary key default gen_random_uuid(),
  project_id         uuid not null references public.projects(id) on delete cascade,
  set_id             uuid not null references public.dw_sets(id) on delete cascade,
  line_key           text not null check (btrim(line_key) <> ''),   -- 'MANUFACTURER|MODEL'
  code               text not null default 'NOTE' check (code in ('REP', 'OFE', 'BBO', 'KEEP', 'NOTE')),
  reason             text check (reason is null or reason in ('discontinued', 'wrong_item', 'better_fit', 'other')),
  replaces_item_key  text,                                           -- REP: 'MANUFACTURER|MODEL' it replaces
  note               text,
  source             text not null default 'app' check (source in ('app', 'cad_remarks')),
  created_at         timestamptz not null default now(),
  created_by         uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at         timestamptz not null default now(),
  updated_by         uuid references public.profiles(id) on delete set null,
  unique (set_id, line_key)
);

-- ── dw_scrub_runs: which snapshot a run compared ──────────────────────────────
alter table public.dw_scrub_runs
  add column if not exists snapshot_id uuid references public.dw_snapshots(id) on delete set null;

-- ── project_id from the set, stamps, RLS (same as the other dw_ tables) ──────
do $$
declare
  t text;
begin
  foreach t in array array['dw_snapshots', 'dw_line_notes']
  loop
    execute format('drop trigger if exists %I on public.%I', 'fill_' || t || '_project_id', t);
    execute format(
      'create trigger %I before insert or update of set_id, project_id on public.%I for each row execute function public.dw_fill_project_id(%L, %L)',
      'fill_' || t || '_project_id', t, 'dw_sets', 'set_id');
    execute format('drop trigger if exists %I on public.%I', 'stamp_' || t, t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.dw_stamp()', 'stamp_' || t, t);

    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "Authenticated users can view %s" on public.%I', t, t);
    execute format('drop policy if exists "Editors can insert %s" on public.%I', t, t);
    execute format('drop policy if exists "Editors can update %s" on public.%I', t, t);
    execute format('drop policy if exists "Editors can delete %s" on public.%I', t, t);
    execute format('create policy "Authenticated users can view %s" on public.%I for select using (auth.uid() is not null)', t, t);
    execute format('create policy "Editors can insert %s" on public.%I for insert with check (public.dw_can_edit(project_id))', t, t);
    execute format('create policy "Editors can update %s" on public.%I for update using (public.dw_can_edit(project_id)) with check (public.dw_can_edit(project_id))', t, t);
    execute format('create policy "Editors can delete %s" on public.%I for delete using (public.dw_can_edit(project_id))', t, t);
  end loop;
end $$;

notify pgrst, 'reload schema';
