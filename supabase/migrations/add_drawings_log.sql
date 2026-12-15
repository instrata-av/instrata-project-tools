-- Drawings + BoM Scrub, Phase 1: the drawing log (spec §5.1,
-- Product Spec/drawings-bom-scrub-spec.md).
--
-- A drawing set (dw_sets) holds its sheets, revisions, typicals, rooms, and the
-- tagged references (TV1, IS1, H1…) drawn on them. Each reference holds one or
-- more products (dw_ref_items) and is placed in typicals or rooms
-- (dw_placements). The scrub (add_drawing_scrub.sql) compares these drawing
-- quantities against the LIVE D-Tools project.
--
-- Rules:
--   * Nothing here references project_bom_items. That table is deleted and
--     rebuilt on every D-Tools sync (dtools-project-lookup/index.ts:204-208), so
--     drawing items match D-Tools by catalog product or manufacturer/model at
--     run time (catalog_match), never by foreign key.
--   * Enums are text + CHECK (house style), so values can be added later.
--   * Every table carries project_id. A trigger always copies it from the
--     parent row, so a client can't attach a row to another project's parent.
--   * Access (D-5, 2026-12-15): everyone signed in reads; project members and the
--     project's post-sales engineer (projects.owner_id) write. Sending a scrub
--     (owner_id or admin) and reviewing it (legacy_engineer_id or admin) are
--     checked by the drawing-scrub edge function with dw_can_send / dw_can_review.
--
-- Safe to re-run.

-- ── Access helpers ────────────────────────────────────────────────────────────
-- dw_can_send / dw_can_review are redefined by add_project_member_roles.sql to
-- use project roles. Re-run that file after this one.
create or replace function public.dw_can_edit(_project_id uuid)
returns boolean
language sql security definer stable set search_path = public
as $$
  select public.is_project_member(_project_id)
      or exists (select 1 from public.projects where id = _project_id and owner_id = auth.uid());
$$;

create or replace function public.dw_can_send(_project_id uuid)
returns boolean
language sql security definer stable set search_path = public
as $$
  select public.is_admin()
      or exists (select 1 from public.projects where id = _project_id and owner_id = auth.uid());
$$;

create or replace function public.dw_can_review(_project_id uuid)
returns boolean
language sql security definer stable set search_path = public
as $$
  select public.is_admin()
      or exists (select 1 from public.projects where id = _project_id and legacy_engineer_id = auth.uid());
$$;

revoke all on function public.dw_can_edit(uuid), public.dw_can_send(uuid), public.dw_can_review(uuid) from public, anon;
grant execute on function public.dw_can_edit(uuid), public.dw_can_send(uuid), public.dw_can_review(uuid) to authenticated, service_role;

-- ── dw_sets ───────────────────────────────────────────────────────────────────
create table if not exists public.dw_sets (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects(id) on delete cascade,
  name        text not null check (btrim(name) <> ''),            -- e.g. 'AV - INSTALL'
  status      text not null default 'in_progress'
              check (status in ('in_progress', 'scrub_sent', 'final')),
  notes       text,
  created_at  timestamptz not null default now(),
  created_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.profiles(id) on delete set null,
  unique (project_id, name)
);

-- ── dw_sheets ─────────────────────────────────────────────────────────────────
create table if not exists public.dw_sheets (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references public.projects(id) on delete cascade,
  set_id       uuid not null references public.dw_sets(id) on delete cascade,
  number       text not null check (btrim(number) <> ''),        -- AV101
  title        text not null default '',
  sheet_type   text not null default 'other'
               check (sheet_type in ('cover', 'schedule', 'plan', 'rcp', 'elevation', 'rack', 'schematic', 'detail', 'other')),
  sort_order   integer not null default 0,
  work_status  text not null default 'not_started'
               check (work_status in ('not_started', 'in_progress', 'done')),
  done_by      uuid references public.profiles(id) on delete set null,
  done_at      timestamptz,
  created_at   timestamptz not null default now(),
  created_by   uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at   timestamptz not null default now(),
  updated_by   uuid references public.profiles(id) on delete set null,
  unique (set_id, number)
);

