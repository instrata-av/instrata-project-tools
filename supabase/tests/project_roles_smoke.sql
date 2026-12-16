-- Smoke test for add_project_member_roles.sql. Run in the SQL Editor AFTER the
-- migration. Works on "Test Review Flow" (610f09f5-b4ad-48d6-b6e4-e4deb9d7c601),
-- then raises an error carrying the results, which rolls EVERYTHING back.
do $$
declare
  v_project  uuid := '610f09f5-b4ad-48d6-b6e4-e4deb9d7c601';
  v_member   uuid;
  v_outsider uuid;
  v_out      text[] := '{}';
  n          int;
begin
  -- Two non-admins who aren't on the project: one becomes a member, one stays out.
  select p.id into v_member from public.profiles p
   where p.role <> 'admin'
     and not exists (select 1 from public.project_members m where m.project_id = v_project and m.user_id = p.id)
   order by p.created_at limit 1;
  select p.id into v_outsider from public.profiles p
   where p.role <> 'admin' and p.id <> v_member
     and not exists (select 1 from public.project_members m where m.project_id = v_project and m.user_id = p.id)
     and not exists (select 1 from public.projects pr where pr.id = v_project and pr.created_by = p.id)
   order by p.created_at limit 1;
  if v_member is null or v_outsider is null then raise exception 'need two non-admin profiles'; end if;

  insert into public.project_members (project_id, user_id) values (v_project, v_member);

  -- As the member: roles on themselves, then send/review by role.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  v_out := v_out || ('member: no roles, cannot send: ' || (not public.dw_can_send(v_project)));
  insert into public.project_member_roles (project_id, user_id, role_key) values (v_project, v_member, 'post_sales_engineer');
  v_out := v_out || ('post-sales engineer can send: ' || public.dw_can_send(v_project));
  v_out := v_out || ('post-sales engineer cannot review: ' || (not public.dw_can_review(v_project)));
  insert into public.project_member_roles (project_id, user_id, role_key) values (v_project, v_member, 'pre_sales_engineer');
  v_out := v_out || ('pre-sales engineer can review: ' || public.dw_can_review(v_project));
  begin
    insert into public.project_member_roles (project_id, user_id, role_key) values (v_project, v_member, 'not_a_role');
    v_out := v_out || 'unknown role rejected: false'::text;
  exception when foreign_key_violation then
    v_out := v_out || 'unknown role rejected: true'::text;
  end;

  -- As the outsider: reads roles, can't assign.
  perform set_config('request.jwt.claims', json_build_object('sub', v_outsider, 'role', 'authenticated')::text, true);
  select count(*) into n from public.project_member_roles where project_id = v_project and user_id = v_member;
  v_out := v_out || ('outsider sees the 2 roles: ' || (n = 2));
  begin
    insert into public.project_member_roles (project_id, user_id, role_key) values (v_project, v_member, 'programmer');
    v_out := v_out || 'outsider assign refused: false'::text;
  exception when insufficient_privilege then
    v_out := v_out || 'outsider assign refused: true'::text;
  end;

  -- Off the team: roles go too.
  perform set_config('role', 'postgres', true);
  delete from public.project_members where project_id = v_project and user_id = v_member;
  select count(*) into n from public.project_member_roles where project_id = v_project and user_id = v_member;
  v_out := v_out || ('removing from team removes roles: ' || (n = 0));

  raise exception E'SMOKE RESULTS (rolled back):\n%', array_to_string(v_out, E'\n');
end $$;
