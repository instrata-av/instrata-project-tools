-- Soft-remove for submittal line items.
--
-- The trash button on a line item used to hard-delete the row, so a misclick
-- lost the item's cutsheet, room quantities, notes and approval state. Now it
-- stamps removed_at instead: the item drops out of the active list, the PDF
-- export and the MCP tools, and shows in the submittal's "Excluded items"
-- section with a Restore button. Restoring clears removed_at.
--
-- removed_by_name is display text (the remover's full name at the time), not
-- a profiles FK: submittal_items already has approval_changed_by → profiles,
-- and a second profiles FK would make PostgREST embeds ambiguous (PGRST201).
--
-- Populate-from-BoM carries removed_at/removed_by_name over to the rebuilt
-- row when the same manufacturer+model+OFE comes back from the BoM, so a
-- removed item stays removed across a repopulate.
--
-- Deploy order: apply this migration BEFORE the app/MCP code that writes
-- these columns (PostgREST rejects writes naming an unknown column).

alter table public.submittal_items
  add column if not exists removed_at timestamptz,
  add column if not exists removed_by_name text;