-- ── dw_revisions + dw_revision_sheets ─────────────────────────────────────────
create table if not exists public.dw_revisions (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references public.projects(id) on delete cascade,
  set_id       uuid not null references public.dw_sets(id) on delete cascade,
  rev_label    text not null check (btrim(rev_label) <> ''),     -- '0', '1.1'
  rev_date     date,
  description  text not null default '',
  issued_for   text,                                              -- IFR / IFC / Record…
  sort_order   integer not null default 0,
  created_at   timestamptz not null default now(),
  created_by   uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at   timestamptz not null default now(),
  updated_by   uuid references public.profiles(id) on delete set null
);

create table if not exists public.dw_revision_sheets (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references public.projects(id) on delete cascade,
  revision_id  uuid not null references public.dw_revisions(id) on delete cascade,
  sheet_id     uuid not null references public.dw_sheets(id) on delete cascade,
  created_at   timestamptz not null default now(),
  created_by   uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at   timestamptz not null default now(),
  updated_by   uuid references public.profiles(id) on delete set null,
  unique (revision_id, sheet_id)
);

-- ── dw_typicals ───────────────────────────────────────────────────────────────
create table if not exists public.dw_typicals (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects(id) on delete cascade,
  set_id      uuid not null references public.dw_sets(id) on delete cascade,
  code        text not null check (btrim(code) <> ''),            -- MR2
  name        text not null default '',                           -- Medium Meeting Room w/ Wall Box
  is_single   boolean not null default false,                     -- typical of 1 (room-by-room projects)
  notes       text,
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now(),
  created_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.profiles(id) on delete set null,
  unique (set_id, code)
);

-- ── dw_rooms + dw_room_sheets ─────────────────────────────────────────────────
create table if not exists public.dw_rooms (
  id               uuid primary key default gen_random_uuid(),
  project_id       uuid not null references public.projects(id) on delete cascade,
  set_id           uuid not null references public.dw_sets(id) on delete cascade,
  building         text,
  room_number      text,
  room_name        text not null default '',
  typical_id       uuid references public.dw_typicals(id) on delete set null,
  dtools_location  text,                                          -- D-Tools location FullName
  wiki_room_id     uuid references public.wiki_rooms(id) on delete set null,
  remarks          text,
  sort_order       integer not null default 0,
  created_at       timestamptz not null default now(),
  created_by       uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at       timestamptz not null default now(),
  updated_by       uuid references public.profiles(id) on delete set null
);

create table if not exists public.dw_room_sheets (
  id             uuid primary key default gen_random_uuid(),
  project_id     uuid not null references public.projects(id) on delete cascade,
  room_id        uuid not null references public.dw_rooms(id) on delete cascade,
  sheet_id       uuid not null references public.dw_sheets(id) on delete cascade,
  role           text not null check (role in ('plan', 'rcp', 'schematic', 'elevation', 'rack')),
  detail_number  text,                                            -- '01' → "01 - AV115"
  created_at     timestamptz not null default now(),
  created_by     uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at     timestamptz not null default now(),
  updated_by     uuid references public.profiles(id) on delete set null,
  unique (room_id, role, sheet_id)
);

-- ── dw_refs (TV1, IS1, H1… and untagged misc) ─────────────────────────────────
create table if not exists public.dw_refs (
  id             uuid primary key default gen_random_uuid(),
  project_id     uuid not null references public.projects(id) on delete cascade,
  set_id         uuid not null references public.dw_sets(id) on delete cascade,
  kind           text not null default 'equipment'
                 check (kind in ('equipment', 'premade_cable', 'adapter', 'misc')),
  tag            text check (tag is null or btrim(tag) <> ''),    -- null for misc
  description    text not null default '',
  device_label   text,                                            -- wire-list device name, e.g. 'Flat Panel Display'
  location_note  text,                                            -- equipment schedule Location column
  remarks        text,
  sort_order     integer not null default 0,
  created_at     timestamptz not null default now(),
  created_by     uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at     timestamptz not null default now(),
  updated_by     uuid references public.profiles(id) on delete set null
);

create unique index if not exists uq_dw_refs_set_tag
  on public.dw_refs (set_id, upper(btrim(tag))) where tag is not null;

