-- RFI image attachments.
--
-- Images live in a private `rfi-attachments` bucket at {project_id}/{uuid}.{ext}
-- and are listed in the existing rfis.attachments jsonb column
-- ([{id, rfiId, filePath, fileName, mimeType, width, height}]).
-- The app downscales/re-encodes to PNG or JPEG before upload, so the bucket
-- only accepts those two types (10 MB cap as a backstop).
--
-- Access mirrors the rest of project storage (open_project_view_access.sql):
-- any signed-in user can view; only project members can add or remove.
-- Idempotent: safe to re-run.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('rfi-attachments', 'rfi-attachments', false, 10485760, array['image/png', 'image/jpeg'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Authenticated users can read rfi attachments" on storage.objects;
create policy "Authenticated users can read rfi attachments"
  on storage.objects for select
  using (bucket_id = 'rfi-attachments' and auth.uid() is not null);

drop policy if exists "Project members can upload rfi attachments" on storage.objects;
create policy "Project members can upload rfi attachments"
  on storage.objects for insert
  with check (
    bucket_id = 'rfi-attachments'
    and public.is_project_member((string_to_array(name, '/'))[1]::uuid)
  );

drop policy if exists "Project members can delete rfi attachments" on storage.objects;
create policy "Project members can delete rfi attachments"
  on storage.objects for delete
  using (
    bucket_id = 'rfi-attachments'
    and public.is_project_member((string_to_array(name, '/'))[1]::uuid)
  );
