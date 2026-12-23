-- Phase C: the highlight layer. Cutsheet highlights belong to a submittal
-- line, not to the repository file, and are drawn onto a copy of the sheet
-- only when the package PDF is built.
--
-- Shape (null = no highlights):
--   {
--     "fileRef": "<SharePoint item id>"      -- the file they were drawn on
--                | "file:<storage url>"        (legacy uploads),
--     "boxes": [
--       { "page": 1, "x": 0.12, "y": 0.40, "w": 0.30, "h": 0.03,
--         "source": "manual" | "auto" | "imported" }
--     ]
--   }
-- Boxes are in 0-1 coordinates of the page's crop box, PDF orientation
-- (origin bottom-left, unrotated), so they survive zoom and page size.
--
-- fileRef is the SharePoint item id rather than an eTag: approving a staged
-- upload moves the file but keeps its item id, and the markup strip rewrites
-- the file in place without moving anything on the page. Both keep the
-- highlights valid. Pointing the line at a different file (duplicate, new
-- upload, another repository row) changes the id, and the app then asks the
-- user to check the highlights instead of printing them in the wrong place.

alter table public.submittal_items
  add column if not exists cutsheet_highlights jsonb;

-- Highlights are content: frozen with the rest of a submitted revision.
-- Same function as add_submittal_revisions.sql, plus cutsheet_highlights.
create or replace function public.submittal_items_freeze_guard()
returns trigger language plpgsql as $$
declare
  parent_status text;
  parent_rev    int;
  sid           uuid := coalesce(new.submittal_id, old.submittal_id);
begin
  select status, rev_number into parent_status, parent_rev
    from public.submittals where id = sid;
  -- Parent gone (cascade from a project or draft delete) or still Draft: allow.
  if parent_status is null or parent_status = 'Draft' then
    return coalesce(new, old);
  end if;

  if tg_op in ('INSERT', 'DELETE') then
    raise exception 'Rev % was submitted and is read-only. Revise it to make changes.', parent_rev
      using errcode = 'check_violation';
  end if;

  if new.submittal_id        is distinct from old.submittal_id
  or new.manufacturer        is distinct from old.manufacturer
  or new.model               is distinct from old.model
  or new.description         is distinct from old.description
  or new.category            is distinct from old.category
  or new.qty                 is distinct from old.qty
  or new.notes               is distinct from old.notes
  or new.locations           is distinct from old.locations
  or new.sort_order          is distinct from old.sort_order
  or new.owner_furnished     is distinct from old.owner_furnished
  or new.removed_at          is distinct from old.removed_at
  or new.from_bom            is distinct from old.from_bom
  or new.cutsheet_highlights is distinct from old.cutsheet_highlights then
    raise exception 'Rev % was submitted and is read-only. Revise it to make changes.', parent_rev
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
