-- Change order marks on submittal lines.
--
-- Ticking "Include in package" on a change order (pending or approved) puts
-- its lines into the open Draft revision; unticking takes exactly those
-- changes back out. Each line records what each CO did to it, so the builder
-- and PDF can tag it ("AVCO-1 · Pending") and the change can be undone.
--
-- Shape: a list, one entry per CO that touched the line:
--   [{ "co": "AVCO-1",
--      "qty": 3,                       -- signed: + added, - removed
--      "rooms": [{"room": "Event Space", "qty": 3}],
--      "created": true,                -- the CO created this line
--      "excluded": true }]             -- the CO moved it to Excluded items
-- The CO's status (pending / approved) isn't stored: it's read from the
-- synced change order, so the tag updates when D-Tools approves it.

alter table public.submittal_items
  add column if not exists co_marks jsonb not null default '[]'::jsonb;

-- CO marks are content: frozen with the rest of a submitted revision.
-- Same function as add_cutsheet_highlights.sql, plus co_marks.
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
  or new.cutsheet_highlights is distinct from old.cutsheet_highlights
  or new.co_marks            is distinct from old.co_marks then
    raise exception 'Rev % was submitted and is read-only. Revise it to make changes.', parent_rev
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
