-- System Health, Phase 2.
-- Spec: Product Spec/system-health-spec.md (§4.8, §5.2, §7 Phase 2).
-- Run after add_system_health.sql. Safe to re-run.
--
--   health_checks.direction      'lower_is_worse' for credential days-left checks.
--   health_check_results         one row per check per run (status + value), kept 30 days.
--   health_group_hourly_24h()    worst status per card per hour, for the 24 h strips.
--   integration_heartbeats       last success / last error per edge function.
--   integration_errors           one row per recorded error, kept 30 days.
--   integration_beat(src, err)   what _shared/heartbeat.ts calls (service role only).
--   credential_expiries          expiry dates entered by hand; a trigger keeps one
--                                'cred.<key>' row in health_checks per credential.
--   health_collect_sql()         Phase 1 checks + monday/D-Tools function errors + credentials.
--   health_cron_secret_ok()      the function's check of the cron's secret header; the
--                                secret is generated into Vault here and never leaves it.
--   pg_cron                      system-health-tick every 5 min (once the Vault secret
--                                system_health_function_url is added), system-health-prune nightly.

-- ── 1. health_checks: direction + credentials group ─────────────────────────────
alter table public.health_checks
  add column if not exists direction text not null default 'higher_is_worse';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'health_checks_direction_check') then
    alter table public.health_checks
      add constraint health_checks_direction_check check (direction in ('higher_is_worse', 'lower_is_worse'));
  end if;
end $$;

alter table public.health_checks drop constraint if exists health_checks_group_key_check;
alter table public.health_checks
  add constraint health_checks_group_key_check
  check (group_key in ('sync', 'monday', 'dtools', 'vendor', 'leads', 'mcp', 'platform', 'credentials'));

insert into public.health_checks
  (key, group_key, label, sort_order, warn_threshold, crit_threshold, unit, biz_hours_only, min_interval_min)
values
  ('monday.fn_last_event',  'monday', 'Last project update from monday',  30, 4, 24, 'h', true,  0),
  ('monday.fn_errors_24h',  'monday', 'monday-webhook errors (24 h)',      40, 1, 10, '',  false, 0),
  ('dtools.fn_errors_24h',  'dtools', 'D-Tools function errors (24 h)',    30, 1, 5,  '',  false, 0)
on conflict (key) do update set
  group_key  = excluded.group_key,
  label      = excluded.label,
  sort_order = excluded.sort_order,
  unit       = excluded.unit,
  updated_at = now();

-- ── 2. History ──────────────────────────────────────────────────────────────────
create table if not exists public.health_check_results (
  id          bigserial primary key,
  check_key   text not null references public.health_checks(key) on delete cascade,
  run_id      uuid not null,
  status      text not null check (status in ('healthy', 'degraded', 'down', 'unknown')),
  value       numeric,
  checked_at  timestamptz not null default now()
);
create index if not exists health_check_results_key_at_idx on public.health_check_results (check_key, checked_at desc);
create index if not exists health_check_results_at_idx on public.health_check_results (checked_at);

alter table public.health_check_results enable row level security;
drop policy if exists "Admins read health results" on public.health_check_results;
create policy "Admins read health results"
  on public.health_check_results for select
  using (public.is_admin());

-- Worst status per card (group) per hour over the last 24 h. Small result
-- (≤ 8 groups × 24 hours) so the page never pulls raw history.
create or replace function public.health_group_hourly_24h()
returns table (group_key text, hour timestamptz, worst text)
language sql
stable
security invoker
set search_path = public
as $$
  select c.group_key,
         date_trunc('hour', r.checked_at) as hour,
         (array['healthy', 'unknown', 'degraded', 'down'])[max(
            case r.status when 'down' then 4 when 'degraded' then 3 when 'unknown' then 2 else 1 end)] as worst
    from public.health_check_results r
    join public.health_checks c on c.key = r.check_key
   where r.checked_at > now() - interval '24 hours'
     and c.enabled
   group by c.group_key, date_trunc('hour', r.checked_at)
   order by 1, 2;
$$;
revoke all on function public.health_group_hourly_24h() from public, anon;
grant execute on function public.health_group_hourly_24h() to authenticated;

-- ── 3. Integration heartbeats ───────────────────────────────────────────────────
create table if not exists public.integration_heartbeats (
  source         text primary key,
  last_ok_at     timestamptz,
  last_error_at  timestamptz,
  last_error     text,
  updated_at     timestamptz not null default now()
);

