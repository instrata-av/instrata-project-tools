-- RFIs raised from the submittal builder.
--
-- A line item's Notes button now opens a modal with a Notes | RFI toggle. An
-- RFI logged there is a normal project RFI (next number, tracked in the RFI
-- log) that also links back to the submittal line it was raised on, so the
-- line shows an "open RFI" chip and the RFI prints under the item on the
-- submittal PDF.
--
-- submittal_item_id: the submittal line the RFI was raised on. ON DELETE SET
--   NULL so permanently deleting a line never deletes the RFI. Populate-from-
--   BoM (which deletes and re-creates every line) re-points these links to
--   the rebuilt line by manufacturer + model + OFE.
--
-- product_label: the product as display text ("JBL Control 26C/T"). Set for
--   a custom product (one that isn't in the BoM, so product_ref stays null)
--   and also snapshotted when a BoM product is picked, so the RFI still reads
--   correctly if a DTools re-sync replaces the BoM row product_ref points at.
--
-- Deploy order: apply this migration BEFORE the app/MCP code that writes
-- these columns (PostgREST rejects writes naming an unknown column).

alter table public.rfis
  add column if not exists submittal_item_id uuid references public.submittal_items(id) on delete set null,
  add column if not exists product_label text;

create index if not exists idx_rfis_submittal_item on public.rfis (submittal_item_id)
  where submittal_item_id is not null;
