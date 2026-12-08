-- Schedule & Milestones, rebuilt (branch feature/project-tasks, 2026-12-08).
--
--   project_schedule_items  one row per milestone, deliverable or task on a project.
--                           The Schedule & Milestones page lists them, draws the Gantt
--                           and calendar from them, and pastes rows in from Excel.
--
--   kind      milestone   a dated checkpoint (diamond on the Gantt)
--             deliverable something we produce and send for review (bar, review statuses)
--             task        work with a start and a finish (bar, done / not done)
--   category  optional grouping: design, submittals, procurement, install,
--             programming, commissioning, closeout, other
--   status    not_started, in_progress, internal_review, issued, approved,
--             revise_resubmit, complete. "Done" is approved or complete; the trigger
--             stamps completed_on when a row gets there and clears it if it leaves.
--             Overdue / at risk are computed on the page from due_date, never stored.
--   owners    owner_ids (Project Tools users, any number) plus external_owner, free
--             text for whoever outside Instrata holds the ball (GC, consultant, owner IT).
--
-- Works for any project, pre-sales or post-sales: pre-sales ad-hoc tasks use the
-- same table later. project_milestones (the old Phase 1 table) is left in place,
-- unused by the new page, and can be dropped once nothing reads it.
--
-- RLS follows open_project_view_access.sql: every signed-in user reads; project-team
-- members (is_project_member(), true for admins) add, edit and delete.
--
-- Additive only. Run in the Supabase SQL Editor. Safe to re-run.

create table if not exists public.project_schedule_items (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references public.projects(id) on delete cascade,
  kind            text not null default 'deliverable'
                  check (kind in ('milestone', 'deliverable', 'task')),
  category        text
                  check (category in ('design', 'submittals', 'procurement', 'install',
                                      'programming', 'commissioning', 'closeout', 'other')),
  title           text not null check (btrim(title) <> '' and char_length(title) <= 300),
  status          text not null default 'not_started'
                  check (status in ('not_started', 'in_progress', 'internal_review', 'issued',
                                    'approved', 'revise_resubmit', 'complete')),
  start_date      date,
  due_date        date,
  completed_on    date,
  owner_ids       uuid[] not null default '{}'::uuid[],
  external_owner  text check (char_length(external_owner) <= 200),
  notes           text not null default '' check (char_length(notes) <= 4000),
  sort_order      integer not null default 0,
  created_by      uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (start_date is null or due_date is null or start_date <= due_date)
);

create index if not exists idx_schedule_items_project
  on public.project_schedule_items (project_id, sort_order);
create index if not exists idx_schedule_items_due
  on public.project_schedule_items (due_date) where due_date is not null;

-- ── updated_at ────────────────────────────────────────────────────────────────
drop trigger if exists set_updated_at on public.project_schedule_items;
create trigger set_updated_at before update on public.project_schedule_items
  for each row execute function public.set_updated_at();

-- ── completed_on follows status ──────────────────────────────────────────────
create or replace function public.schedule_items_completed_on()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'America/New_York')::date;
begin
  if new.status in ('approved', 'complete') then
    if tg_op = 'INSERT' or old.status not in ('approved', 'complete') then
      new.completed_on := coalesce(new.completed_on, v_today);
    end if;
  else
    new.completed_on := null;
  end if;
  return new;
end;
$$;

drop trigger if exists schedule_items_completed_on on public.project_schedule_items;
create trigger schedule_items_completed_on before insert or update on public.project_schedule_items
  for each row execute function public.schedule_items_completed_on();

-- ── RLS ───────────────────────────────────────────────────────────────────────
alter table public.project_schedule_items enable row level security;

revoke all on public.project_schedule_items from anon;
grant select, insert, update, delete on public.project_schedule_items to authenticated;

drop policy if exists "Signed-in users read schedule items" on public.project_schedule_items;
create policy "Signed-in users read schedule items" on public.project_schedule_items
  for select to authenticated
  using (auth.uid() is not null);

drop policy if exists "Members add schedule items" on public.project_schedule_items;
create policy "Members add schedule items" on public.project_schedule_items
  for insert to authenticated
  with check (public.is_project_member(project_id));

drop policy if exists "Members edit schedule items" on public.project_schedule_items;
create policy "Members edit schedule items" on public.project_schedule_items
  for update to authenticated
  using (public.is_project_member(project_id))
  with check (public.is_project_member(project_id));

drop policy if exists "Members delete schedule items" on public.project_schedule_items;
create policy "Members delete schedule items" on public.project_schedule_items
  for delete to authenticated
  using (public.is_project_member(project_id));
