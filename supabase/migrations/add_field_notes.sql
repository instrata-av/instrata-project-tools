-- Field notes (Wiki Notes phase 2): photos on project notes, for the /field PWA.
-- Spec: Product Spec/wiki-notes-spec.md §9. Needs add_wiki_notes.sql and add_project_files.sql.
--
--   project_note_photos   one row per photo on a note: the phone-sized copy in the
--                         note-photos bucket (what Claude reads and the wiki shows), and
--                         the SharePoint original once uploaded (project_files row)
--   note-photos bucket    private; read for signed-in users, write for project members,
--                         keyed by the first path folder = project id
--
-- Same rules as the rest of the wiki: everyone signed in reads, project members write.
-- Safe to re-run.

create table if not exists public.project_note_photos (
  id               uuid primary key default gen_random_uuid(),
  note_id          uuid not null references public.project_notes(id) on delete cascade,
  project_id       uuid not null references public.projects(id) on delete cascade,
  storage_path     text not null unique check (char_length(storage_path) <= 500),
  project_file_id  uuid references public.project_files(id) on delete set null,
  filename         text check (char_length(filename) <= 300),
  width            int,
  height           int,
  sort_order       int not null default 0,
  created_by       uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at       timestamptz not null default now()
);
create index if not exists idx_project_note_photos_note on public.project_note_photos (note_id, sort_order);

alter table public.project_note_photos enable row level security;
revoke all on public.project_note_photos from anon;
grant select, insert, update, delete on public.project_note_photos to authenticated;

drop policy if exists "Authenticated users can view note photos" on public.project_note_photos;
create policy "Authenticated users can view note photos" on public.project_note_photos
  for select to authenticated using (true);

drop policy if exists "Members can add note photos" on public.project_note_photos;
create policy "Members can add note photos" on public.project_note_photos
  for insert to authenticated with check (public.is_project_member(project_id));

drop policy if exists "Members can update note photos" on public.project_note_photos;
create policy "Members can update note photos" on public.project_note_photos
  for update to authenticated
  using (public.is_project_member(project_id)) with check (public.is_project_member(project_id));

drop policy if exists "Members can delete note photos" on public.project_note_photos;
create policy "Members can delete note photos" on public.project_note_photos
  for delete to authenticated using (public.is_project_member(project_id));

-- ── note-photos bucket: phone-sized copies (≤ 1568 px JPEG) ──────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('note-photos', 'note-photos', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])  -- 10 MB
on conflict (id) do nothing;

-- Path: {project_id}/{note_id}/{uuid}.jpg. The first folder decides membership.
create or replace function public.note_photo_project(p_name text)
returns uuid
language sql
stable
set search_path = public
as $$
  select case
    when (storage.foldername(p_name))[1] ~ '^[0-9a-fA-F-]{36}$' then ((storage.foldername(p_name))[1])::uuid
  end;
$$;

drop policy if exists "Signed-in users can view note photos" on storage.objects;
create policy "Signed-in users can view note photos" on storage.objects
  for select to authenticated
  using (bucket_id = 'note-photos');

drop policy if exists "Members can upload note photos" on storage.objects;
create policy "Members can upload note photos" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'note-photos' and public.is_project_member(public.note_photo_project(name)));

drop policy if exists "Members can delete note photos" on storage.objects;
create policy "Members can delete note photos" on storage.objects
  for delete to authenticated
  using (bucket_id = 'note-photos' and public.is_project_member(public.note_photo_project(name)));
