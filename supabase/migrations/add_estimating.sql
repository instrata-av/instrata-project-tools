-- Estimating (pre-sales), Phase 1: estimates, locations, lines, item labor,
-- region labor rates, calc defaults and the custom-product quote bucket.
-- Spec: Product Spec/estimating-spec.md §5.
--
-- Rules:
--   * One est_items row = one D-Tools line (spec §5.3), so push and pull map
--     1:1 later. dtools_si_item_id is the round-trip key; D-Tools line CF16
--     carries est_items.id (D-5).
--   * Nothing references project_bom_items (rebuilt on every D-Tools sync) or
--     product_catalog by foreign key (the catalog is re-imported); catalog
--     links are checked in the app.
--   * One estimate per project (D-2).
--   * Qty in a "Typical of N" location is per room; D-Tools gets qty × N (D-4).
--   * Enums are text + CHECK (house style). Every child row carries
--     project_id, copied from its parent by trigger.
--   * Access (D-10): everyone signed in reads; the project's pre-sales
--     engineer(s) and admins write. A team member who isn't one can assign
--     themselves the role first (project_member_roles is team-writable).
--   * Instrata is the only company name written anywhere (no legacy names).
--
-- Safe to re-run.

-- ── Access helper ─────────────────────────────────────────────────────────────
create or replace function public.est_can_edit(_project_id uuid)
returns boolean
language sql security definer stable set search_path = public
as $$
  select public.is_admin()
      or public.has_project_role(_project_id, 'pre_sales_engineer');
$$;

revoke all on function public.est_can_edit(uuid) from public, anon;
grant execute on function public.est_can_edit(uuid) to authenticated, service_role;

-- ── Regions (business units, D-13) ────────────────────────────────────────────
-- Business unit = region, as Salesforce Opportunity.Business_Unit__c stores it.
-- labor_adjustment_pct mirrors the D-Tools template's labor adjustment so
-- estimate hours tie to D-Tools (spec §4; confirm per region in sandbox T7).
create table if not exists public.est_regions (
  key                  text primary key,                 -- 'Southeast'
  label                text not null,
  pt_business_unit     text,                             -- projects.business_unit value ('Instrata SE')
  labor_adjustment_pct numeric(6,3) not null default 0 check (labor_adjustment_pct >= 0),
  dtools_template      text,
  sort_order           integer not null default 0,
  active               boolean not null default true,
  updated_at           timestamptz not null default now(),
  updated_by           uuid references public.profiles(id) on delete set null
);

insert into public.est_regions (key, label, pt_business_unit, sort_order) values
  ('Southeast',    'Southeast',    'Instrata SE', 1),
  ('Southwest',    'Southwest',    'Instrata SW', 2),
  ('Northeast',    'Northeast',    'Instrata NE', 3),
  ('Mid-Atlantic', 'Mid-Atlantic', 'Instrata MA', 4),
  ('Louisiana',    'Louisiana',    null,          5)
on conflict (key) do nothing;

-- ── Labor rates per region (D-9) ──────────────────────────────────────────────
-- Seeded from the bid-pipeline rules (Product Spec/labor-estimating-rules.md
-- §13) and real D-Tools templates (Install, Travel Hours). Admins adjust them
-- in Settings; each estimate copies them at Generate (est_estimates.rates).
create table if not exists public.est_labor_rates (
  id          uuid primary key default gen_random_uuid(),
  region      text not null references public.est_regions(key) on update cascade on delete cascade,
  labor_type  text not null check (btrim(labor_type) <> ''),
  unit_cost   numeric(12,4) not null check (unit_cost >= 0),
  unit_price  numeric(12,4) not null check (unit_price >= 0),
  sort_order  integer not null default 0,
  active      boolean not null default true,
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.profiles(id) on delete set null,
  unique (region, labor_type)
);

insert into public.est_labor_rates (region, labor_type, unit_cost, unit_price, sort_order)
select r.key, v.labor_type, v.unit_cost, v.unit_price, v.sort_order
from public.est_regions r
cross join (values
  ('Install',       56.65,  103.00, 1),
  ('Bench',         60.30,  145.00, 2),
  ('Cabling',       51.55,   97.85, 3),
  ('Commissioning', 60.30,  145.00, 4),
  ('Programming',   60.30,  145.00, 5),
  ('Engineering',   60.30,  145.00, 6),
  ('Mobilization',  51.55,   97.85, 7),
  ('Training',      60.30,  145.00, 8),
  ('Travel Hours',  50.05,   95.00, 9)
) as v(labor_type, unit_cost, unit_price, sort_order)
on conflict (region, labor_type) do nothing;

