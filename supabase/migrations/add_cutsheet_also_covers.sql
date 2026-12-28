-- Phase G (spec §10.5): a family sheet can cover several models, e.g. one
-- Samsung QB sheet for the QB43C, QB55C, QB65C and QB75C, or one Netgear
-- M4250 sheet for the whole switch family and its accessories.
--
-- also_covers lists the other models (same manufacturer) the sheet covers.
-- Auto-attach matches a line's model against model_number first, then
-- against also_covers, with the same tolerant rules. Admins edit it (the
-- existing cutsheet_repository_admin_write policy covers the column).

alter table public.cutsheet_repository
  add column if not exists also_covers text[] not null default '{}';
