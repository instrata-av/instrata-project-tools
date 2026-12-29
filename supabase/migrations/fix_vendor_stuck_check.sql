-- System Health: grade "Runs stuck mid-sync" on progress, not the lease.
--
-- vendor-price-sync works in bursts: each 5-minute tick processes for about
-- 150 s, saves its place and clears heartbeat_at (the lease) so the next tick can
-- claim the run. The old check fell back to started_at whenever heartbeat_at was
-- null, so every run longer than 15 minutes (the nightly TD SYNNEX run takes ~50)
-- read as stuck between ticks and raised a Down alert.
--
-- Now: vendor_sync_runs.progress_at is stamped by a trigger whenever a run starts
-- or its processed count moves, and the check counts a running run as stuck only
-- when progress_at is over 15 minutes old. Works for API runs (edge function) and
-- price-list runs (SQL) alike; no function deploy needed.

alter table public.vendor_sync_runs add column if not exists progress_at timestamptz;

create or replace function public.vendor_sync_runs_progress()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.progress_at := coalesce(new.started_at, now());
  elsif new.processed is distinct from old.processed
     or (new.status = 'running' and old.status is distinct from 'running') then
    new.progress_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists vendor_sync_runs_progress on public.vendor_sync_runs;
create trigger vendor_sync_runs_progress
  before insert or update on public.vendor_sync_runs
  for each row execute function public.vendor_sync_runs_progress();

-- Runs already in flight: start their clock now.
update public.vendor_sync_runs set progress_at = now() where status = 'running' and progress_at is null;

-- The collector, unchanged apart from the vendor.stuck block.
CREATE OR REPLACE FUNCTION public.health_collect_sql()
 RETURNS TABLE(key text, value numeric, display text, detail jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

  -- vendor.stuck: running runs that have made no progress in 15 minutes (3 missed
  -- 5-minute ticks). progress_at moves whenever the processed count does; the
  -- lease (heartbeat_at) is cleared between ticks, so it can't be used here.
  begin
    select count(*) into v_num from vendor_sync_runs
     where status = 'running' and coalesce(progress_at, started_at, created_at) < now() - interval '15 minutes';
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

  -- -- Phase 2 ------------------------------------------------------------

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
$function$;
