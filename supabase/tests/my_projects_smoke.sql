-- Smoke test for add_my_projects.sql (My Day: My projects). Run in the SQL Editor
-- AFTER the migration. Runs as Seth on a fake day (2000-01-01), then raises an
-- error carrying the results, which rolls EVERYTHING back. Nothing is left behind.
-- Every line should end in "true".
do $$
declare
  v_uid    uuid;
  v_other  uuid;
  v_theirs uuid;
  v_p      uuid;
  v_a      uuid;
  v_b      uuid;
  v_out    text[] := '{}';
  n        int;
begin
  select id into v_uid from public.profiles where email = 'seth.powell@instrata.com';
  if v_uid is null then raise exception 'profile not found'; end if;
  select id into v_other from public.profiles where id <> v_uid order by id limit 1;
  if v_other is null then raise exception 'need a second profile'; end if;

  -- Someone else's project, made before switching to Seth (RLS would refuse it).
  insert into public.my_projects (user_id, name) values (v_other, 'Not Seth''s') returning id into v_theirs;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);

  -- ── Create, with and without dates ──
  insert into public.my_projects (name, start_date, end_date) values ('Smoke rollout', '2000-01-01', '2000-03-31') returning id into v_p;
  select count(*) into n from public.my_projects where id = v_p and user_id = v_uid;
  v_out := v_out || ('project created as Seth: ' || (n = 1))::text;

  begin
    insert into public.my_projects (name, start_date, end_date) values ('Backwards', '2000-03-01', '2000-01-01');
    v_out := v_out || 'end before start refused: false'::text;
  exception when check_violation then
    v_out := v_out || 'end before start refused: true'::text;
  end;

  begin
    insert into public.my_projects (name) values ('   ');
    v_out := v_out || 'blank name refused: false'::text;
  exception when check_violation then
    v_out := v_out || 'blank name refused: true'::text;
  end;

  select count(*) into n from public.my_projects where id = v_theirs;
  v_out := v_out || ('someone else''s project is invisible: ' || (n = 0))::text;

  -- ── Tasks ──
  insert into public.my_project_tasks (project_id, title) values (v_p, 'Write the training deck');
  insert into public.my_project_tasks (project_id, title, done_at) values (v_p, 'Pick pilot users', now());
  select count(*) into n from public.my_project_tasks where project_id = v_p;
  v_out := v_out || ('tasks added: ' || (n = 2))::text;

  begin
    insert into public.my_project_tasks (project_id, title) values (v_theirs, 'Sneaky');
    v_out := v_out || 'task on someone else''s project refused: false'::text;
  exception when insufficient_privilege then
    v_out := v_out || 'task on someone else''s project refused: true'::text;
  end;

  -- ── Linking My Day items ──
  perform public.save_briefing('{"date":"2000-01-01"}', jsonb_build_array(
    jsonb_build_object('source_key', 'mp:a', 'source', 'email', 'kind', 'respond', 'title', 'Item A', 'urgency', 2,
                       'my_project_id', v_p),
    jsonb_build_object('source_key', 'mp:b', 'source', 'teams', 'kind', 'do', 'title', 'Item B', 'urgency', 3)));
  select id into v_a from public.worklist_items where source_key = 'mp:a';
  select id into v_b from public.worklist_items where source_key = 'mp:b';
  select count(*) into n from public.worklist_items where id = v_a and my_project_id is null;
  v_out := v_out || ('save_briefing can''t add to a project: ' || (n = 1))::text;

  update public.worklist_items set my_project_id = v_p where id in (v_a, v_b);
  select count(*) into n from public.worklist_items where my_project_id = v_p;
  v_out := v_out || ('Seth adds items to his project: ' || (n = 2))::text;

  -- A re-run that updates the items keeps the link.
  perform public.save_briefing('{"date":"2000-01-01"}', jsonb_build_array(
    jsonb_build_object('source_key', 'mp:a', 'source', 'email', 'kind', 'respond', 'title', 'Item A again', 'urgency', 1),
    jsonb_build_object('source_key', 'mp:b', 'source', 'teams', 'kind', 'do', 'title', 'Item B', 'urgency', 3)));
  select count(*) into n from public.worklist_items where my_project_id = v_p;
  v_out := v_out || ('a re-run keeps the links: ' || (n = 2))::text;

  begin
    update public.worklist_items set my_project_id = v_theirs where id = v_a;
    v_out := v_out || 'linking to someone else''s project refused: false'::text;
  exception when insufficient_privilege then
    v_out := v_out || 'linking to someone else''s project refused: true'::text;
  end;

  -- ── Progress inputs: done tasks + done items ──
  update public.worklist_items set status = 'done' where id = v_a;
  select (select count(*) from public.my_project_tasks where project_id = v_p and done_at is not null)
       + (select count(*) from public.worklist_items where my_project_id = v_p and status = 'done')
    into n;
  v_out := v_out || ('2 of 4 done: ' || (n = 2))::text;

  -- ── Delete: tasks go, items stay (unlinked) ──
  delete from public.my_projects where id = v_p;
  select count(*) into n from public.my_project_tasks where project_id = v_p;
  v_out := v_out || ('deleting a project deletes its tasks: ' || (n = 0))::text;
  select count(*) into n from public.worklist_items where id in (v_a, v_b) and my_project_id is null;
  v_out := v_out || ('deleting a project keeps its My Day items, unlinked: ' || (n = 2))::text;

  raise exception E'MY PROJECTS SMOKE TEST (all rolled back):\n%', array_to_string(v_out, E'\n');
end $$;
