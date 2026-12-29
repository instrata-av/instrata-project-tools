-- System Health, Phase 3: alert rules and notifications.
-- Spec: Product Spec/system-health-spec.md (§6, §7 Phase 3). Decisions 2026-12-28:
-- D-1 Teams + in-app bell; D-5 in-app goes to admins who opt in
-- (notification_preferences type 'system_health'); D-6 quiet hours 21:00-06:00 ET
-- hold Degraded alerts only; watchdog = SQL-only cron job.
-- Run after add_system_health_phase2.sql. Safe to re-run.
--
--   health_checks.consecutive_ok  healthy runs in a row (an alert resolves after N).
--   health_settings               one row: debounce, reminders, quiet hours, Teams on/off.
--   health_alerts                 one row per alert; at most one open per check.
--   health_teams_url()            the Teams workflow URL from Vault (service role only).
--   health_teams_configured()     whether that Vault secret exists (admins).
--   health_teams_card(...)        builds the Teams Adaptive Card payload.
--   health_watchdog()             every 10 min: if no checks ran in 20 min, tell Teams
--                                 and opted-in admins once; again when they recover.
--
-- Manual setup: the Vault secret system_health_teams_webhook_url (the Power Automate
-- workflow's HTTP URL). Without it, alerts still reach the in-app bell.

-- ── 1. Checks: healthy streak ───────────────────────────────────────────────────
alter table public.health_checks
  add column if not exists consecutive_ok integer not null default 0;

-- ── 2. Settings ─────────────────────────────────────────────────────────────────
create table if not exists public.health_settings (
  id                    integer primary key default 1 check (id = 1),
  alert_after_runs      integer not null default 2 check (alert_after_runs between 1 and 12),
  resolve_after_runs    integer not null default 2 check (resolve_after_runs between 1 and 12),
  reminder_hours        integer not null default 4 check (reminder_hours between 1 and 168),
  quiet_enabled         boolean not null default true,
  quiet_start           time not null default '21:00',   -- America/New_York
  quiet_end             time not null default '06:00',
  teams_enabled         boolean not null default true,
  watchdog_notified_at  timestamptz,                     -- set while a "checks stopped" alert is out
  updated_by            uuid references public.profiles(id) on delete set null,
  updated_at            timestamptz not null default now()
);
insert into public.health_settings (id) values (1) on conflict (id) do nothing;

alter table public.health_settings enable row level security;
drop policy if exists "Admins read health settings" on public.health_settings;
create policy "Admins read health settings" on public.health_settings for select using (public.is_admin());
drop policy if exists "Admins update health settings" on public.health_settings;
create policy "Admins update health settings" on public.health_settings for update
  using (public.is_admin()) with check (public.is_admin());

-- ── 3. Alerts ───────────────────────────────────────────────────────────────────
create table if not exists public.health_alerts (
  id                uuid primary key default gen_random_uuid(),
  check_key         text not null references public.health_checks(key) on delete cascade,
  severity          text not null check (severity in ('degraded', 'down')),
  opened_at         timestamptz not null default now(),
  resolved_at       timestamptz,
  acknowledged_at   timestamptz,
  acknowledged_by   uuid references public.profiles(id) on delete set null,
  last_notified_at  timestamptz,          -- null = not announced yet (held by quiet hours)
  notify_count      integer not null default 0,
  last_display      text                  -- the check's display text when last notified
);
create unique index if not exists health_alerts_one_open
  on public.health_alerts (check_key) where resolved_at is null;
create index if not exists health_alerts_opened_idx on public.health_alerts (opened_at desc);

alter table public.health_alerts enable row level security;
drop policy if exists "Admins read health alerts" on public.health_alerts;
create policy "Admins read health alerts" on public.health_alerts for select using (public.is_admin());
drop policy if exists "Admins acknowledge health alerts" on public.health_alerts;
create policy "Admins acknowledge health alerts" on public.health_alerts for update
  using (public.is_admin()) with check (public.is_admin());

-- ── 4. Teams URL (Vault) ────────────────────────────────────────────────────────
create or replace function public.health_teams_url()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'system_health_teams_webhook_url' limit 1;
$$;
revoke all on function public.health_teams_url() from public, anon, authenticated;
grant execute on function public.health_teams_url() to service_role;

create or replace function public.health_teams_configured()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_admin() and exists (select 1 from vault.secrets where name = 'system_health_teams_webhook_url');
$$;
revoke all on function public.health_teams_configured() from public, anon;
grant execute on function public.health_teams_configured() to authenticated;

-- ── 5. Teams card ───────────────────────────────────────────────────────────────
-- The payload Power Automate's "When a Teams webhook request is received" trigger
-- expects: a message with one Adaptive Card attachment. The edge function builds
-- the same shape in TypeScript; this one is for the watchdog.
create or replace function public.health_teams_card(p_title text, p_lines text[], p_color text default 'attention')
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'type', 'message',
    'attachments', jsonb_build_array(jsonb_build_object(
      'contentType', 'application/vnd.microsoft.card.adaptive',
      'contentUrl', null,
      'content', jsonb_build_object(
        '$schema', 'http://adaptivecards.io/schemas/adaptive-card.json',
        'type', 'AdaptiveCard',
        'version', '1.4',
        'body', jsonb_build_array(
          jsonb_build_object('type', 'TextBlock', 'text', p_title, 'weight', 'Bolder', 'size', 'Medium',
                             'color', p_color, 'wrap', true)
        ) || coalesce((select jsonb_agg(jsonb_build_object('type', 'TextBlock', 'text', l, 'wrap', true, 'spacing', 'Small'))
                         from unnest(p_lines) as l), '[]'::jsonb),
        'actions', jsonb_build_array(jsonb_build_object(
          'type', 'Action.OpenUrl', 'title', 'Open System Health',
          'url', 'https://instrata-project-tools.fly.dev/system-health'))
      )
    ))
  );
