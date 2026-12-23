-- Submittal packages as revisions (spec: Product Spec/submittal-revisions-spec.md, Phase A).
--
-- A project now has ONE submittal package, tracked as revisions: each row in
-- `submittals` is a revision, numbered per project by rev_number (0, 1, 2…).
-- The current revision is the highest rev_number. There is deliberately no
-- separate package table: the project IS the package.
--
-- Lifecycle: Draft → Submitted → Approved / Revise & Resubmit. Leaving Draft
-- freezes the revision: its content (header, lines, order, removed items)
-- can't change, enforced here by triggers so every client (app, MCP, edge
-- functions) gets the same rule. The client's response stays editable:
-- per-item approval_state and the package status among the non-Draft values.
-- Changes go into the next revision (Revise copies a revision into a new
-- Draft).
--
-- Deploy order: apply BEFORE the app/MCP code that reads these columns.
-- Older app builds keep working: the insert trigger numbers any revision
-- they create.

-- ─── Revision columns on submittals ──────────────────────────────────────────
alter table public.submittals
  add column if not exists rev_number    int,
  -- The revision this one was copied from (Revise).
  add column if not exists based_on_id   uuid references public.submittals(id) on delete set null,
  -- When it left Draft. Set by trigger.
  add column if not exists submitted_at  timestamptz,
  -- Web link to the PDF as sent: the first export after the revision froze,
  -- auto-filed into the project's SharePoint folder.
  add column if not exists sent_file_url text,
  -- True only for a Draft Rev 0 on a project with no change orders: each
  -- D-Tools sync updates its BoM lines in place (no revision needed during
  -- pre-sales churn). Turns off for good when the revision is submitted or
  -- the first change order appears.
  add column if not exists follows_bom   boolean not null default false;

-- ─── Line columns ────────────────────────────────────────────────────────────
alter table public.submittal_items
  -- Line came from the D-Tools BoM (populate / BoM follow), as opposed to a
  -- manual add, CSV import or an excluded row added back. BoM follow only
  -- ever touches from_bom lines.
  add column if not exists from_bom             boolean not null default false,
  -- The same line in the revision this one was copied from. RFIs raised on
  -- an earlier revision's line follow this chain to later revisions.
  add column if not exists carried_from_item_id uuid references public.submittal_items(id) on delete set null;

-- ─── Backfill: every existing submittal becomes one revision ────────────────
-- Oldest first per project = Rev 0. Rows that already left Draft are frozen
-- as they stand.
with numbered as (
  select id, row_number() over (partition by project_id order by created_at, id) - 1 as rn
  from public.submittals
  where rev_number is null
)
update public.submittals s
   set rev_number = n.rn + coalesce((select max(rev_number) + 1 from public.submittals x
                                      where x.project_id = s.project_id and x.rev_number is not null), 0)
  from numbered n
 where n.id = s.id;

update public.submittals
   set submitted_at = created_at
 where status <> 'Draft' and submitted_at is null;

create unique index if not exists submittals_project_rev_idx
  on public.submittals (project_id, rev_number);

-- ─── Insert: number new revisions ────────────────────────────────────────────
create or replace function public.submittals_assign_rev()
returns trigger language plpgsql as $$
begin
  if new.rev_number is null then
    -- Serialize per project so two inserts can't take the same number.
    perform pg_advisory_xact_lock(hashtext('submittal_rev:' || new.project_id::text));
    select coalesce(max(rev_number) + 1, 0) into new.rev_number
      from public.submittals where project_id = new.project_id;
  end if;
  if new.status <> 'Draft' and new.submitted_at is null then
    new.submitted_at := now();
  end if;
  return new;
end $$;

drop trigger if exists submittals_assign_rev on public.submittals;
create trigger submittals_assign_rev
  before insert on public.submittals
  for each row execute function public.submittals_assign_rev();

-- ─── Update/delete: freeze a revision once it leaves Draft ──────────────────
create or replace function public.submittals_freeze_guard()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    -- Project deletion cascades here after the project row is gone: allow.
    if old.status <> 'Draft'
       and exists (select 1 from public.projects where id = old.project_id) then
      raise exception 'Rev % was submitted and can''t be deleted.', old.rev_number
        using errcode = 'check_violation';
    end if;
    return old;
  end if;

  -- Leaving Draft: stamp it and stop following the BoM.
  if old.status = 'Draft' and new.status <> 'Draft' then
    new.submitted_at := coalesce(new.submitted_at, now());
    new.follows_bom := false;
  end if;

  if old.status <> 'Draft' then
    if new.status = 'Draft' then
      raise exception 'Rev % was submitted and can''t go back to Draft. Revise it to make changes.', old.rev_number
        using errcode = 'check_violation';
    end if;
    if new.title        is distinct from old.title
    or new.revision     is distinct from old.revision
    or new.prepared_by  is distinct from old.prepared_by
    or new.submitted_to is distinct from old.submitted_to
    or new.notes        is distinct from old.notes
    or new.project_id   is distinct from old.project_id
    or new.rev_number   is distinct from old.rev_number
    or new.based_on_id  is distinct from old.based_on_id then
      raise exception 'Rev % was submitted and is read-only. Revise it to make changes.', old.rev_number
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists submittals_freeze_guard on public.submittals;
create trigger submittals_freeze_guard
  before update or delete on public.submittals
  for each row execute function public.submittals_freeze_guard();

-- ─── Lines of a frozen revision ──────────────────────────────────────────────
-- Content is locked. Still allowed: the client's per-item approval, and
-- cutsheet link columns (the cutsheet function promotes a staged upload to
-- its approved repository copy, which is the same file).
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

  if new.submittal_id    is distinct from old.submittal_id
  or new.manufacturer    is distinct from old.manufacturer
  or new.model           is distinct from old.model
  or new.description     is distinct from old.description
  or new.category        is distinct from old.category
  or new.qty             is distinct from old.qty
  or new.notes           is distinct from old.notes
  or new.locations       is distinct from old.locations
  or new.sort_order      is distinct from old.sort_order
  or new.owner_furnished is distinct from old.owner_furnished
  or new.removed_at      is distinct from old.removed_at
  or new.from_bom        is distinct from old.from_bom then
    raise exception 'Rev % was submitted and is read-only. Revise it to make changes.', parent_rev
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

drop trigger if exists submittal_items_freeze_guard on public.submittal_items;
create trigger submittal_items_freeze_guard
  before insert or update or delete on public.submittal_items
  for each row execute function public.submittal_items_freeze_guard();
