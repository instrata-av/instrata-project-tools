-- Smoke test for add_drawings_log.sql + add_drawing_scrub.sql. Run in the SQL
-- Editor AFTER both migrations. Works on "Test Review Flow"
-- (610f09f5-b4ad-48d6-b6e4-e4deb9d7c601), then raises an error carrying the
-- results, which rolls EVERYTHING back. Nothing is left behind.
do $$
declare
  v_project  uuid := '610f09f5-b4ad-48d6-b6e4-e4deb9d7c601';
  v_admin    uuid;
  v_outsider uuid;
  v_set      uuid;
  v_typ      uuid;
  v_room     uuid;
  v_ref      uuid;
  v_item     uuid;
  v_other    uuid;
  v_pid      uuid;
  v_out      text[] := '{}';
  n          int;
begin
  select id into v_admin from public.profiles where role = 'admin' order by created_at limit 1;
  -- A non-admin who isn't on the project team, isn't its creator, owner or pre-sales engineer.
  select p.id into v_outsider from public.profiles p
   where p.role <> 'admin'
     and not exists (select 1 from public.project_members m where m.project_id = v_project and m.user_id = p.id)
     and not exists (select 1 from public.projects pr where pr.id = v_project
                      and p.id in (coalesce(pr.created_by, '00000000-0000-0000-0000-000000000000'),
                                   coalesce(pr.owner_id, '00000000-0000-0000-0000-000000000000'),
                                   coalesce(pr.legacy_engineer_id, '00000000-0000-0000-0000-000000000000')))
   limit 1;
  if v_admin is null or v_outsider is null then raise exception 'need an admin and an outsider profile'; end if;
  select id into v_other from public.projects where id <> v_project order by created_at limit 1;

  -- ── As an admin: build a tiny set ──
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  insert into public.dw_sets (project_id, name) values (v_project, 'SMOKE SET') returning id into v_set;
  insert into public.dw_typicals (set_id, code, name) values (v_set, 'MR1', 'Large Meeting Room') returning id into v_typ;
  insert into public.dw_rooms (set_id, room_number, room_name, typical_id) values (v_set, '1-1.601', 'Meeting Room', v_typ) returning id into v_room;
  -- project_id is filled from the parent, even when the client sends another one.
  insert into public.dw_refs (set_id, project_id, tag, description) values (v_set, coalesce(v_other, v_project), 'TV1', 'Flat Panel Display') returning id, project_id into v_ref, v_pid;
  v_out := v_out || ('project_id taken from the parent set: ' || (v_pid = v_project));
  insert into public.dw_ref_items (ref_id, manufacturer, model) values (v_ref, 'Sony', 'FW-85BZ40H') returning id into v_item;
  insert into public.dw_placements (ref_id, typical_id, count) values (v_ref, v_typ, 1);
  v_out := v_out || 'admin builds a set: true'::text;

  begin
    insert into public.dw_placements (ref_id, typical_id, room_id) values (v_ref, v_typ, v_room);
    v_out := v_out || 'placement with typical AND room rejected: false'::text;
  exception when check_violation then
    v_out := v_out || 'placement with typical AND room rejected: true'::text;
  end;
  begin
    insert into public.dw_placements (ref_id) values (v_ref);
    v_out := v_out || 'placement with neither rejected: false'::text;
  exception when check_violation then
    v_out := v_out || 'placement with neither rejected: true'::text;
  end;
  begin
    insert into public.dw_refs (set_id, tag) values (v_set, 'tv1');
    v_out := v_out || 'duplicate tag (any case) rejected: false'::text;
  exception when unique_violation then
    v_out := v_out || 'duplicate tag (any case) rejected: true'::text;
  end;

  -- Client writes to scrub tables are refused, even for an admin (function only).
  begin
    insert into public.dw_scrub_runs (project_id, set_id, run_number) values (v_project, v_set, 1);
    v_out := v_out || 'client insert into dw_scrub_runs refused: false'::text;
  exception when insufficient_privilege then
    v_out := v_out || 'client insert into dw_scrub_runs refused: true'::text;
  end;
  begin
    insert into public.dw_scrub_decisions (project_id, set_id, line_key, decision) values (v_project, v_set, 'X|Y|ADD', 'approved');
    v_out := v_out || 'client insert into dw_scrub_decisions refused: false'::text;
  exception when insufficient_privilege then
    v_out := v_out || 'client insert into dw_scrub_decisions refused: true'::text;
  end;

  -- ── As the outsider: reads, can't write ──
  perform set_config('request.jwt.claims', json_build_object('sub', v_outsider, 'role', 'authenticated')::text, true);
  select count(*) into n from public.dw_ref_items where id = v_item;
  v_out := v_out || ('outsider can read: ' || (n = 1));
  begin
    insert into public.dw_ref_items (ref_id, manufacturer, model) values (v_ref, 'X', 'Y');
    v_out := v_out || 'outsider insert refused: false'::text;
  exception when insufficient_privilege then
    v_out := v_out || 'outsider insert refused: true'::text;
  end;
  update public.dw_ref_items set model = 'HACKED' where id = v_item;
  get diagnostics n = row_count;
  v_out := v_out || ('outsider update changes nothing: ' || (n = 0));
  v_out := v_out || ('outsider dw_can_send false: ' || (not public.dw_can_send(v_project)));
  v_out := v_out || ('outsider dw_can_review false: ' || (not public.dw_can_review(v_project)));

  -- ── No dw_ constraint points at project_bom_items ──
  perform set_config('role', 'postgres', true);
  select count(*) into n from pg_constraint c
   where c.contype = 'f' and c.conrelid::regclass::text like 'dw\_%'
     and c.confrelid = 'public.project_bom_items'::regclass;
  v_out := v_out || ('no FK to project_bom_items: ' || (n = 0));

  raise exception E'SMOKE RESULTS (rolled back):\n%', array_to_string(v_out, E'\n');
end $$;
