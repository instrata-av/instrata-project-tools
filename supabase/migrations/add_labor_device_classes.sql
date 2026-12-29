-- ============================================================================
-- Auto-Review labor check: device classes
--
-- What each product IS for labor quoting (a 55" display, a small box, a pair of
-- ceiling speakers…), keyed by manufacturer + model. Not a column on
-- product_catalog: the catalog has gaps (QSC, JBL…), and labor still has to be
-- checked on those lines.
--
-- Filled on demand by dtools-review-notes (Product Spec/auto-review-labor-spec.md
-- §4.2): a product the table doesn't know is classified by Claude during the
-- review, saved here, and reused by every later review. A person can correct a
-- class; corrections are source = 'human' and are never overwritten by Claude.
--
-- Run in the Supabase SQL Editor. Safe to re-run.
-- ============================================================================

create table if not exists public.labor_device_classes (
  id                uuid primary key default gen_random_uuid(),
  -- Lookup key: normalizeVendor(manufacturer) / matchKey(model), as in
  -- supabase/functions/dtools-review-notes/classifyDevices.ts.
  manufacturer_key  text not null,
  model_key         text not null,
  manufacturer      text not null,                 -- as first seen, for display
  model             text not null,
  description       text,                          -- as first seen, for display
  product_id        uuid references public.product_catalog(id) on delete set null,

  labor_class       text not null check (labor_class in (
    'display', 'display_mount', 'projector', 'projector_mount', 'projector_screen',
    'speaker_ceiling', 'speaker_pendant', 'speaker_surface',
    'microphone', 'ptz_camera', 'camera',
    'touch_panel', 'tablet_control', 'small_box', 'large_box', 'rack',
    'vc_bar', 'vc_room_kit', 'conferencing_bundle', 'tx_rx_kit',
    'als_transmitter', 'als_antenna', 'als_receiver',
    'accessory', 'cable', 'software', 'no_labor', 'unknown'
  )),
  display_size_in   numeric(5,1) check (display_size_in is null or display_size_in > 0),
  rack_ru           integer      check (rack_ru is null or rack_ru > 0),
  units_per_item    integer not null default 1 check (units_per_item >= 1),  -- 2 = sold as a pair
  smart             boolean not null default false,                         -- counts toward Bench
  signals           text[]  not null default '{}',  -- display, speaker, mic, camera, dsp, control, conferencing, rack

  source            text not null check (source in ('rule', 'ai', 'human')),
  reason            text,                           -- Claude's one-line reason, or the rule
  model_used        text,                           -- Claude model id, for source = 'ai'
  classified_at     timestamptz not null default now(),
  corrected_by      uuid references public.profiles(id) on delete set null,
  corrected_by_name text,
  corrected_at      timestamptz,
  updated_at        timestamptz not null default now(),

  unique (manufacturer_key, model_key)
);

create index if not exists labor_device_classes_source_idx on public.labor_device_classes (source, classified_at desc);
create index if not exists labor_device_classes_product_idx on public.labor_device_classes (product_id);

-- A human correction stamps who made it, from the signed-in user (not trusted
-- from the client). Service-role writes (the edge function) leave it alone.
create or replace function public.labor_device_classes_stamp()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.updated_at := now();
  if new.source = 'human' and auth.uid() is not null then
    new.corrected_by := auth.uid();
    new.corrected_by_name := (select coalesce(full_name, email) from public.profiles where id = auth.uid());
    new.corrected_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists labor_device_classes_stamp on public.labor_device_classes;
create trigger labor_device_classes_stamp
  before insert or update on public.labor_device_classes
  for each row execute function public.labor_device_classes_stamp();

alter table public.labor_device_classes enable row level security;

drop policy if exists "labor_classes_read" on public.labor_device_classes;
create policy "labor_classes_read" on public.labor_device_classes
  for select using (auth.role() = 'authenticated');

-- Corrections from the app: admins (reviewers), same as dtools_review_line_inputs.
-- The edge function writes with the service role, which bypasses RLS.
drop policy if exists "labor_classes_admin_write" on public.labor_device_classes;
create policy "labor_classes_admin_write" on public.labor_device_classes
  for all
  using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
  with check (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- Settings (Settings → Auto-Review). The labor check stays off until
-- labor_check_enabled is set to yes. Code defaults match these values.
insert into public.review_config (key, value, label, data_type) values
  ('labor_check_enabled',          'no',              'Labor check: on (yes/no)',                                   'text'),
  ('labor_install_tolerance_pct',  '15',              'Labor check: install hours tolerance (%)',                   'percent'),
  ('labor_npl_standard',           '1.03',            'Labor check: standard NPL multiplier',                       'number'),
  ('labor_display_mount_min_size', '40',              'Labor check: displays from this size (in) need a mount line', 'number'),
  ('labor_note_accessory_labor',   'no',              'Labor check: note hours on accessories/cables (yes/no)',     'text'),
  ('labor_classify_model',         'claude-opus-5-6', 'Labor check: Claude model that identifies devices',         'text'),
  ('labor_room_tolerance_pct',     '25',              'Labor check: room labor tolerance (%)',                      'percent'),
  ('labor_room_tolerance_min_hrs', '1',               'Labor check: room labor tolerance, at least (hrs)',          'number'),
  ('labor_cabling_high_multiple',  '3',               'Labor check: cabling above this × device count gets a note', 'number'),
  ('labor_mhcc_min_pct',           '2',               'Labor check: MHCC lowest % of room material',                'percent'),
  ('labor_mhcc_max_pct',           '5',               'Labor check: MHCC highest % of room material',               'percent'),
  ('labor_mhcc_flag_above_pct',    '6',               'Labor check: MHCC gets a note only above this % (rounding)', 'percent'),
  ('labor_mhcc_min_material',      '1000',            'Labor check: skip MHCC checks below this room material ($)', 'number')
on conflict (key) do nothing;
