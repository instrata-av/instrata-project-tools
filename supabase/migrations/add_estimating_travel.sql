-- Estimating, Phase 3: the travel calculator (spec §7).
-- Run after add_estimating.sql. Safe to re-run.
--
--   * est_travel: one row per travel block (a crew trip, a programmer visit…).
--     Its inputs and the GSA rates it used are stored; the lines it produces
--     (Hotel, Per Diem, Airfare, Rental Car, Mileage, Travel Hours) are
--     est_items rows with role 'travel' and travel_ref = the block, in the
--     Technical Services location, the way real D-Tools projects carry them.
--   * gsa_perdiem_cache: GSA per diem rates by ZIP and federal fiscal year,
--     written only by the gsa-perdiem edge function (service role).
--   * est_estimates.branch_miles: one-way drive miles from the branch office
--     to the site, typed by the engineer (D-11); drives the 50-mile trigger.
--   * Settings: mileage rate (GSA POV rate, with its effective date), default
--     airfares and rental car rate. Travel margin is est_travel_margin_pct.

alter table public.est_estimates
  add column if not exists branch_miles numeric(8,1) check (branch_miles is null or branch_miles >= 0);

create table if not exists public.est_travel (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references public.projects(id) on delete cascade,
  estimate_id  uuid not null references public.est_estimates(id) on delete cascade,
  label        text not null default 'Travel',
  inputs       jsonb not null default '{}'::jsonb,   -- see lib/estimating/travel.ts TravelInputs
  gsa          jsonb,                               -- rates used: {zip, city, state, fiscalYear, lodging, mie, fetchedAt}
  sort_order   integer not null default 0,
  created_at   timestamptz not null default now(),
  created_by   uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at   timestamptz not null default now(),
  updated_by   uuid references public.profiles(id) on delete set null
);
create index if not exists est_travel_estimate_idx on public.est_travel (estimate_id, sort_order);

drop trigger if exists fill_est_travel_project_id on public.est_travel;
create trigger fill_est_travel_project_id before insert or update of estimate_id, project_id on public.est_travel
  for each row execute function public.est_fill_project_id('est_estimates', 'estimate_id');

drop trigger if exists stamp_est_travel on public.est_travel;
create trigger stamp_est_travel before insert or update on public.est_travel
  for each row execute function public.est_stamp();

alter table public.est_travel enable row level security;
drop policy if exists "Authenticated users can view est_travel" on public.est_travel;
drop policy if exists "Pre-sales can insert est_travel" on public.est_travel;
drop policy if exists "Pre-sales can update est_travel" on public.est_travel;
drop policy if exists "Pre-sales can delete est_travel" on public.est_travel;
create policy "Authenticated users can view est_travel" on public.est_travel for select using (auth.uid() is not null);
create policy "Pre-sales can insert est_travel" on public.est_travel for insert with check (public.est_can_edit(project_id));
create policy "Pre-sales can update est_travel" on public.est_travel for update using (public.est_can_edit(project_id)) with check (public.est_can_edit(project_id));
create policy "Pre-sales can delete est_travel" on public.est_travel for delete using (public.est_can_edit(project_id));

-- Travel lines point at their block; deleting the block deletes its lines.
-- (travel_ref existed since add_estimating.sql without a foreign key.)
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'est_items_travel_ref_fkey') then
    alter table public.est_items
      add constraint est_items_travel_ref_fkey foreign key (travel_ref) references public.est_travel(id) on delete cascade;
  end if;
end $$;
create index if not exists est_items_travel_ref_idx on public.est_items (travel_ref) where travel_ref is not null;

create table if not exists public.gsa_perdiem_cache (
  zip          text not null check (zip ~ '^\d{5}$'),
  fiscal_year  integer not null check (fiscal_year between 2000 and 2100),
  city         text,
  county       text,
  state        text,
  standard_rate boolean not null default false,
  lodging      jsonb not null,          -- {"1": 131, … "12": 131} by calendar month
  mie          numeric(8,2) not null,   -- meals and incidental expenses per full day
  fetched_at   timestamptz not null default now(),
  primary key (zip, fiscal_year)
);
alter table public.gsa_perdiem_cache enable row level security;
drop policy if exists "Authenticated users can view gsa_perdiem_cache" on public.gsa_perdiem_cache;
create policy "Authenticated users can view gsa_perdiem_cache" on public.gsa_perdiem_cache for select using (auth.uid() is not null);
-- No write policy: only the gsa-perdiem edge function (service role) writes.

insert into public.review_config (key, value, label, data_type) values
  ('est_mileage_rate',           '0.76',       'Estimating: mileage rate ($/mile, GSA POV rate)', 'number'),
  ('est_mileage_rate_effective', '2026-07-01', 'Estimating: mileage rate effective date (GSA FTR bulletin)', 'text'),
  ('est_airfare_east',           '300',        'Estimating: default airfare, East ($ per round trip)', 'number'),
  ('est_airfare_west',           '600',        'Estimating: default airfare, West ($ per round trip)', 'number'),
  ('est_rental_car_day',         '55',         'Estimating: rental car ($ per day)', 'number')
on conflict (key) do nothing;