-- ── Calc defaults (spec §3.4, §3.7, §7), percent values like other review_config keys
insert into public.review_config (key, value, label, data_type) values
  ('est_default_margin_pct',   '30',    'Estimating: default equipment margin (%)',          'percent'),
  ('est_misc_cost_pct',        '5',     'Estimating: Misc cost (% of location equipment cost)', 'percent'),
  ('est_misc_margin_pct',      '30',    'Estimating: Misc margin (%)',                        'percent'),
  ('est_sh_cost_pct',          '5',     'Estimating: S&H cost (% of location equipment price)', 'percent'),
  ('est_sh_price_pct',         '6.5',   'Estimating: S&H price (% of location equipment price)', 'percent'),
  ('est_protect_cost_pct',     '5.75',  'Estimating: Premier Protect cost (% of equipment price)', 'percent'),
  ('est_protect_price_pct',    '19.17', 'Estimating: Premier Protect price (% of equipment price)', 'percent'),
  ('est_travel_margin_pct',    '20',    'Estimating: travel margin (%)',                      'percent')
on conflict (key) do nothing;

-- ── est_estimates ─────────────────────────────────────────────────────────────
create table if not exists public.est_estimates (
  id                     uuid primary key default gen_random_uuid(),
  project_id             uuid not null unique references public.projects(id) on delete cascade, -- D-2
  revision               integer not null default 0,
  status                 text not null default 'setup' check (status in ('setup', 'draft')),
  setup                  jsonb,                                   -- wizard step + draft values
  client_name            text not null default '',
  project_name           text not null default '',
  estimate_number        text not null default '',
  salesperson_name       text not null default '',
  salesperson_email      text,
  salesperson_sf_user_id text,
  presales_engineer_id   uuid references public.profiles(id) on delete set null,
  site_address           jsonb,                                   -- {street1, street2, city, state, zip, country}
  billing_address        jsonb,
  business_unit          text references public.est_regions(key) on update cascade,
  branch                 text,
  client_contact         jsonb,                                   -- {name, email, phone, sfContactId}
  field_sources          jsonb not null default '{}'::jsonb,      -- {clientName:'sf'|'project'|'dtools'|'manual', …}
  sf_opportunity_id      text,
  rates                  jsonb,                                   -- labor + calc rates in use (seeded at Generate)
  dtools_project_id      text,
  dtools_linked_at       timestamptz,
  dtools_last_pull_at    timestamptz,
  dtools_last_push_at    timestamptz,
  dtools_approved        boolean not null default false,
  generated_at           timestamptz,
  notes                  text,
  created_at             timestamptz not null default now(),
  created_by             uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at             timestamptz not null default now(),
  updated_by             uuid references public.profiles(id) on delete set null
);

-- ── est_locations ─────────────────────────────────────────────────────────────
create table if not exists public.est_locations (
  id                  uuid primary key default gen_random_uuid(),
  project_id          uuid not null references public.projects(id) on delete cascade,
  estimate_id         uuid not null references public.est_estimates(id) on delete cascade,
  parent_id           uuid references public.est_locations(id) on delete cascade,
  depth               smallint not null default 0 check (depth between 0 and 5), -- base + up to 5 sublocations
  name                text not null check (btrim(name) <> ''),
  typical_count       integer not null default 1 check (typical_count >= 1),
  kind                text not null default 'room' check (kind in ('room', 'labor_services', 'technical_services')),
  sort_order          integer not null default 0,
  dtools_location_id  text,
  dtools_full_name    text,
  created_at          timestamptz not null default now(),
  created_by          uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at          timestamptz not null default now(),
  updated_by          uuid references public.profiles(id) on delete set null
);
create index if not exists est_locations_estimate_idx on public.est_locations (estimate_id, sort_order);
create unique index if not exists est_locations_one_system_kind
  on public.est_locations (estimate_id, kind) where kind <> 'room';

