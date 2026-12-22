-- Cutsheet repository cleanup (spec: Product Spec/submittal-revisions-spec.md,
-- Phase B).
--
-- The repository is moving to clean manufacturer sheets only; highlights will
-- live on the submittal line (Phase C). The Repository Markup Audit page can
-- strip live markups (Bluebeam highlights, boxes, notes, ink) from a
-- repository file: the edge function copies the original into
-- /Cutsheets/Archive/{Manufacturer}/ first, then overwrites the file's
-- content in place (same SharePoint item id and path, so every link keeps
-- working). These columns record that, so the audit can show what was
-- cleaned and where the original went.

alter table public.cutsheet_repository
  add column if not exists markups_stripped_at    timestamptz,
  add column if not exists markups_stripped_count int,
  add column if not exists archived_original_path text;