create table if not exists public.integration_errors (
  id      bigserial primary key,
  source  text not null,
  error   text not null,
  at      timestamptz not null default now()
);
create index if not exists integration_errors_source_at_idx on public.integration_errors (source, at desc);

alter table public.integration_heartbeats enable row level security;
alter table public.integration_errors enable row level security;
drop policy if exists "Admins read heartbeats" on public.integration_heartbeats;
create policy "Admins read heartbeats" on public.integration_heartbeats for select using (public.is_admin());
drop policy if exists "Admins read integration errors" on public.integration_errors;
create policy "Admins read integration errors" on public.integration_errors for select using (public.is_admin());

-- One call per function invocation: p_error null = success.
create or replace function public.integration_beat(p_source text, p_error text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_error is null then
    insert into integration_heartbeats (source, last_ok_at, updated_at) values (p_source, now(), now())
    on conflict (source) do update set last_ok_at = now(), updated_at = now();
  else
    insert into integration_heartbeats (source, last_error_at, last_error, updated_at)
    values (p_source, now(), left(p_error, 500), now())
    on conflict (source) do update set last_error_at = now(), last_error = left(p_error, 500), updated_at = now();
    insert into integration_errors (source, error) values (p_source, left(p_error, 500));
  end if;
end;
$$;
revoke all on function public.integration_beat(text, text) from public, anon, authenticated;
grant execute on function public.integration_beat(text, text) to service_role;

-- ── 4. Credential expiries ──────────────────────────────────────────────────────
create table if not exists public.credential_expiries (
  key         text primary key check (key ~ '^[a-z0-9_]+$'),
  label       text not null,
  used_by     text not null default '',
  expires     boolean not null default true,     -- false = no expiry (tracked for the record)
  expires_at  date,
  warn_days   integer not null default 30 check (warn_days >= 0),
  crit_days   integer not null default 7  check (crit_days >= 0),
  notes       text not null default '',          -- where/how to rotate it; never the secret itself
  updated_by  uuid references public.profiles(id) on delete set null,
  updated_at  timestamptz not null default now()
);

alter table public.credential_expiries enable row level security;
drop policy if exists "Admins manage credential expiries" on public.credential_expiries;
create policy "Admins manage credential expiries"
  on public.credential_expiries for all
  using (public.is_admin())
  with check (public.is_admin());

-- Keep one health_checks row per credential, with its thresholds.
create or replace function public.credential_expiries_sync_check()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    delete from health_checks where key = 'cred.' || old.key;
    return old;
  end if;
  insert into health_checks (key, group_key, label, sort_order, warn_threshold, crit_threshold, unit, direction)
  values ('cred.' || new.key, 'credentials', new.label, 0, new.warn_days, new.crit_days, 'days', 'lower_is_worse')
  on conflict (key) do update set
    label = excluded.label, warn_threshold = excluded.warn_threshold, crit_threshold = excluded.crit_threshold,
    unit = 'days', direction = 'lower_is_worse', group_key = 'credentials', updated_at = now();
  return new;
end;
$$;

drop trigger if exists credential_expiries_sync_check on public.credential_expiries;
create trigger credential_expiries_sync_check
  after insert or update or delete on public.credential_expiries
  for each row execute function public.credential_expiries_sync_check();

insert into public.credential_expiries (key, label, used_by, expires, warn_days, crit_days, notes) values
  ('sam_api_key',        'SAM.gov API key',               'Lead engine',        true,  14, 3,
   'Expires every 90 days. Renew at sam.gov (Workspace > Profile > Public API Key), then: fly secrets set SAM_API_KEY=... -a instrata-leadfinder'),
  ('azure_graph_secret', 'Azure app secret (SharePoint cutsheets and files)', 'SharePoint functions', true, 30, 7,
   'Azure portal > App registrations > the Project Tools app > Certificates & secrets. New value goes in the Supabase function secret GRAPH_CLIENT_SECRET.'),
  ('tdsynnex_secret',    'TD SYNNEX API credentials',     'Vendor connections', false, 30, 7,
   'TD SYNNEX partner portal. New values go in the Supabase function secrets TDSYNNEX_CLIENT_ID / TDSYNNEX_CLIENT_SECRET.'),
  ('dtools_api_key',     'D-Tools API key',               'D-Tools functions',  false, 30, 7,
   'No expiry known. Lives in the Supabase function secret DTOOLS_API_KEY.')
on conflict (key) do nothing;

-- Rows inserted before the trigger existed (re-run safety): make sure each has its check.
insert into public.health_checks (key, group_key, label, sort_order, warn_threshold, crit_threshold, unit, direction)
select 'cred.' || key, 'credentials', label, 0, warn_days, crit_days, 'days', 'lower_is_worse'
  from public.credential_expiries
on conflict (key) do nothing;

-- ── 5. Collector (Phase 1 checks + Phase 2) ────────────────────────────────────
create or replace function public.health_collect_sql()
returns table (key text, value numeric, display text, detail jsonb)
language plpgsql
security definer
set search_path = public
as $fn$
#variable_conflict use_column
declare
  v_num   numeric;
  v_ts    timestamptz;
  v_txt   text;
  v_json  jsonb;
  v_level integer;
  r       record;
begin
  -- sync.inbox_backlog: pending inbox rows older than 5 minutes
  begin
    select count(*) into v_num from webhook_inbox
     where status = 'pending' and received_at < now() - interval '5 minutes';
    key := 'sync.inbox_backlog'; value := v_num;
    display := case when v_num = 0 then 'No backlog' else v_num || ' waiting over 5 min' end;
    detail := null; return next;
  exception when others then
    key := 'sync.inbox_backlog'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- sync.inbox_errors: inbox rows that ended in error, last 24 h
  begin
    select count(*), max(error_text) filter (where received_at = (select max(received_at) from webhook_inbox where status = 'error'))
      into v_num, v_txt
      from webhook_inbox where status = 'error' and received_at > now() - interval '24 hours';
    key := 'sync.inbox_errors'; value := v_num;
    display := case when v_num = 0 then 'None' else v_num || ' in 24 h' end;
    detail := case when v_txt is not null then jsonb_build_object('last_error', left(v_txt, 500)) end; return next;
  exception when others then
    key := 'sync.inbox_errors'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- sync.last_sweep: hours since the hourly sweep last finished
  begin
    select updated_at, value into v_ts, v_json from engine_status where name = 'last_sweep';
    key := 'sync.last_sweep';
    value := case when v_ts is null then null else round(extract(epoch from now() - v_ts) / 3600.0, 2) end;
    display := case when v_ts is null then 'Never recorded' else null end;
    detail := case when v_ts is null then null else jsonb_build_object('at', v_ts, 'changed', v_json->'changed', 'enqueued', v_json->'enqueued') end;
    return next;
  exception when others then
    key := 'sync.last_sweep'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- sync.failures_24h: sync_failure events, last 24 h
  begin
    select count(*) into v_num from event_log
     where event_type = 'sync_failure' and occurred_at > now() - interval '24 hours';
    select details into v_json from event_log
     where event_type = 'sync_failure' and occurred_at > now() - interval '24 hours'
     order by occurred_at desc limit 1;
    key := 'sync.failures_24h'; value := v_num;
    display := case when v_num = 0 then 'None' else v_num || ' in 24 h' end;
    detail := case when v_json is not null then jsonb_build_object('last_failure', v_json) end; return next;
  exception when others then
    key := 'sync.failures_24h'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- monday.engine_last_event: hours since the engine last received a monday webhook
  begin
    select max(received_at) into v_ts from webhook_inbox where source = 'monday';
    key := 'monday.engine_last_event';
    value := case when v_ts is null then null else round(extract(epoch from now() - v_ts) / 3600.0, 2) end;
    display := case when v_ts is null then 'Never received' else null end;
    detail := case when v_ts is null then null else jsonb_build_object('at', v_ts) end; return next;
  exception when others then
    key := 'monday.engine_last_event'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- monday.webhooks_registered: the Pre-Sales board has its webhooks recorded
  begin
    select monday_board_id::text into v_txt from config_boards where board_key = 'presales';
    key := 'monday.webhooks_registered';
    if v_txt is null then
      value := null; display := 'Pre-Sales board not configured'; detail := null;
    else
      select engine_status.value into v_json from engine_status where name = 'monday_webhooks:' || v_txt;
      value := case when v_json is null then 1 else 0 end;
      display := case when v_json is null then 'Not registered' else (select count(*) from jsonb_object_keys(coalesce(v_json->'ids', '{}'::jsonb))) || ' registered' end;
      detail := jsonb_build_object('board_id', v_txt);
    end if;
    return next;
  exception when others then
    key := 'monday.webhooks_registered'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- dtools.review_push_failures: failed note/price pushes, last 7 days
  begin
    select count(*) into v_num from dtools_review_note_pushes
     where status = 'failed' and created_at > now() - interval '7 days';
    select error_message into v_txt from dtools_review_note_pushes
     where status = 'failed' and created_at > now() - interval '7 days'
     order by created_at desc limit 1;
    key := 'dtools.review_push_failures'; value := v_num;
    display := case when v_num = 0 then 'None' else v_num || ' in 7 days' end;
    detail := case when v_txt is not null then jsonb_build_object('last_error', left(v_txt, 500)) end; return next;
  exception when others then
    key := 'dtools.review_push_failures'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- vendor.last_run: worst latest-run outcome across enabled API connections
  --   0 completed cleanly, 1 completed with errors, 2 failed
  begin
    v_level := null; v_json := '[]'::jsonb;
    for r in
      select c.display_name, s.status, s.errors, s.error, coalesce(s.finished_at, s.created_at) as at
        from vendor_connections c
        left join lateral (
          select * from vendor_sync_runs s where s.connection_id = c.id and s.status in ('completed', 'failed')
           order by s.created_at desc limit 1
        ) s on true
       where c.enabled and coalesce(c.kind, 'api') = 'api'
    loop
      v_json := v_json || jsonb_build_array(jsonb_build_object(
        'connection', r.display_name, 'status', r.status, 'errors', r.errors, 'error', left(r.error, 500), 'at', r.at));
      if r.status is not null then
        v_level := greatest(coalesce(v_level, 0),
          case when r.status = 'failed' then 2 when coalesce(r.errors, 0) > 0 then 1 else 0 end);
      end if;
    end loop;
    key := 'vendor.last_run'; value := v_level;
    display := case
      when jsonb_array_length(v_json) = 0 then 'No connections enabled'
      when v_level is null then 'No runs yet'
      when v_level = 0 then 'Last runs completed'
      when v_level = 1 then 'Completed with errors'
      else 'Last run failed' end;
    detail := jsonb_build_object('connections', v_json); return next;
  exception when others then
    key := 'vendor.last_run'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- vendor.overdue: hours a scheduled run is past due (no run queued or running)
  begin
    select max(extract(epoch from now() - c.next_run_at) / 3600.0) into v_num
      from vendor_connections c
     where c.enabled and coalesce(c.kind, 'api') = 'api' and c.frequency <> 'manual'
       and c.next_run_at < now()
       and not exists (select 1 from vendor_sync_runs s where s.connection_id = c.id and s.status in ('queued', 'running'));
    key := 'vendor.overdue'; value := round(coalesce(v_num, 0), 2);
    display := case when v_num is null then 'On schedule' else round(v_num, 1) || ' h overdue' end;
    detail := null; return next;
  exception when others then
    key := 'vendor.overdue'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- vendor.stuck: running runs whose lease heartbeat is older than 15 minutes
  begin
    select count(*) into v_num from vendor_sync_runs
     where status = 'running' and coalesce(heartbeat_at, started_at, created_at) < now() - interval '15 minutes';
    key := 'vendor.stuck'; value := v_num;
    display := case when v_num = 0 then 'None' else v_num || ' stuck' end;
    detail := null; return next;
  exception when others then
    key := 'vendor.stuck'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- vendor.tick: minutes since pg_cron last ran vendor-price-sync-tick successfully
  begin
    select max(d.end_time) into v_ts
      from cron.job_run_details d join cron.job j on j.jobid = d.jobid
     where j.jobname = 'vendor-price-sync-tick' and d.status = 'succeeded';
    key := 'vendor.tick';
    value := case when v_ts is null then null else round(extract(epoch from now() - v_ts) / 60.0, 1) end;
    display := case when v_ts is null then 'No successful runs recorded' else null end;
    detail := case when v_ts is null then null else jsonb_build_object('at', v_ts) end; return next;
  exception when others then
    key := 'vendor.tick'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- leads.heartbeat + leads.disk: from the worker's lf_setting 'worker_status'
  begin
    select lf_setting.value into v_json from lf_setting where lf_setting.key = 'worker_status';
    v_ts := (v_json->>'heartbeat_at')::timestamptz;
    key := 'leads.heartbeat';
    value := case when v_ts is null then null else round(extract(epoch from now() - v_ts) / 60.0, 1) end;
    display := case when v_ts is null then 'No heartbeat recorded' else null end;
    detail := case when v_ts is null then null else jsonb_build_object('at', v_ts, 'version', v_json->'version', 'sam_key', v_json->'sam_key') end;
    return next;

    key := 'leads.disk';
    if (v_json->'disk'->>'total_bytes')::numeric > 0 then
      value := round(100 - 100 * (v_json->'disk'->>'free_bytes')::numeric / (v_json->'disk'->>'total_bytes')::numeric, 1);
      display := value || '% used';
      detail := jsonb_build_object('free_gb', round((v_json->'disk'->>'free_bytes')::numeric / 1e9, 1),
                                   'total_gb', round((v_json->'disk'->>'total_bytes')::numeric / 1e9, 1));
    else
      value := null; display := 'Not reported'; detail := null;
    end if;
    return next;
  exception when others then
    key := 'leads.heartbeat'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- leads.daily_run: latest scheduled run outcome and age
  --   level 0 ok; 1 partial / running over 3 h / none in 26 h; 2 failed / none in 50 h
  begin
    select status, started_at, finished_at into r from lf_run
     where trigger = 'scheduled' order by started_at desc limit 1;
    key := 'leads.daily_run';
    if r.started_at is null then
      value := 2; display := 'No scheduled run yet'; detail := null;
    else
      v_level := case r.status
        when 'failed'  then 2
        when 'partial' then 1
        when 'running' then case when r.started_at < now() - interval '3 hours' then 1 else 0 end
        else 0 end;
      v_level := greatest(v_level, case
        when r.started_at < now() - interval '50 hours' then 2
        when r.started_at < now() - interval '26 hours' then 1
        else 0 end);
      value := v_level;
      display := null;
      detail := jsonb_build_object('status', r.status, 'at', r.started_at, 'finished_at', r.finished_at);
    end if;
    return next;
  exception when others then
    key := 'leads.daily_run'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- leads.source_errors: sources that failed on the latest finished run
  begin
    select count(*), max(sr.error) into v_num, v_txt
      from lf_source_run sr
     where sr.run_id = (select id from lf_run where status <> 'running' order by started_at desc limit 1)
       and sr.status = 'failed';
    key := 'leads.source_errors'; value := v_num;
    display := case when v_num = 0 then 'None' else v_num || ' failed' end;
    detail := case when v_txt is not null then jsonb_build_object('last_error', left(v_txt, 500)) end; return next;
  exception when others then
    key := 'leads.source_errors'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- leads.bc_token: hours since the BuildingConnected token last refreshed
  begin
    select lf_setting.value into v_json from lf_setting where lf_setting.key = 'bc_status';
    v_ts := nullif(v_json->>'refreshed_at', '')::timestamptz;
    key := 'leads.bc_token';
    if v_json is null or jsonb_typeof(v_json) = 'null' then
      value := null; display := 'Not connected'; detail := null;
    else
      value := case when v_ts is null then null else round(extract(epoch from now() - v_ts) / 3600.0, 2) end;
      display := case when v_ts is null then 'Never refreshed' else null end;
      detail := jsonb_build_object('at', v_ts, 'connected_as', v_json->'connected_as');
    end if;
    return next;
  exception when others then
    key := 'leads.bc_token'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- mcp.last_used: hours since any MCP client used an access token (informational)
  begin
    select max(last_used_at) into v_ts from oauth_access_tokens;
    key := 'mcp.last_used';
    value := case when v_ts is null then null else round(extract(epoch from now() - v_ts) / 3600.0, 2) end;
    display := case when v_ts is null then 'Never used' else null end;
    detail := case when v_ts is null then null else jsonb_build_object('at', v_ts) end; return next;
  exception when others then
    key := 'mcp.last_used'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- ── Phase 2 ─────────────────────────────────────────────────────────────────

  -- monday.fn_last_event: hours since the monday-webhook edge function last succeeded
  begin
    select last_ok_at into v_ts from integration_heartbeats where source = 'monday-webhook';
    key := 'monday.fn_last_event';
    value := case when v_ts is null then null else round(extract(epoch from now() - v_ts) / 3600.0, 2) end;
    display := case when v_ts is null then 'Nothing recorded yet' else null end;
    detail := case when v_ts is null then null else jsonb_build_object('at', v_ts) end; return next;
  exception when others then
    key := 'monday.fn_last_event'; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
  end;

  -- monday.fn_errors_24h / dtools.fn_errors_24h: errors the edge functions recorded
  for r in
    select 'monday.fn_errors_24h' as check_key, array['monday-webhook'] as sources
    union all
    select 'dtools.fn_errors_24h', array['dtools-list-projects', 'dtools-project-lookup', 'dtools-import-project', 'dtools-review-notes']
  loop
    begin
      select count(*) into v_num from integration_errors
       where source = any (r.sources) and at > now() - interval '24 hours';
      select source || ': ' || error into v_txt from integration_errors
       where source = any (r.sources) and at > now() - interval '24 hours'
       order by at desc limit 1;
      key := r.check_key; value := v_num;
      display := case when v_num = 0 then 'None' else v_num || ' in 24 h' end;
      detail := case when v_txt is not null then jsonb_build_object('last_error', left(v_txt, 500)) end; return next;
    exception when others then
      key := r.check_key; value := null; display := 'Check failed'; detail := jsonb_build_object('error', sqlerrm); return next;
    end;
  end loop;

  -- cred.<key>: days until each tracked credential expires (lower is worse)
  for r in select * from credential_expiries order by key loop
    key := 'cred.' || r.key;
    if not r.expires then
      value := 100000; display := 'Does not expire'; detail := jsonb_build_object('notes', r.notes);
    elsif r.expires_at is null then
      value := null; display := 'Expiry date not set'; detail := jsonb_build_object('notes', r.notes);
    else
      value := r.expires_at - current_date;
      display := case
        when r.expires_at < current_date then 'Expired ' || to_char(r.expires_at, 'Mon FMDD, YYYY')
        when r.expires_at = current_date then 'Expires today'
        else 'Expires in ' || (r.expires_at - current_date) || ' day' || case when r.expires_at - current_date = 1 then '' else 's' end
             || ' (' || to_char(r.expires_at, 'Mon FMDD, YYYY') || ')'
        end;
      detail := jsonb_build_object('expires_at', r.expires_at, 'notes', r.notes);
    end if;
    return next;
  end loop;
end;
$fn$;

revoke all on function public.health_collect_sql() from public, anon, authenticated;
grant execute on function public.health_collect_sql() to service_role;

-- ── 6. Housekeeping ─────────────────────────────────────────────────────────────
create or replace function public.health_prune()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare n integer; m integer;
begin
  delete from health_check_results where checked_at < now() - interval '30 days';
  get diagnostics n = row_count;
  delete from integration_errors where at < now() - interval '30 days';
  get diagnostics m = row_count;
  return n + m;
end;
$$;
revoke all on function public.health_prune() from public, anon, authenticated;

-- ── 7. Cron secret ──────────────────────────────────────────────────────────────
-- Generated here and kept in Vault only: the cron job sends it, and the function
-- checks it with health_cron_secret_ok() instead of holding its own copy.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'system_health_cron_secret') then
    perform vault.create_secret(
      replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
      'system_health_cron_secret',
      'System Health: pg_cron -> system-health function');
  end if;
