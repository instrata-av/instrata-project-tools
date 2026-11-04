-- Sync: people columns across the job boards, 2026-11-04 (Seth). Both schemas.
-- Run once in the SQL Editor; safe to re-run. Needs sync_cleanliness.sql and
-- sync_won_tasks.sql. Deploy the engine first (older engines ignore people_sync).
--
-- Each person column has a home board, copied to the same column on the other
-- boards for the same job (matched by Project ID). The home board wins: an edit
-- on a copy is put back.
--   Programmer           Programming → Post-Sales
--   Post-Sales Engineer  Post-Sales  → Programming
--   Pre-Sales Engineer   Pre-Sales   → Post-Sales, Programming
--
-- people_sync starts OFF in both schemas. Turn it on in public only: the sandbox
-- engine reads the production Post-Sales and Programming boards.
--   update public.config_settings set value = 'true'::jsonb where key = 'people_sync';
do $$
declare
  s text;
begin
  foreach s in array array['public', 'sync_sandbox'] loop
    if to_regclass(format('%I.config_field_registry', s)) is null then
      continue;
    end if;

    execute format($q$
      insert into %I.config_field_registry (semantic_key, board_key, monday_column_id, column_type, owner, title) values
        ('postsales.postsales_engineer', 'postsales',   'person',        'people', 'monday', 'Post-Sales Engineer'),
        ('programming.programmer',       'programming', 'person',        'people', 'monday', 'Programmer'),
        ('programming.project_id',       'programming', 'text_mm8c80v0', 'text',   'monday', 'Project ID (copied from Pre-Sales)')
      on conflict (semantic_key) do update
        set monday_column_id = excluded.monday_column_id, column_type = excluded.column_type, title = excluded.title, updated_at = now()
    $q$, s);

    execute format($q$
      insert into %I.config_settings (key, value, description) values
        ('people_sync', 'false'::jsonb,
         'Copy Programmer / Post-Sales Engineer / Pre-Sales Engineer between the Pre-Sales, Post-Sales and Programming boards by Project ID; the home board wins (Seth 2026-11-04). public only: the sandbox reads the production boards.')
      on conflict (key) do update set description = excluded.description, updated_at = now()
    $q$, s);
  end loop;
end $$;
