-- Smoke test for add_estimating.sql. Run AFTER the migration
-- (npx supabase db query --linked -f supabase/tests/estimating_smoke.sql).
-- Works on "Test Review Flow" (610f09f5-b4ad-48d6-b6e4-e4deb9d7c601), then
-- raises an error carrying the results, which rolls EVERYTHING back.
do $$
declare
  v_project  uuid := '610f09f5-b4ad-48d6-b6e4-e4deb9d7c601';
  v_admin    uuid;
  v_outsider uuid;
  v_other    uuid;
  v_est      uuid;
  v_l0 uuid; v_l1 uuid; v_l2 uuid; v_l3 uuid; v_l4 uuid; v_l5 uuid; v_l6 uuid; v_room uuid;
  v_item     uuid;
  v_pid      uuid;
  v_depth    int;
  v_out      text[] := '{}';
  ok         boolean;
  n          int;
begin
  select id into v_admin from public.profiles where role = 'admin' order by created_at limit 1;
  select p.id into v_outsider from public.profiles p
   where p.role <> 'admin'
     and not exists (select 1 from public.project_member_roles r where r.project_id = v_project and r.user_id = p.id)
   limit 1;
  if v_admin is null or v_outsider is null then raise exception 'need an admin and a non-admin profile'; end if;
  select id into v_other from public.projects where id <> v_project order by created_at limit 1;

  -- ── Seeds ──
  select count(*) into n from public.est_regions;
  v_out := v_out || ('regions seeded: ' || n);
  select count(*) into n from public.est_labor_rates;
  v_out := v_out || ('labor rates seeded: ' || n);
  select count(*) into n from public.review_config where key like 'est\_%';
  v_out := v_out || ('calc defaults seeded: ' || n);

  -- ── As an admin ──
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  insert into public.est_estimates (project_id, client_name, business_unit) values (v_project, 'Smoke Client', 'Southeast') returning id into v_est;
  begin
    insert into public.est_estimates (project_id) values (v_project);
    v_out := v_out || 'second estimate on the project blocked: false'::text;
  exception when unique_violation then
    v_out := v_out || 'second estimate on the project blocked: true'::text;
  end;

  -- project_id comes from the parent even when the client sends another one.
  insert into public.est_locations (estimate_id, project_id, name) values (v_est, coalesce(v_other, v_project), 'Building A')
    returning id, project_id into v_l0, v_pid;
  v_out := v_out || ('project_id taken from the estimate: ' || (v_pid = v_project));

  insert into public.est_locations (estimate_id, parent_id, name) values (v_est, v_l0, 'L1') returning id into v_l1;
  insert into public.est_locations (estimate_id, parent_id, name) values (v_est, v_l1, 'L2') returning id into v_l2;
  insert into public.est_locations (estimate_id, parent_id, name) values (v_est, v_l2, 'L3') returning id into v_l3;
  insert into public.est_locations (estimate_id, parent_id, name) values (v_est, v_l3, 'L4') returning id into v_l4;
  insert into public.est_locations (estimate_id, parent_id, name, typical_count) values (v_est, v_l4, 'L5', 4) returning id, depth into v_l5, v_depth;
  v_out := v_out || ('5th sublocation depth = 5: ' || (v_depth = 5));
  begin
    insert into public.est_locations (estimate_id, parent_id, name) values (v_est, v_l5, 'L6') returning id into v_l6;
    v_out := v_out || '6th sublocation blocked: false'::text;
  exception when others then
    v_out := v_out || '6th sublocation blocked: true'::text;
  end;
  begin
    update public.est_locations set parent_id = v_l3 where id = v_l1;
    v_out := v_out || 'cycle blocked: false'::text;
  exception when others then
    v_out := v_out || 'cycle blocked: true'::text;
  end;
  -- Moving L2 to the top recomputes the subtree's depth.
  update public.est_locations set parent_id = null where id = v_l2;
  select depth into v_depth from public.est_locations where id = v_l5;
  v_out := v_out || ('subtree depth recomputed after a move: ' || (v_depth = 3));

  insert into public.est_locations (estimate_id, name, kind) values (v_est, 'Labor and Services', 'labor_services');
  begin
    insert into public.est_locations (estimate_id, name, kind) values (v_est, 'Labor and Services 2', 'labor_services');
    v_out := v_out || 'one system location per kind: false'::text;
  exception when unique_violation then
    v_out := v_out || 'one system location per kind: true'::text;
  end;

  insert into public.est_locations (estimate_id, name) values (v_est, 'Room 101') returning id into v_room;
  insert into public.est_items (estimate_id, location_id, role, manufacturer, model, qty, unit_cost, unit_price)
    values (v_est, v_room, 'equipment', 'Sony', 'FW-85BZ40H', 2, 2000, 2857.1429) returning id, project_id into v_item, v_pid;
  v_out := v_out || ('item project_id filled: ' || (v_pid = v_project));
  insert into public.est_item_labor (item_id, labor_type, hours_per_unit, summary) values (v_item, 'Install', 6, 'Display');
  begin
    delete from public.est_locations where id = v_room;
    v_out := v_out || 'location with lines can''t be deleted: false'::text;
  exception when foreign_key_violation then
    v_out := v_out || 'location with lines can''t be deleted: true'::text;
  end;

  -- ── As a non-admin without the pre-sales role ──
  perform set_config('request.jwt.claims', json_build_object('sub', v_outsider, 'role', 'authenticated')::text, true);
  select count(*) into n from public.est_items where estimate_id = v_est;
  v_out := v_out || ('outsider can read lines: ' || (n = 1));
  begin
    insert into public.est_items (estimate_id, location_id, role, manufacturer, model) values (v_est, v_room, 'equipment', 'X', 'Y');
    v_out := v_out || 'outsider insert blocked: false'::text;
  exception when insufficient_privilege then
    v_out := v_out || 'outsider insert blocked: true'::text;
  end;
  update public.est_items set qty = 99 where id = v_item;
  select qty = 2 into ok from public.est_items where id = v_item;
  v_out := v_out || ('outsider update has no effect: ' || ok);

  -- ── Give them the pre-sales role (as admin), then they can edit ──
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  insert into public.project_members (project_id, user_id) values (v_project, v_outsider) on conflict do nothing;
  insert into public.project_member_roles (project_id, user_id, role_key) values (v_project, v_outsider, 'pre_sales_engineer');
  perform set_config('request.jwt.claims', json_build_object('sub', v_outsider, 'role', 'authenticated')::text, true);
  update public.est_items set qty = 3 where id = v_item;
  select qty = 3 into ok from public.est_items where id = v_item;
  v_out := v_out || ('pre-sales engineer can edit: ' || ok);
  begin
    update public.est_labor_rates set unit_price = 1 where region = 'Southeast' and labor_type = 'Install';
    get diagnostics n = row_count;
    v_out := v_out || ('non-admin can''t change region rates: ' || (n = 0));
  end;

  -- ── Deleting the estimate cascades everything ──
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  delete from public.est_estimates where id = v_est;
  select count(*) into n from public.est_locations where estimate_id = v_est;
  v_out := v_out || ('estimate delete cascades: ' || (n = 0));

  raise exception E'SMOKE RESULTS (rolled back):\n%', array_to_string(v_out, E'\n');
end $$;