-- ── est_items: one row = one D-Tools line ─────────────────────────────────────
create table if not exists public.est_items (
  id                  uuid primary key default gen_random_uuid(),
  project_id          uuid not null references public.projects(id) on delete cascade,
  estimate_id         uuid not null references public.est_estimates(id) on delete cascade,
  -- NO ACTION (not RESTRICT): deleting a location that still has lines fails,
  -- but deleting the whole estimate cascades both in one statement.
  location_id         uuid not null references public.est_locations(id) on delete no action,
  role                text not null check (role in (
                        'equipment', 'custom', 'location_labor', 'project_labor', 'calc_misc', 'calc_sh',
                        'travel', 'warranty_workmanship', 'warranty_protect')),
  dtools_type_id      smallint check (dtools_type_id between 1 and 5),
  labor_type          text,                                       -- standalone labor rows
  catalog_product_id  uuid,                                       -- no FK: catalog is re-imported
  manufacturer        text not null default '',
  model               text not null default '',
  part_number         text,
  description         text not null default '',
  qty                 numeric(12,4) not null default 1 check (qty >= 0), -- per room in typicals; hours on labor rows
  unit_cost           numeric(14,4) check (unit_cost >= 0),
  unit_price          numeric(14,4) check (unit_price >= 0),
  priced_from         text,
  priced_on           date,
  is_ofe              boolean not null default false,
  is_optional         boolean not null default false,
  exclude_from_calcs  boolean not null default false,
  non_billable        boolean not null default false,
  no_labor            boolean not null default false,
  calc                jsonb,                                      -- calc items: {costPct, pricePct|marginPct, base}
  included            boolean not null default true,              -- Premier Protect on/off
  attachment_path     text,                                       -- estimate-quotes bucket
  attachment_name     text,
  approval_status     text not null default 'not_required'
                      check (approval_status in ('not_required', 'pending', 'approved', 'rejected')),
  approved_by         uuid references public.profiles(id) on delete set null,
  approved_at         timestamptz,
  approval_note       text,
  travel_ref          uuid,
  phase               text,
  system_ref          text,
  notes               text,
  sort_order          integer not null default 0,
  dtools_si_item_id   text,
  dtools_base         jsonb,
  dtools_synced_at    timestamptz,
  dtools_extra        jsonb,
  created_at          timestamptz not null default now(),
  created_by          uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at          timestamptz not null default now(),
  updated_by          uuid references public.profiles(id) on delete set null
);
create index if not exists est_items_estimate_idx on public.est_items (estimate_id, location_id, sort_order);
create index if not exists est_items_location_idx on public.est_items (location_id);
create unique index if not exists est_items_si_item_uniq
  on public.est_items (estimate_id, dtools_si_item_id) where dtools_si_item_id is not null;

-- ── est_item_labor: D-Tools ItemLaborTypes[] on a line ────────────────────────
create table if not exists public.est_item_labor (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references public.projects(id) on delete cascade,
  item_id         uuid not null references public.est_items(id) on delete cascade,
  labor_type      text not null check (btrim(labor_type) <> ''),
  hours_per_unit  numeric(10,4) not null default 0 check (hours_per_unit >= 0),
  summary         text not null default '',
  sort_order      integer not null default 0,
  created_at      timestamptz not null default now(),
  created_by      uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at      timestamptz not null default now(),
  updated_by      uuid references public.profiles(id) on delete set null
);
create index if not exists est_item_labor_item_idx on public.est_item_labor (item_id, sort_order);

-- ── Triggers ──────────────────────────────────────────────────────────────────
-- Copies project_id from the parent row so a client can't attach a row to
-- another project's estimate (the edit check then runs on the right project).
create or replace function public.est_fill_project_id()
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

create or replace function public.est_stamp()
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

-- Location tree: parent in the same estimate, depth = parent depth + 1 (max 5),
-- no cycles; system locations stay at the top level.
create or replace function public.est_location_tree()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  p record;
  cur uuid;
  hops int := 0;
begin
  if new.parent_id is null then
    new.depth := 0;
    return new;
  end if;
  if new.kind <> 'room' then
    raise exception 'System locations can''t be nested';
  end if;
  select estimate_id, depth, kind into p from public.est_locations where id = new.parent_id;
  if not found or p.estimate_id <> new.estimate_id then
    raise exception 'Parent location is not in this estimate';
  end if;
  if p.kind <> 'room' then
    raise exception 'Locations can''t be nested under a system location';
  end if;
  if p.depth >= 5 then
    raise exception 'A location can have at most 5 sublocation levels';
  end if;
  cur := new.parent_id;
  while cur is not null loop
    if cur = new.id then raise exception 'A location can''t be moved under itself'; end if;
    hops := hops + 1;
    exit when hops > 10;
    select parent_id into cur from public.est_locations where id = cur;
  end loop;
  new.depth := p.depth + 1;
  return new;
end;
$$;

drop trigger if exists est_location_tree on public.est_locations;
create trigger est_location_tree before insert or update of parent_id, kind on public.est_locations
  for each row execute function public.est_location_tree();

-- Moving a location re-checks its subtree: touching each child's parent_id
-- re-runs est_location_tree, which recomputes depth (and fails past 5 levels).
create or replace function public.est_location_subtree()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- A child's depth changes when its parent moves; recurse on that too, so
  -- grandchildren are re-checked.
  if new.parent_id is distinct from old.parent_id or new.depth is distinct from old.depth then
    update public.est_locations set parent_id = parent_id where parent_id = new.id;
  end if;
  return null;