$$;

-- ── 6. Watchdog ─────────────────────────────────────────────────────────────────
-- Pure SQL, so it still works when the system-health function is failing.
create or replace function public.health_watchdog()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_newest   timestamptz;
  v_settings public.health_settings;
  v_url      text;
  v_title    text;
  v_lines    text[];
  v_color    text;
begin
  select max(checked_at) into v_newest from health_checks where enabled;
  select * into v_settings from health_settings where id = 1;

  if v_newest is null or v_newest < now() - interval '20 minutes' then
    if v_settings.watchdog_notified_at is not null then return 'stale, already notified'; end if;
    v_title := 'System Health: automatic checks have stopped';
    v_lines := array[
      case when v_newest is null then 'No checks have run yet.'
           else 'No checks have run since ' || to_char(v_newest at time zone 'America/New_York', 'Mon FMDD FMHH12:MI AM') || ' ET.' end,
      'Nothing will alert until they resume. Check the system-health-tick cron job and the system-health function logs.'];
    v_color := 'attention';
    update health_settings set watchdog_notified_at = now() where id = 1;
  elsif v_settings.watchdog_notified_at is not null then
    v_title := 'System Health: automatic checks are running again';
    v_lines := array['Checks resumed at ' || to_char(v_newest at time zone 'America/New_York', 'FMHH12:MI AM') || ' ET.'];
    v_color := 'good';
    update health_settings set watchdog_notified_at = null where id = 1;
  else
    return 'ok';
  end if;

  -- In-app bell: admins who opted in.
  insert into notifications (user_id, type, title, message)
  select p.id, 'system_health', v_title, array_to_string(v_lines, ' ')
    from profiles p
    join notification_preferences np on np.user_id = p.id and np.type = 'system_health' and np.enabled
   where p.role = 'admin';

  -- Teams.
  v_url := health_teams_url();
  if v_settings.teams_enabled and v_url is not null then
    perform net.http_post(
      url := v_url,
      headers := jsonb_build_object('Content-Type', 'application/json'),
      body := health_teams_card(v_title, v_lines, v_color),
      timeout_milliseconds := 10000);
  end if;
  return v_title;
end;
$$;
revoke all on function public.health_watchdog() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'system-health-watchdog';
    perform cron.schedule('system-health-watchdog', '*/10 * * * *', 'select public.health_watchdog();');
    raise notice 'scheduled system-health-watchdog';
  else
    raise notice 'pg_cron not enabled: system-health-watchdog NOT scheduled';
  end if;
end $$;
