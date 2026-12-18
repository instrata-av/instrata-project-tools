-- My Day: personal projects ("My projects").
-- Roadmap: Product Spec/my-day-roadmap.md, section 2.12.
--
-- Your own initiatives, separate from jobs (public.projects): "Project Tools
-- rollout", "2027 AVSS kickoff". Created on My Day; each has a name and an
-- optional start and end date, its own task list, and any My Day items you add
-- to it. Its progress = done / (project tasks + linked My Day items, not counting
-- dismissed items).
--
--   my_projects          name, start_date, end_date, archived_at. Owner-only.
--   my_project_tasks     tasks typed in on the project. Owner-only. They don't go
--                        onto the daily worklist.
--   worklist_items       my_project_id: a My Day item you added to one of your
--                        projects. Separate from project_id (a job), so an item can
--                        sit in both.
--   worklist_guard_my_project()  the morning run can never set or change
--                        my_project_id, and a link must point at your own project.
--
-- Additive. Run in the Supabase SQL Editor after add_worklist_projects.sql.
-- Safe to re-run.

-- ── my_projects ───────────────────────────────────────────────────────────────
create table if not exists public.my_projects (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  name         text not null check (btrim(name) <> '' and char_length(name) <= 120),
  start_date   date,
  end_date     date,
  archived_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint my_projects_dates check (start_date is null or end_date is null or end_date >= start_date)
);

create index if not exists idx_my_projects_user on public.my_projects (user_id, created_at);

-- ── my_project_tasks ──────────────────────────────────────────────────────────
create table if not exists public.my_project_tasks (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  project_id  uuid not null references public.my_projects(id) on delete cascade,
  title       text not null check (btrim(title) <> '' and char_length(title) <= 300),
  due         date,
  done_at     timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists idx_my_project_tasks_project on public.my_project_tasks (project_id, created_at);

drop trigger if exists set_updated_at on public.my_projects;
create trigger set_updated_at before update on public.my_projects
  for each row execute function public.set_updated_at();
drop trigger if exists set_updated_at on public.my_project_tasks;
create trigger set_updated_at before update on public.my_project_tasks
  for each row execute function public.set_updated_at();

-- ── worklist_items: the link ──────────────────────────────────────────────────
alter table public.worklist_items
  add column if not exists my_project_id uuid references public.my_projects(id) on delete set null;

create index if not exists idx_worklist_items_my_project
  on public.worklist_items (my_project_id) where my_project_id is not null;

-- ── RLS: owner-only ───────────────────────────────────────────────────────────
alter table public.my_projects      enable row level security;
alter table public.my_project_tasks enable row level security;
revoke all on public.my_projects      from anon, authenticated;
revoke all on public.my_project_tasks from anon, authenticated;
grant select, insert, update, delete on public.my_projects      to authenticated;
grant select, insert, update, delete on public.my_project_tasks to authenticated;

drop policy if exists "Owner manages own my_projects" on public.my_projects;
create policy "Owner manages own my_projects" on public.my_projects
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- A task must belong to one of your own projects.
drop policy if exists "Owner manages own my_project_tasks" on public.my_project_tasks;
create policy "Owner manages own my_project_tasks" on public.my_project_tasks
  for all to authenticated
  using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and exists (select 1 from public.my_projects p where p.id = project_id and p.user_id = auth.uid())
  );

-- ── Guard: only you add items to your projects ───────────────────────────────
-- BEFORE trigger. While the briefing writer flag is set (save_briefing,
-- save_work_tags, save_reviewed), my_project_id keeps its old value. A link must
-- point at a project owned by the item's owner (a foreign key alone would accept
-- anyone's project id).
create or replace function public.worklist_guard_my_project()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(current_setting('worklist.writer', true), '') = 'briefing' then
    if tg_op = 'INSERT' then
      new.my_project_id := null;
    else
      new.my_project_id := old.my_project_id;
    end if;
  end if;

  if new.my_project_id is not null
     and (tg_op = 'INSERT' or new.my_project_id is distinct from old.my_project_id)
     and not exists (select 1 from public.my_projects p where p.id = new.my_project_id and p.user_id = new.user_id) then
    raise exception 'my_project_id must be one of your own projects' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists worklist_guard_my_project on public.worklist_items;
create trigger worklist_guard_my_project before insert or update on public.worklist_items
  for each row execute function public.worklist_guard_my_project();

-- ── Realtime: the My projects card follows changes from other tabs ───────────
do $$
declare
  t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['my_projects', 'my_project_tasks'] loop
      if not exists (
        select 1 from pg_publication_tables
         where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
      ) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;