-- ── dw_ref_items (one product inside a reference) ─────────────────────────────
create table if not exists public.dw_ref_items (
  id                  uuid primary key default gen_random_uuid(),
  project_id          uuid not null references public.projects(id) on delete cascade,
  ref_id              uuid not null references public.dw_refs(id) on delete cascade,
  -- identity
  catalog_product_id  uuid references public.product_catalog(id) on delete set null,
  manufacturer        text not null default '',
  model               text not null default '',
  description         text not null default '',
  role                text,                                       -- display, mount, back box… (free text)
  -- quantity
  qty_per_instance    numeric not null default 1 check (qty_per_instance >= 0),
  length              text,                                       -- cables/adapters: 12', 2m
  -- flags
  is_ofe              boolean not null default false,
  by_others           boolean not null default false,
  -- scrub. scrub_code null = computed by the run (VAL / QTY); ADD, REP, OFE,
  -- MISC, BBO are set by the engineer. REM applies to D-Tools lines and is
  -- confirmed through dw_dtools_line_marks.
  scrub_code          text check (scrub_code is null or scrub_code in ('VAL', 'ADD', 'REP', 'REM', 'QTY', 'OFE', 'MISC', 'BBO')),
  replaces_item_key   text,                                       -- REP: 'MANUFACTURER|MODEL' of the D-Tools item replaced
  replaces_reason     text check (replaces_reason is null or replaces_reason in ('discontinued', 'wrong_item', 'better_fit', 'other')),
  keep_note           text,                                       -- keep a discontinued product anyway (e.g. stock on hand)
  validated_by        uuid references public.profiles(id) on delete set null,
  validated_at        timestamptz,
  catalog_status      text check (catalog_status is null or catalog_status in ('current', 'discontinued', 'not_in_catalog')),
  notes               text,                                       -- becomes the D-Tools line note (Phase 2)
  sort_order          integer not null default 0,
  created_at          timestamptz not null default now(),
  created_by          uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at          timestamptz not null default now(),
  updated_by          uuid references public.profiles(id) on delete set null
);

-- ── dw_placements + dw_placement_sheets ───────────────────────────────────────
create table if not exists public.dw_placements (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects(id) on delete cascade,
  ref_id      uuid not null references public.dw_refs(id) on delete cascade,
  typical_id  uuid references public.dw_typicals(id) on delete cascade,
  room_id     uuid references public.dw_rooms(id) on delete cascade,
  count       numeric not null default 1 check (count > 0),
  notes       text,
  created_at  timestamptz not null default now(),
  created_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.profiles(id) on delete set null,
  constraint dw_placements_one_target check (num_nonnulls(typical_id, room_id) = 1)
);

create table if not exists public.dw_placement_sheets (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid not null references public.projects(id) on delete cascade,
  placement_id  uuid not null references public.dw_placements(id) on delete cascade,
  sheet_id      uuid not null references public.dw_sheets(id) on delete cascade,
  created_at    timestamptz not null default now(),
  created_by    uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at    timestamptz not null default now(),
  updated_by    uuid references public.profiles(id) on delete set null,
  unique (placement_id, sheet_id)
);

-- ── dw_dtools_line_marks ──────────────────────────────────────────────────────
-- Engineer marks on D-Tools lines, keyed by manufacturer/model (not SIItemId) so
-- they survive D-Tools edits.
--   not_drawn_keep: legitimately never drawn (licenses, spares, programming).
--   confirm_rem:    engineer confirms removal before every sheet is done.
create table if not exists public.dw_dtools_line_marks (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid not null references public.projects(id) on delete cascade,
  set_id        uuid not null references public.dw_sets(id) on delete cascade,
  manufacturer  text not null default '',
  model         text not null default '',
  mark          text not null check (mark in ('not_drawn_keep', 'confirm_rem')),
  note          text,
  created_at    timestamptz not null default now(),
  created_by    uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at    timestamptz not null default now(),
  updated_by    uuid references public.profiles(id) on delete set null
);

create unique index if not exists uq_dw_dtools_line_marks_item
  on public.dw_dtools_line_marks (set_id, upper(btrim(manufacturer)), upper(btrim(model)));

