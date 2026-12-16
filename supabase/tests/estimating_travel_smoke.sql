-- Smoke test for add_estimating_travel.sql. Run AFTER the migration
-- (npx supabase db query --linked -f supabase/tests/estimating_travel_smoke.sql).
-- Works on "Test Review Flow", then raises an error carrying the results, which
-- rolls EVERYTHING back.
do $$
declare
  v_project  uuid := '610f09f5-b4ad-48d6-b6e4-e4deb9d7c601';
  v_admin    uuid;
  v_outsider uuid;
  v_est      uuid;
  v_ts       uuid;
  v_trip     uuid;
  v_pid      uuid;
  v_out      text[] := '{}';
  n          int;
begin
  select id into v_admin from public.profiles where role = 'admin' order by created_at limit 1;
  select p.id into v_outsider from public.profiles p
   where p.role <> 'admin'
     and not exists (select 1 from public.project_member_roles r where r.project_id = v_project and r.user_id = p.id)
   limit 1;

  select count(*) into n from public.review_config where key in ('est_mileage_rate', 'est_mileage_rate_effective', 'est_airfare_east', 'est_airfare_west', 'est_rental_car_day');
  v_out := v_out || ('travel settings seeded: ' || n);

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  insert into public.est_estimates (project_id, branch_miles) values (v_project, 120) returning id into v_est;
  v_out := v_out || 'branch_miles column: true'::text;
  insert into public.est_locations (estimate_id, name, kind) values (v_est, 'Technical Services', 'technical_services') returning id into v_ts;
  insert into public.est_travel (estimate_id, label, inputs) values (v_est, 'Install crew', '{"people":2}') returning id, project_id into v_trip, v_pid;
  v_out := v_out || ('travel project_id filled: ' || (v_pid = v_project));
  insert into public.est_items (estimate_id, location_id, role, manufacturer, model, qty, unit_cost, unit_price, travel_ref)
    values (v_est, v_ts, 'travel', 'Instrata', 'Hotel', 8, 131, 163.75, v_trip);

  perform set_config('request.jwt.claims', json_build_object('sub', v_outsider, 'role', 'authenticated')::text, true);
  select count(*) into n from public.est_travel where id = v_trip;
  v_out := v_out || ('outsider can read travel: ' || (n = 1));
  begin
    insert into public.est_travel (estimate_id, label) values (v_est, 'Nope');
    v_out := v_out || 'outsider insert blocked: false'::text;
  exception when insufficient_privilege then
    v_out := v_out || 'outsider insert blocked: true'::text;
  end;
  begin
    insert into public.gsa_perdiem_cache (zip, fiscal_year, lodging, mie) values ('27609', 2026, '{}', 74);
    v_out := v_out || 'users can''t write the GSA cache: false'::text;
  exception when insufficient_privilege then
    v_out := v_out || 'users can''t write the GSA cache: true'::text;
  end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  delete from public.est_travel where id = v_trip;
  select count(*) into n from public.est_items where travel_ref = v_trip;
  v_out := v_out || ('deleting a trip deletes its lines: ' || (n = 0));

  raise exception E'SMOKE RESULTS (rolled back):\n%', array_to_string(v_out, E'\n');
end $$;
