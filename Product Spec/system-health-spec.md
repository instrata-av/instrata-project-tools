# System Health
## Instrata Project Tools — Feature Specification

**Version:** 0.1 (draft for review)
**Status:** Phase 1 in progress. D-1 and D-2 decided 2026-12-28; the rest of §9 is open.
**Date:** 2026-12-28
**Module:** Admin / platform
**Branch:** `worktree-system-health`
**Depends on:** Salesforce ↔ monday sync engine (`sync-engine/`), Vendor Connections (`vendor-price-sync`), Lead Finder worker (`leadfinder-worker/`), Project Tools MCP server (`mcp-server/`), D-Tools edge functions, bug reports (`add_bug_reports.sql`), notifications (`add_notifications.sql`)

---

## 1. Goal

One admin page that answers "is everything live?" at a glance, before the team starts reporting problems.

1. **See it.** Every integration the app depends on gets a card with a status (Healthy / Degraded / Down / Unknown), the one number that matters, and a 24-hour history strip.
2. **Triage it.** Bug reports move here from the home admin dashboard, so "is something broken?" has one home.
3. **Be told about it.** Each check has thresholds. When a check crosses one and stays there, the admin gets notified, and again when it recovers.

Audience for v1: admins only (`profiles.role = 'admin'`), which in practice means Seth.

### Non-goals

- A public status page or anything staff-facing. Members never see this page or its sidebar item.
- Replacing Fly or Supabase dashboards for logs, metrics, or billing. Cards link out to those for depth.
- Auto-remediation (restarting machines, replaying webhooks). The page may link to existing manual actions (e.g. "Run now" on a vendor connection) but does not act on its own.
- Uptime monitoring of third-party sites themselves (Salesforce, monday). We check *our* connection to them.

---

## 2. What already exists

Most of the signal is already being written; the gap is that nothing reads it in one place.

| Integration | Runs on | Signals already recorded | Gaps |
|---|---|---|---|
| Salesforce sync engine | Fly `instrata-sync-engine` (always on) | `GET /healthz` (shallow, `{ok:true}`); `GET /status` (needs `x-internal-secret`) returns mode, inbox stats, jobs, drift. Tables: `engine_status` (`boot`, `last_sweep`, `monday_webhooks:<boardId>`, `monday_labels`, …), `webhook_inbox` (`status pending/done/error`, `attempts`, `error_text`, `received_at`), `event_log` (`event_type = 'sync_failure'`), `watermark` (`sf_sweep`) | `/healthz` doesn't touch the DB |
| monday webhooks | Sync engine ingress → `webhook_inbox (source='monday')`; edge function `monday-webhook` → `projects` | Engine side: inbox rows and `engine_status.monday_webhooks:*` | `monday-webhook` edge function records nothing; errors go to `console.error` only |
| D-Tools API | Edge functions `dtools-list-projects`, `dtools-project-lookup`, `dtools-import-project`, `dtools-review-notes` (static `DTOOLS_API_KEY`) | `dtools_review_note_pushes` (`status pending/imported/failed`, `error_message`) | Lookups and imports aren't logged; no heartbeat |
| Vendor connections | Edge function `vendor-price-sync`, pg_cron `vendor-price-sync-tick` every 5 min | `vendor_connections` (`enabled`, `next_run_at`, `last_run_at`, `last_status`); `vendor_sync_runs` (`status`, `errors`, `not_authorized`, `error`, `heartbeat_at`, `finished_at`); `op:"status"` reports which secrets are set | None significant. Midwich uploads (`vendor_price_lists`) are manual, so there's no schedule to check |
| Lead engine | Fly `instrata-leadfinder` (always on), daily run at `SCHEDULE_HOUR_ET` (06:00) | `lf_setting` key `worker_status` heartbeat every minute (`heartbeat_at`, `sam_key`, `aps_configured`, `disk`); `lf_run` (`status running/succeeded/partial/failed`); `lf_source_run` (`status`, `error`); `lf_source.last_success_at`; `lf_secret` APS OAuth (`expires_at`, `refreshed_at`) | `SAM_API_KEY` expires every 90 days and nothing records the date |
| MCP server | Fly `instrata-project-tools-mcp` (`min_machines_running = 1`) | `GET /healthz` (shallow); `oauth_access_tokens.last_used_at` | No log of tool calls or errors; no Fly http check configured |
| MS Graph / SharePoint | Edge functions `ms-graph-*` and `email-triage` (Personal Ops, retiring 2026-12-28; not monitored), `sharepoint-*` | `ms_graph_tokens (expires_at, updated_at)` per user | A dead refresh token fails silently; Azure app secret (`GRAPH_CLIENT_SECRET`) expiry isn't recorded; no run logs |
| Bug reports | `bug_reports` table; `BugReportsCard` inside `AdminDashboardSection` | Status, reporter, created_at | — |
| Notifications | `notifications` + `notification_preferences`, `NotificationBell` | In-app bell works today (`bug_status_changed`) | No outbound email or Teams sender anywhere in the code |

