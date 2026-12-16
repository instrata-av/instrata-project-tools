-- Drawings + BoM Scrub, Phase 1: scrub runs and pre-sales decisions (spec §5.2,
-- Product Spec/drawings-bom-scrub-spec.md). Needs add_drawings_log.sql first.
--
-- dw_scrub_runs: one generated scrub report. It keeps the un-grouped D-Tools lines it
--   used (dtools_snapshot), every compared line with its result (result), and
--   the per-category counts. The co_* columns are for Phase 2 (Internal change
--   order in D-Tools) and stay empty in Phase 1. Phase 1 writes nothing to D-Tools.
-- dw_scrub_decisions: pre-sales approve / reject / needs info per line, one
--   current decision per (set, line_key). It carries forward to later runs and
--   lapses when the drawing or D-Tools quantity it was given at changes.
--
-- Access: everyone signed in reads. There are no client write policies. The
-- drawing-scrub edge function (service role) does every write, after checking
-- dw_can_send (send) or dw_can_review (decisions) for the caller (D-5).
--
-- Safe to re-run.

create table if not exists public.dw_scrub_runs (
  id                uuid primary key default gen_random_uuid(),
  project_id        uuid not null references public.projects(id) on delete cascade,
  set_id            uuid not null references public.dw_sets(id) on delete cascade,
  run_number        integer not null check (run_number >= 1),
  run_at            timestamptz not null default now(),
  run_by            uuid references public.profiles(id) on delete set null,
  run_by_name       text,
  status            text not null default 'draft'
                    check (status in ('draft', 'sent', 'in_review', 'complete')),
  dtools_snapshot   jsonb not null default '[]'::jsonb,   -- un-grouped D-Tools product lines used
  result            jsonb not null default '{}'::jsonb,   -- ScrubResult (drawing-scrub/compare.ts)
  counts            jsonb not null default '{}'::jsonb,
  sent_at           timestamptz,
  sent_by           uuid references public.profiles(id) on delete set null,
  -- Phase 2 (D-Tools Internal change order). Unused in Phase 1.
  co_integration_id text,
  co_message_id     text,
  co_status         text check (co_status is null or co_status in ('pending', 'imported', 'failed')),
  co_pushed_at      timestamptz,
  co_pushed_by      uuid references public.profiles(id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (set_id, run_number)
);

create index if not exists idx_dw_scrub_runs_set     on public.dw_scrub_runs (set_id, run_number desc);
create index if not exists idx_dw_scrub_runs_project on public.dw_scrub_runs (project_id, run_at desc);

create table if not exists public.dw_scrub_decisions (
  id               uuid primary key default gen_random_uuid(),
  project_id       uuid not null references public.projects(id) on delete cascade,
  set_id           uuid not null references public.dw_sets(id) on delete cascade,
  line_key         text not null check (btrim(line_key) <> ''),   -- normalized manufacturer|model|code
  run_id           uuid references public.dw_scrub_runs(id) on delete set null,  -- run it was decided on
  decision         text not null check (decision in ('approved', 'rejected', 'needs_info')),
  note             text,
  drawing_qty      numeric,          -- quantities when decided; a change re-opens the line
  dtools_qty       numeric,
  decided_by       uuid references public.profiles(id) on delete set null,
  decided_by_name  text,
  decided_at       timestamptz not null default now(),
  wiki_decision_id uuid references public.wiki_decisions(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (set_id, line_key)
);

create index if not exists idx_dw_scrub_decisions_run on public.dw_scrub_decisions (run_id);

do $$
declare
  t text;
begin
  foreach t in array array['dw_scrub_runs', 'dw_scrub_decisions']
  loop
    execute format('drop trigger if exists %I on public.%I', 'set_' || t || '_updated_at', t);
    execute format('create trigger %I before update on public.%I for each row execute function public.set_updated_at()', 'set_' || t || '_updated_at', t);

    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "Authenticated users can view %s" on public.%I', t, t);
    execute format(
      'create policy "Authenticated users can view %s" on public.%I for select using (auth.uid() is not null)', t, t);
    -- No insert / update / delete policies: only the drawing-scrub function writes.
  end loop;
end $$;