end $$;

create or replace function public.health_cron_secret_ok(p_secret text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(p_secret, '') <> '' and exists (
    select 1 from vault.decrypted_secrets
     where name = 'system_health_cron_secret' and decrypted_secret = p_secret);
$$;
revoke all on function public.health_cron_secret_ok(text) from public, anon, authenticated;
grant execute on function public.health_cron_secret_ok(text) to service_role;

-- ── 8. Scheduler ────────────────────────────────────────────────────────────────
-- Every 5 minutes, once the Vault secret system_health_function_url exists
-- (https://<project-ref>.supabase.co/functions/v1/system-health; added by hand).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'system-health-tick';
    perform cron.schedule('system-health-tick', '*/5 * * * *', $job$
      select net.http_post(
        url     := (select decrypted_secret from vault.decrypted_secrets where name = 'system_health_function_url'),
        headers := jsonb_build_object(
                     'Content-Type', 'application/json',
                     'x-system-health-secret',
                     (select decrypted_secret from vault.decrypted_secrets where name = 'system_health_cron_secret')),
        body    := '{"op":"run"}'::jsonb,
        timeout_milliseconds := 30000)
      where exists (select 1 from vault.decrypted_secrets where name = 'system_health_function_url')
        and exists (select 1 from vault.decrypted_secrets where name = 'system_health_cron_secret');
    $job$);

    perform cron.unschedule(jobid) from cron.job where jobname = 'system-health-prune';
    perform cron.schedule('system-health-prune', '50 3 * * *', 'select public.health_prune();');
    raise notice 'scheduled system-health-tick and system-health-prune';
  else
    raise notice 'pg_cron not enabled: system-health jobs NOT scheduled';
  end if;
end $$;
