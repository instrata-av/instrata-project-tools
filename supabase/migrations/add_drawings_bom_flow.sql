-- Drawings + BoM Scrub, round 2: BoM-first workflow (2026-12-15, after Seth's
-- LEGO test). Needs add_drawings_log.sql.
--
--   * Typicals carry their D-Tools count: D-Tools locations read
--     "Final Pack\Medium Meeting Room (Typical of 5)" and their quantities are
--     already x5. room_count is that N; when set it's the typical's room count,
--     otherwise the number of rooms assigned to it.
--   * References generated from a BoM line carry target_count (instances to
--     place); unplaced = target_count - placed instances.
--   * Misc groups can be pulled from one D-Tools room's misc line (its
--     allocation: qty x unit price); itemized products carry unit_cost so the
--     log shows a running total against the allocation.
--   * Line marks gain 'include': put back a line the scrub excludes by rule
--     (S&H, Technical Services).
--
-- No new foreign keys to profiles (see fix_project_member_roles_fks.sql).
-- Safe to re-run.

alter table public.dw_typicals
  add column if not exists room_count      integer check (room_count is null or room_count >= 1),
  add column if not exists dtools_location text,
  add column if not exists building        text;

alter table public.dw_refs
  add column if not exists target_count    numeric check (target_count is null or target_count >= 0),
  add column if not exists alloc_location  text,      -- D-Tools location FullName of the misc line
  add column if not exists alloc_key       text,      -- 'MANUFACTURER|MODEL' of the misc line
  add column if not exists alloc_qty       numeric,
  add column if not exists alloc_amount    numeric;   -- qty x unit price, $

alter table public.dw_ref_items
  add column if not exists unit_cost       numeric check (unit_cost is null or unit_cost >= 0);

alter table public.dw_dtools_line_marks drop constraint if exists dw_dtools_line_marks_mark_check;
alter table public.dw_dtools_line_marks
  add constraint dw_dtools_line_marks_mark_check check (mark in ('not_drawn_keep', 'confirm_rem', 'include'));

create index if not exists idx_dw_typicals_location on public.dw_typicals (set_id, dtools_location);

notify pgrst, 'reload schema';