The only pg_cron jobs today are `vendor-price-sync-tick`, `vendor-price-history-prune` and `oauth-cleanup-nightly`. Everything else is scheduled inside the Fly apps.

---

## 3. Where it lives (UX)

### 3.1 Sidebar

- New item **System Health** (`lucide` `HeartPulse` / `Activity`), route `/system-health`.
- Placed in the sidebar footer, directly above **Report a Bug**, so it's pinned to the bottom regardless of whether a project is open.
- Rendered only when `isAdmin`. The route itself redirects non-admins to `/` (RLS is the real guard; see §5.6).
- Shows a small status dot: green when all checks are healthy, amber if any are Degraded, red if any are Down. No dot when results are missing/stale (the page explains why).
- Source of the dot: one lightweight query for the current worst status (§5.5), refreshed every 60 s while the app is open and on window focus.

### 3.2 Page layout

Three tabs: **Connections** (default), **Bug reports**, **Alert rules**.

**Connections tab**

- **Status banner:** "All systems healthy" / "1 connection degraded" / "2 connections down", plus "Checked 2 min ago" and a **Run checks now** button.
- **Connection cards** (2-column grid), one per integration in §4. Each card shows:
  - status dot + name,
  - one headline line (e.g. "Inbox 0 pending · sweep 22 min ago"),
  - a 24-hour strip of 24 hourly cells colored by the worst status in that hour,
  - click to expand: each sub-check with its value, threshold, and last error text; links out (Fly app dashboard, Supabase function logs, the relevant settings page, e.g. Vendor Connections).
- **Credentials and expiries** card: one row per tracked secret/token, showing days until expiry or last refresh time, amber inside the warning window (§4.8).
- **Open alerts** list (Phase 3): currently open alerts with opened time and an Acknowledge button.

**Bug reports tab**

- The existing `BugReportsCard`, moved as-is (same table, same statuses, same reporter join).
- The home admin dashboard (`AdminDashboardSection`) keeps a one-line "N open bug reports →" link to this tab instead of the full card (see D-2).
- The tab label shows the open count.

**Alert rules tab** (Phase 3)

- A table of every check: enabled, warning threshold, critical threshold, notify on/off, quiet-hours toggle.
- Notification channel settings (§6.3) and a **Send test alert** button.

---

## 4. Check catalog

Each check has a stable key, a computed value, and default warn/critical thresholds. Defaults below are starting points; all are editable in Phase 3. "Biz hours" = weekdays 07:00–19:00 America/New_York; checks marked with it are evaluated as Healthy outside those hours (no traffic is expected).

### 4.1 Salesforce sync engine