end;
$$;

drop trigger if exists est_location_subtree on public.est_locations;
create trigger est_location_subtree after update of parent_id on public.est_locations
  for each row execute function public.est_location_subtree();

-- A line's location must belong to the same estimate.
create or replace function public.est_item_location_check()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not exists (select 1 from public.est_locations where id = new.location_id and estimate_id = new.estimate_id) then
    raise exception 'Location is not in this estimate';
  end if;
  return new;
end;
$$;

drop trigger if exists est_item_location_check on public.est_items;
create trigger est_item_location_check before insert or update of location_id, estimate_id on public.est_items
  for each row execute function public.est_item_location_check();

do $$
declare
  t record;
begin
  for t in
    select * from (values
      ('est_locations',  'est_estimates', 'estimate_id'),
      ('est_items',      'est_estimates', 'estimate_id'),
      ('est_item_labor', 'est_items',     'item_id')
    ) as v(tbl, parent, fk)
  loop
    execute format('drop trigger if exists %I on public.%I', 'fill_' || t.tbl || '_project_id', t.tbl);
    execute format(
      'create trigger %I before insert or update of %I, project_id on public.%I for each row execute function public.est_fill_project_id(%L, %L)',
      'fill_' || t.tbl || '_project_id', t.fk, t.tbl, t.parent, t.fk
    );
  end loop;
end $$;

-- ── Stamp + RLS ───────────────────────────────────────────────────────────────
do $$
declare
  t text;
begin
  foreach t in array array['est_estimates', 'est_locations', 'est_items', 'est_item_labor'] loop
    execute format('drop trigger if exists %I on public.%I', 'stamp_' || t, t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.est_stamp()', 'stamp_' || t, t);

    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "Authenticated users can view %s" on public.%I', t, t);
    execute format('drop policy if exists "Pre-sales can insert %s" on public.%I', t, t);
    execute format('drop policy if exists "Pre-sales can update %s" on public.%I', t, t);
    execute format('drop policy if exists "Pre-sales can delete %s" on public.%I', t, t);
    execute format(
      'create policy "Authenticated users can view %s" on public.%I for select using (auth.uid() is not null)', t, t);
    execute format(
      'create policy "Pre-sales can insert %s" on public.%I for insert with check (public.est_can_edit(project_id))', t, t);
    execute format(
      'create policy "Pre-sales can update %s" on public.%I for update using (public.est_can_edit(project_id)) with check (public.est_can_edit(project_id))', t, t);
    execute format(
      'create policy "Pre-sales can delete %s" on public.%I for delete using (public.est_can_edit(project_id))', t, t);
  end loop;
end $$;

-- Regions and rates: everyone signed in reads; admins write.
do $$
declare
  t text;
begin
  foreach t in array array['est_regions', 'est_labor_rates'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "Authenticated users can view %s" on public.%I', t, t);
    execute format('drop policy if exists "Admins can manage %s" on public.%I', t, t);
    execute format(
      'create policy "Authenticated users can view %s" on public.%I for select using (auth.uid() is not null)', t, t);
    execute format(
      'create policy "Admins can manage %s" on public.%I for all using (public.is_admin()) with check (public.is_admin())', t, t);
  end loop;
end $$;

-- ── Custom-product quote files (D-12) ─────────────────────────────────────────
-- Private bucket at {project_id}/{item_id}/{uuid}.{ext}. PDF quotes or portal
-- screenshots. Copied to SharePoint project files at "send to client" (Phase 6).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('estimate-quotes', 'estimate-quotes', false, 20971520,
        array['application/pdf', 'image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Authenticated users can read estimate quotes" on storage.objects;
create policy "Authenticated users can read estimate quotes"
  on storage.objects for select
  using (bucket_id = 'estimate-quotes' and auth.uid() is not null);

drop policy if exists "Pre-sales can upload estimate quotes" on storage.objects;
create policy "Pre-sales can upload estimate quotes"
  on storage.objects for insert
  with check (
    bucket_id = 'estimate-quotes'
    and public.est_can_edit((string_to_array(name, '/'))[1]::uuid)
  );

drop policy if exists "Pre-sales can delete estimate quotes" on storage.objects;
create policy "Pre-sales can delete estimate quotes"
  on storage.objects for delete
  using (
    bucket_id = 'estimate-quotes'
    and public.est_can_edit((string_to_array(name, '/'))[1]::uuid)
  );