-- ── Indexes on foreign keys ───────────────────────────────────────────────────
create index if not exists idx_dw_sets_project            on public.dw_sets (project_id);
create index if not exists idx_dw_sheets_set              on public.dw_sheets (set_id, sort_order);
create index if not exists idx_dw_revisions_set           on public.dw_revisions (set_id, sort_order);
create index if not exists idx_dw_revision_sheets_sheet   on public.dw_revision_sheets (sheet_id);
create index if not exists idx_dw_typicals_set            on public.dw_typicals (set_id, sort_order);
create index if not exists idx_dw_rooms_set               on public.dw_rooms (set_id, sort_order);
create index if not exists idx_dw_rooms_typical           on public.dw_rooms (typical_id);
create index if not exists idx_dw_rooms_wiki_room         on public.dw_rooms (wiki_room_id);
create index if not exists idx_dw_room_sheets_sheet       on public.dw_room_sheets (sheet_id);
create index if not exists idx_dw_refs_set                on public.dw_refs (set_id, sort_order);
create index if not exists idx_dw_ref_items_ref           on public.dw_ref_items (ref_id, sort_order);
create index if not exists idx_dw_ref_items_catalog       on public.dw_ref_items (catalog_product_id);
create index if not exists idx_dw_placements_ref          on public.dw_placements (ref_id);
create index if not exists idx_dw_placements_typical      on public.dw_placements (typical_id);
create index if not exists idx_dw_placements_room         on public.dw_placements (room_id);
create index if not exists idx_dw_placement_sheets_sheet  on public.dw_placement_sheets (sheet_id);

-- ── project_id from the parent row ────────────────────────────────────────────
-- Trigger args: parent table, foreign-key column on this table. The parent's
-- project_id always wins, and RLS's WITH CHECK runs on the row after this
-- trigger, so the edit check is against the parent's project.
create or replace function public.dw_fill_project_id()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  parent_id  uuid := (to_jsonb(new) ->> tg_argv[1])::uuid;
  parent_pid uuid;
begin
  execute format('select project_id from public.%I where id = $1', tg_argv[0])
    into parent_pid using parent_id;
  if parent_pid is null then
    raise exception '% % does not exist', tg_argv[0], parent_id;
  end if;
  new.project_id := parent_pid;
  return new;
end;
$$;

-- Stamps updated_at / updated_by on every write.
create or replace function public.dw_stamp()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  return new;
end;
$$;

do $$
declare
  t record;
begin
  for t in
    select * from (values
      ('dw_sheets',            'dw_sets',        'set_id'),
      ('dw_revisions',         'dw_sets',        'set_id'),
      ('dw_revision_sheets',   'dw_revisions',   'revision_id'),
      ('dw_typicals',          'dw_sets',        'set_id'),
      ('dw_rooms',             'dw_sets',        'set_id'),
      ('dw_room_sheets',       'dw_rooms',       'room_id'),
      ('dw_refs',              'dw_sets',        'set_id'),
      ('dw_ref_items',         'dw_refs',        'ref_id'),
      ('dw_placements',        'dw_refs',        'ref_id'),
      ('dw_placement_sheets',  'dw_placements',  'placement_id'),
      ('dw_dtools_line_marks', 'dw_sets',        'set_id')
    ) as v(tbl, parent, fk)
  loop
    execute format('drop trigger if exists %I on public.%I', 'fill_' || t.tbl || '_project_id', t.tbl);
    execute format(
      'create trigger %I before insert or update of %I, project_id on public.%I for each row execute function public.dw_fill_project_id(%L, %L)',
      'fill_' || t.tbl || '_project_id', t.fk, t.tbl, t.parent, t.fk
    );
  end loop;
end $$;

-- ── Stamp + RLS on every table ────────────────────────────────────────────────
do $$
declare
  t text;
begin
  foreach t in array array[
    'dw_sets', 'dw_sheets', 'dw_revisions', 'dw_revision_sheets', 'dw_typicals', 'dw_rooms',
    'dw_room_sheets', 'dw_refs', 'dw_ref_items', 'dw_placements', 'dw_placement_sheets', 'dw_dtools_line_marks'
  ]
  loop
    execute format('drop trigger if exists %I on public.%I', 'stamp_' || t, t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.dw_stamp()', 'stamp_' || t, t);

    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "Authenticated users can view %s" on public.%I', t, t);
    execute format('drop policy if exists "Editors can insert %s" on public.%I', t, t);
    execute format('drop policy if exists "Editors can update %s" on public.%I', t, t);
    execute format('drop policy if exists "Editors can delete %s" on public.%I', t, t);
    execute format(
      'create policy "Authenticated users can view %s" on public.%I for select using (auth.uid() is not null)', t, t);
    execute format(
      'create policy "Editors can insert %s" on public.%I for insert with check (public.dw_can_edit(project_id))', t, t);
    execute format(
      'create policy "Editors can update %s" on public.%I for update using (public.dw_can_edit(project_id)) with check (public.dw_can_edit(project_id))', t, t);
    execute format(
      'create policy "Editors can delete %s" on public.%I for delete using (public.dw_can_edit(project_id))', t, t);
  end loop;
end $$;