| Key | Measures | Warn | Critical |
|---|---|---|---|
| `sync.up` | `GET https://instrata-sync-engine.fly.dev/healthz` responds 200 | — | non-200 or timeout (10 s) |
| `sync.status` | `GET /status` with `x-internal-secret`; mode and drift | drift reported | call fails |
| `sync.inbox_backlog` | `webhook_inbox` rows with `status='pending'` and `received_at` older than 5 min | ≥ 10 | ≥ 50 |
| `sync.inbox_errors` | `webhook_inbox` rows with `status='error'` received in last 24 h | ≥ 1 | ≥ 10 |
| `sync.last_sweep` | age of `engine_status['last_sweep'].updated_at` (hourly job) | > 2 h | > 6 h |
| `sync.failures_24h` | `event_log` rows with `event_type='sync_failure'` in last 24 h | ≥ 3 | ≥ 15 |
| `sync.sf_auth` | Salesforce client-credentials token request succeeds (via `/status`, or the sweep's success as proxy) | — | fails |

### 4.2 monday webhooks

| Key | Measures | Warn | Critical |
|---|---|---|---|
| `monday.engine_last_event` | newest `webhook_inbox.received_at` where `source='monday'` (biz hours) | > 2 h | > 8 h |
| `monday.engine_webhooks_registered` | `engine_status['monday_webhooks:*']` present for every configured board | — | any missing |
| `monday.fn_last_event` | newest success recorded by the `monday-webhook` edge function in `integration_heartbeats` (§5.2; new) (biz hours) | > 4 h | > 24 h |
| `monday.fn_errors_24h` | errors recorded by `monday-webhook` in last 24 h | ≥ 1 | ≥ 10 |

### 4.3 D-Tools API

| Key | Measures | Warn | Critical |
|---|---|---|---|
| `dtools.ping` | cheapest authenticated D-Tools call (first page of projects, page size 1) succeeds; response time | > 5 s | error / 401 / timeout |
| `dtools.review_push_failures` | `dtools_review_note_pushes` with `status='failed'` in last 7 days | ≥ 1 | ≥ 5 |
| `dtools.fn_errors_24h` | errors recorded by `dtools-*` functions in `integration_heartbeats` | ≥ 1 | ≥ 5 |

The ping runs at most every 30 min (not every 5) to stay well inside any API rate limit.

### 4.4 Vendor connections

One sub-check set per row in `vendor_connections` where `enabled = true` (today: TD SYNNEX).

| Key | Measures | Warn | Critical |
|---|---|---|---|
| `vendor.<key>.last_run` | `last_status` of the most recent run | `completed` with `errors > 0` | `failed` |
| `vendor.<key>.overdue` | `now() - next_run_at` (the scheduled run didn't start) | > 1 h | > 6 h |
| `vendor.<key>.stuck` | a `running` run that has made no progress in 15 min (`progress_at`, stamped by a trigger when `processed` moves; `heartbeat_at` is a lease cleared between ticks, so it can't be used) | — | present |
| `vendor.<key>.not_authorized` | `not_authorized` count on the latest completed run | ≥ 1 | ≥ 25 % of priced |
| `vendor.tick` | last successful `vendor-price-sync-tick` in `cron.job_run_details` | > 15 min | > 1 h |

### 4.5 Lead engine

| Key | Measures | Warn | Critical |
|---|---|---|---|
| `leads.up` | `GET https://instrata-leadfinder.fly.dev/healthz` | — | non-200 / timeout |
| `leads.heartbeat` | age of `lf_setting['worker_status'].heartbeat_at` | > 5 min | > 15 min |
| `leads.daily_run` | latest `lf_run` with `trigger='scheduled'`: status and age | `partial`, or none in 26 h | `failed`, or none in 50 h |
| `leads.source_errors` | `lf_source_run` rows with errors on the latest run | ≥ 1 source | ≥ half of enabled sources |
| `leads.aps_token` | APS refresh still working: `lf_secret.refreshed_at` age | > 2 h | refresh error recorded / > 24 h |
| `leads.disk` | `worker_status.disk` used % | > 80 % | > 95 % |

### 4.6 MCP server

| Key | Measures | Warn | Critical |
|---|---|---|---|
| `mcp.up` | `GET https://instrata-project-tools-mcp.fly.dev/healthz` (or the custom domain, per config) | — | non-200 / timeout |
| `mcp.last_used` | newest `oauth_access_tokens.last_used_at` (informational) | — | — |

Phase 2 also adds a Fly `[[http_service.checks]]` block to `mcp-server/fly.toml` so Fly restarts a hung machine.

### 4.7 Platform (optional card, see D-3)

| Key | Measures | Warn | Critical |
|---|---|---|---|
| `platform.cron_failures` | `cron.job_run_details` rows with `status='failed'` in last 24 h | ≥ 1 | ≥ 5 |
| `platform.sharepoint` | app-only Graph token request succeeds (via a cheap call from `sharepoint-project-files`) | — | fails |

### 4.8 Credentials and expiries

Secrets that expire on a date we know but no system records. Stored in `credential_expiries` (§5.2) and entered by hand.

| Credential | Used by | Expiry | Warn | Critical |
|---|---|---|---|---|
| `SAM_API_KEY` | Lead engine | every 90 days | 14 days before | 3 days before / expired |
| Azure app secret (`GRAPH_CLIENT_SECRET`) | SharePoint functions | set in Azure (typically 6–24 months) | 30 days | 7 days |
| D-Tools API key | D-Tools functions | none known (tracked, no date) | — | — |
| TD SYNNEX client secret | Vendor connections | per TD SYNNEX portal | 30 days | 7 days |

Rows with automatic signals (APS OAuth, MS Graph delegated token) show their live refresh state instead of a date.

---

## 5. Architecture

### 5.1 Flow

```
pg_cron 'system-health-tick' (*/5 * * * *)
   └─ net.http_post → edge function system-health {op:"run"}
         ├─ SQL checks (one RPC: health_collect_sql())   → values
         ├─ HTTP checks (Fly /healthz, sync /status, D-Tools ping) → values
         ├─ evaluate thresholds (health_checks)          → status per check
         ├─ insert health_check_results (one row per check per run)
         ├─ update health_checks.current_*               (latest state)
         └─ Phase 3: open/close health_alerts → notify (§6)

App  /system-health
   ├─ reads health_checks (current) + health_hourly(24h) RPC
   └─ "Run checks now" → system-health {op:"run"} (admin JWT)
```

Same cron → vault → edge-function pattern as `vendor-price-sync-tick` (vault secrets `system_health_function_url`, `system_health_cron_secret`).

### 5.2 New tables

All in `public`, admin-only RLS (§5.6).

**`health_checks`** — one row per check: definition, thresholds, current state.

| Column | Type | Notes |
|---|---|---|
| `key` | text PK | e.g. `sync.inbox_backlog` |
| `group_key` | text | card: `sync`, `monday`, `dtools`, `vendor`, `leads`, `mcp`, `platform`, `credentials` |
| `label` | text | shown on the card |
| `enabled` | boolean | default true |
| `warn_threshold`, `crit_threshold` | numeric null | null = level not used |
| `comparison` | text | `gt` / `lt` / `eq` |
| `biz_hours_only` | boolean | §4 |
| `notify` | boolean | Phase 3 |
| `min_interval_min` | int | e.g. 30 for `dtools.ping` |
| `current_status` | text | `healthy` / `degraded` / `down` / `unknown` |
| `current_value` | jsonb | number + display text + detail (last error) |
| `status_since` | timestamptz | when `current_status` last changed |
| `consecutive_bad` | int | for alert debounce |
| `checked_at` | timestamptz | |

Seeded by migration with the catalog in §4. Vendor checks are generated per enabled connection.

**`health_check_results`** — history.

| Column | Type |
|---|---|
| `id` | bigserial PK |
| `check_key` | text FK |
| `run_id` | uuid |
| `status` | text |
| `value` | jsonb |
| `checked_at` | timestamptz (indexed with `check_key`) |

Pruned to 30 days by a nightly cron (~25 checks × 288 runs/day ≈ 7 k rows/day ≈ 210 k rows retained; small).

**`integration_heartbeats`** — fills the gaps for functions that log nothing.

| Column | Type | Notes |
|---|---|---|
| `source` | text PK | `monday-webhook`, `dtools-import-project`, `sharepoint-project-files`, … |
| `last_ok_at` | timestamptz | |
| `last_error_at` | timestamptz | |
| `last_error` | text | truncated to 500 chars |
| `ok_count_24h`, `error_count_24h` | int | rolling counters reset by the prune job |

Written by a tiny shared helper `supabase/functions/_shared/heartbeat.ts` (`beat(source)`, `beatError(source, err)`), one upsert per invocation, fire-and-forget so it never slows or fails the real work.

**`credential_expiries`**

| Column | Type |
|---|---|
| `key` | text PK |
| `label` | text |
| `used_by` | text |
| `expires_at` | date null |
| `warn_days`, `crit_days` | int |
| `notes` | text (where to rotate it) |
| `updated_by`, `updated_at` | |

**`health_alerts`** (Phase 3)

| Column | Type |
|---|---|
| `id` | uuid PK |
| `check_key` | text FK |
| `severity` | `degraded` / `down` |
| `opened_at`, `resolved_at`, `acknowledged_at`, `acknowledged_by` | |
| `last_notified_at` | timestamptz |
| `notify_count` | int |

**`health_settings`** (Phase 3): single-row config — channel, Teams workflow URL / email recipient, reminder interval, quiet hours.

### 5.3 Edge function `system-health`

Ops:

- `run` — runs all due checks. Auth: cron secret header **or** an admin JWT. Each HTTP check has a 10 s timeout and runs in parallel. A check that throws becomes `unknown` with the error text, never fails the whole run.
- `status` — returns `health_checks` + 24 h hourly buckets for the page (alternatively two RPCs; see §5.5).

New function secrets: `ENGINE_INTERNAL_SECRET` (to call the sync engine's `/status`), `DTOOLS_API_KEY` (already set for other functions), Fly base URLs as config.

### 5.4 SQL checks

A `security definer` function `health_collect_sql()` returns one row per SQL-backed check (`key`, `value numeric`, `detail jsonb`). Keeping the reads in SQL means one round trip and no table-level grants to the function for `cron.job_run_details`.

### 5.5 Reading from the app (egress)

Mindful of the November egress overage:

- Page load: `health_checks` (~30 rows) + `health_hourly_24h()` RPC returning pre-bucketed `(check_key, hour, worst_status)` — a few hundred small rows. Never the raw results table.
- Sidebar dot: `health_overall_status()` RPC returning one value, 60 s poll only while the tab is visible.
- No Realtime subscription in v1.

### 5.6 Security

- RLS on all new tables: `select`/`update` only for admins, using the same `exists (select 1 from profiles where id = auth.uid() and role = 'admin')` test as `bug_reports` and `vendor_connections` (or reuse `cutsheet_is_admin()`). Inserts into results/alerts only by the service role.
- `credential_expiries` stores dates and notes, never secret values.
- Error text copied from integrations is truncated and shown as plain text.

---

## 6. Alerts and notifications (Phase 3)

### 6.1 When an alert opens

- A check's status worsens (healthy → degraded, or → down) **and** stays there for `alert_after_runs` consecutive runs (default 2 ≈ 10 min). One blip doesn't alert.
- Down alerts ignore quiet hours. Degraded alerts during quiet hours wait until quiet hours end.
- One open alert per check; escalation from degraded to down updates the alert and notifies again.

### 6.2 Follow-ups

- **Reminder** every `reminder_hours` (default 4) while the alert is open and unacknowledged.
- **Acknowledge** (page button) stops reminders but keeps the alert open.
- **Resolved** notification when the check returns to healthy for 2 consecutive runs; the alert closes.
- **Digest** (optional): a 7 AM weekday summary of anything degraded overnight, even if it recovered.

### 6.3 Channels

| Channel | Status | Notes |
|---|---|---|
| In-app bell | Works today | Insert into `notifications` with `type='system_health'`, `related_id = health_alerts.id`; respects `notification_preferences` |
| Microsoft Teams | New | Post to a Teams channel/chat through a Power Automate "When a Teams webhook request is received" workflow URL. No IT consent needed; URL stored as a function secret |
| Email | New | Microsoft Graph `sendMail` with app-only permission `Mail.Send` (needs IT admin consent; should be scoped to one mailbox with an application access policy) |

Decided (D-1): in-app bell + Teams. Email is not planned.

### 6.4 Watching the watcher

If the checker itself stops (cron disabled, function failing), no alert can fire. Two guards:

1. The page shows "Results are stale (last run 47 min ago)" whenever the newest `checked_at` is > 15 min old, and the sidebar dot disappears.
2. The sync engine (always on, already has timers) checks hourly that `max(health_checks.checked_at)` is < 30 min old and, if not, posts to the same Teams URL. This catches a dead Supabase cron, though not a full Supabase outage (acceptable for v1).

---

## 7. Phases

### Phase 1 — The page (answer "is everything live?")

- Sidebar item + `/system-health` route, admin-gated.
- Bug reports tab (move `BugReportsCard`; slim link left on home dashboard).
- `system-health` edge function with `run` op; SQL checks + Fly `/healthz` pings + sync `/status` + D-Tools ping.
- `health_checks` table seeded with §4.1–4.6 and current-state columns only; page runs checks on load and on **Run checks now**. No cron, no history yet.

**Done when:** opening the page shows a correct status for all six integrations, and stopping a Fly machine turns its card red on the next refresh.

**As built (2026-12-28):**
- Files: `supabase/migrations/add_system_health.sql`, `supabase/functions/system-health/`, `app/src/lib/systemHealth.ts`, `app/src/pages/SystemHealthPage.tsx`, sidebar footer in `Layout.tsx`, dashboard link in `AdminDashboardSection.tsx`.
- With no cron yet, results refresh while an admin has the app open: the sidebar hook (and the page) run the checks when the newest result is over 10 min old, at most once per 5 min per tab. Phase 2's pg_cron tick replaces this.
- Vendor checks are one set across all enabled API connections (worst wins, each connection listed in the detail) instead of one set per connection. `vendor.not_authorized` is left out: TD SYNNEX always has some unauthorized SKUs, so it would sit at Degraded.
- `monday.fn_*` and `dtools.fn_errors_24h` need `integration_heartbeats`, so they move to Phase 2.
- The Alert rules tab is read-only (thresholds and their wording); editing comes in Phase 3.
- New function secret: `ENGINE_INTERNAL_SECRET` (same value as the sync engine's). Without it `sync.status` shows Unknown.

### Phase 2 — History and gaps

- pg_cron `system-health-tick`, `health_check_results`, 24 h strips, 30-day prune.
- `integration_heartbeats` + `_shared/heartbeat.ts`, wired into `monday-webhook`, `dtools-*`, `sharepoint-*`, `ms-graph-*`.
- `credential_expiries` + the Credentials card, seeded with SAM, Azure, TD SYNNEX.
- Fly http check for the MCP server.
- Platform card if D-3 is yes.

**Done when:** the strip shows 24 h of real history, and a forced error in `monday-webhook` shows on its card within 5 min.

**As built (2026-12-28, branch `feature/system-health-phase-2`):**
- Migration `add_system_health_phase2.sql` (run after Phase 1): `health_checks.direction`, a `credentials` group, `health_check_results`, `health_group_hourly_24h()`, `integration_heartbeats` + `integration_errors` + `integration_beat()`, `credential_expiries` (a trigger keeps one `cred.<key>` check per row), the collector with the new checks, `health_prune()`, and the two cron jobs.
- Cron auth: the migration generates `system_health_cron_secret` straight into Vault; the function checks the header with `health_cron_secret_ok()`, so no function secret to copy. The only manual setup is the Vault secret `system_health_function_url`. `verify_jwt` is now off for `system-health`; admin calls still verify the JWT and role in code.
- The app no longer re-runs stale checks itself. Stale results (no run in 15 min) show a warning naming the cron job, and the sidebar dot disappears (§6.4).
- Heartbeats are wired into `monday-webhook` (explicit success/error calls) and the four `dtools-*` functions (a `withHeartbeat` wrapper: 2xx = success, 5xx or throw = error, 4xx ignored). SharePoint and MS Graph are not wired yet: their checks belong to the Platform card, which waits on D-3.
- New checks: `monday.fn_last_event` (business hours, 4 h / 24 h), `monday.fn_errors_24h`, `dtools.fn_errors_24h`, and one `cred.*` per credential. Credential warning windows live on the credential row, not the Alert rules tab.
- The Credentials card lets an admin set or change each expiry date; D-Tools is tracked as "does not expire".
- `mcp-server/fly.toml` gets a `/healthz` check, so merging redeploys the MCP server through `deploy-mcp.yml`.

### Phase 3 — Alert rules and notifications

- Alert rules tab (edit thresholds, enable/notify toggles).
- `health_alerts`, `health_settings`, debounce/reminder/resolve logic.
- In-app + chosen external channel; Send test alert.
- Sync-engine watchdog (§6.4).

**Done when:** stopping the lead worker produces one Teams message within ~10 min, a reminder 4 h later if untouched, and a "resolved" message after restart.

**As built (2026-12-28, branch `feature/system-health-phase-3`):**
- Decisions: D-5 in-app alerts go to admins who opt in ("Send me alerts in the bell", stored as `notification_preferences` type `system_health`; off by default). D-6 quiet hours 21:00–06:00 ET hold Degraded only, editable. Watchdog: SQL-only for now; the sync-engine watchdog (catches a full Supabase outage) is deferred.
- Migration `add_system_health_phase3.sql`: `health_checks.consecutive_ok`, `health_settings` (one row), `health_alerts` (one open per check), `health_teams_url()` / `health_teams_configured()` reading the Vault secret `system_health_teams_webhook_url`, `health_teams_card()`, `health_watchdog()` + cron `system-health-watchdog` every 10 min (alerts once when no run in 20 min, and again when runs resume).
- `system-health/alerts.ts` runs after every check run: opens, escalates, reminds and resolves alerts per §6.1–6.2, and sends one Teams Adaptive Card plus one bell notification per opted-in admin per run. Credential alerts remind once a day instead of every `reminder_hours`. Alert failures are logged and never fail the run. New op `test_alert`.
- Alert rules tab: an Alerts card (Teams on/off and whether the workflow URL is set, bell opt-in, alert-after / resolve-after runs, reminder hours, quiet hours, Send test alert) and a rules table with per-check Alerts and On toggles and editable thresholds (numeric checks only; pass/fail rules and credential windows stay fixed here).
- Connections tab: an Alerts list (open, plus resolved in the last 24 h) with Acknowledge, which stops reminders.
- Manual setup: a Power Automate workflow "When a Teams webhook request is received" → post card to a chat or channel; its HTTP URL goes into Vault as `system_health_teams_webhook_url`.

---

## 8. Risks

- **False alarms from quiet periods.** monday/SF traffic is bursty and near zero at night and on weekends. Mitigated by `biz_hours_only` and by preferring "is the pipe up" checks over "has traffic arrived" checks.
- **Probe cost.** D-Tools and TD SYNNEX calls count against vendor limits; probes run at most every 30 min and use the smallest request.
- **Secrets sprawl.** The health function needs `ENGINE_INTERNAL_SECRET` and the D-Tools key. Both already exist elsewhere; this is one more place to rotate them (recorded in `credential_expiries.notes`).
- **Staging vs production.** `instrata-sync-engine-staging` exists. v1 monitors production only; staging can be added as config if useful.

---

## 9. Open decisions

| # | Decision | Options | Recommendation |
|---|---|---|---|
| D-1 | External alert channel | Teams (Power Automate workflow) / email (Graph `Mail.Send`, IT consent) / both | **Decided: Teams** (plus the in-app bell) |
| D-2 | Bug reports on the home dashboard | Remove entirely / keep a one-line count link / keep the full card in both places | **Decided: one-line count link** |
| D-3 | Extra cards beyond the six | Platform card (cron failures, My Day Graph token, SharePoint) | Yes, Phase 2 |
| D-4 | Sidebar placement | Footer above Report a Bug / last item in the Workspace list above Settings | Footer |
| D-5 | Who gets alerts | Seth only / all admins / a named list | **Decided: admins who opt in** (bell); Teams goes to the workflow's chat/channel |
| D-6 | Quiet hours | None / 21:00–06:00 ET for Degraded only | **Decided: 21:00–06:00 ET, Degraded only** (editable) |
| D-7 | Monitor staging sync engine | Yes / no | No for v1 |
