-- Enable RLS on project_code_counters.
--
-- Supabase's security scanner (and Postgres best practice) flags any table in
-- the PostgREST-exposed `public` schema that does not have row level security
-- enabled, because without it the table is reachable by the anon/authenticated
-- API roles.
--
-- This counter table is internal: it is only ever read or written through the
-- generate_project_code() and seed_project_code_counter() functions, which are
-- called exclusively by the monday-webhook and monday-backfill edge functions
-- using the service_role key. The service_role bypasses RLS, so enabling RLS
-- with NO policies is exactly what we want here — it denies all direct
-- anon/authenticated PostgREST access while leaving the edge-function path
-- (and any future SECURITY DEFINER access) fully functional. The frontend
-- never touches this table directly.

ALTER TABLE public.project_code_counters ENABLE ROW LEVEL SECURITY;

-- Intentionally no policies: direct client access is never needed.
