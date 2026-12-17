-- Wiki Notes: Claude builds rooms (spec: Product Spec/wiki-notes-spec.md §10).
-- Needs add_wiki_notes.sql. Replaces apply_note_filing() and undo_note_filing().
--
--   new_rooms[]   rooms (or the one project-wide entry) Claude creates from a note,
--                 referenced elsewhere in the plan as "new:<key>"
--   context       fills the wiki's Summary / Scope / Design basis, only while blank
--   receipts      new filing actions room_created and context_filled, each with Undo
--
-- Runs as the signed-in user (security invoker), so the wiki's member-only write
-- rules apply. Safe to re-run.

alter table public.project_note_filings drop constraint if exists project_note_filings_action_check;
alter table public.project_note_filings add constraint project_note_filings_action_check check (action in (
  'decision_added', 'question_raised', 'question_answered', 'action_item_added', 'room_appended',
  'room_created', 'context_filled'
));

-- ── Resolve a plan room reference: an existing room id, or "new:<key>" ───────
-- Text after the "**Note, Dec 16 (Name):**" marker: on the same line for plain
-- prose, on a new paragraph when it starts with a list, heading, quote or table
-- (inline, those wouldn't render as markdown blocks).
create or replace function public.note_marker_sep(p_text text)
returns text
language sql
immutable
as $$
  select case when p_text ~ '^\s*([-*+] |[0-9]+[.)] |#|>|\|)' then E'\n\n' else ' ' end;
$$;

create or replace function public.note_plan_room(p_ref text, p_new jsonb, p_project uuid)
returns uuid
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_ref text := nullif(btrim(coalesce(p_ref, '')), '');
  v_id  uuid;
begin
  if v_ref is null then
    return null;
  end if;
  if v_ref like 'new:%' then
    v_id := nullif(p_new->>substr(v_ref, 5), '')::uuid;
    if v_id is null then
      raise exception 'apply_note_filing: % is not one of the new rooms in this plan', v_ref;
    end if;
    return v_id;
  end if;
  if v_ref !~ '^[0-9a-fA-F-]{36}$' or not exists (select 1 from public.wiki_rooms where id = v_ref::uuid and project_id = p_project) then
    raise exception 'apply_note_filing: room % is not in this project', v_ref;
  end if;
  return v_ref::uuid;
end;
$$;

-- ── undo_note_filing(): reverse one change ───────────────────────────────────
create or replace function public.undo_note_filing(p_filing_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  f       public.project_note_filings%rowtype;
  v_q     public.wiki_questions%rowtype;
  v_r     public.wiki_rooms%rowtype;
  v_block text;
  v_room  text;
  v_field text;
  v_cur   text;
  dep     record;
begin
  if auth.uid() is null then
    raise exception 'undo_note_filing: not signed in';
  end if;
  select * into f from public.project_note_filings where id = p_filing_id for update;
  if not found then
    raise exception 'undo_note_filing: filing % not found', p_filing_id;
  end if;
  if not public.is_project_member(f.project_id) then
    raise exception 'Only members of this project can undo its wiki changes.';
  end if;
  if f.status = 'undone' then
    return jsonb_build_object('id', f.id, 'status', 'undone');
  end if;

  if f.action = 'decision_added' then
    delete from public.wiki_decisions where id = f.target_id;
  elsif f.action = 'question_raised' then
    delete from public.wiki_questions where id = f.target_id;
  elsif f.action = 'action_item_added' then
    delete from public.wiki_action_items where id = f.target_id;
  elsif f.action = 'question_answered' then
    select * into v_q from public.wiki_questions where id = f.target_id for update;
    if found then
      if v_q.status <> 'answered' or v_q.answer is distinct from (f.undo_payload->>'new_answer') then
        raise exception 'That question has changed since Claude answered it, so it can''t be undone automatically. Edit it by hand.';
      end if;
      update public.wiki_questions
         set status      = coalesce(f.undo_payload->>'status', 'open'),
             answer      = f.undo_payload->>'answer',
             answered_by = nullif(f.undo_payload->>'answered_by', '')::uuid,
             answered_at = nullif(f.undo_payload->>'answered_at', '')::timestamptz
       where id = f.target_id;
    end if;
  elsif f.action = 'room_appended' then
    v_block := f.undo_payload->>'block';
    select detail into v_room from public.wiki_rooms where id = f.target_id for update;
    if found then
      if v_block is null or position(v_block in coalesce(v_room, '')) = 0 then
        raise exception 'That room write-up has been edited since Claude added to it, so it can''t be undone automatically. Edit the room by hand.';
      end if;
      update public.wiki_rooms
         set detail = nullif(btrim(replace(v_room, v_block, ''), E' \n\r\t'), '')
       where id = f.target_id;
    end if;
  elsif f.action = 'room_created' then
    -- Undo what this note filed into the room first, then the room itself.
    for dep in
      select id from public.project_note_filings
       where note_id = f.note_id and room_id = f.target_id and status = 'applied' and id <> f.id
       order by created_at desc
    loop
      perform public.undo_note_filing(dep.id);
    end loop;
    select * into v_r from public.wiki_rooms where id = f.target_id for update;
    if found then
      if v_r.origin <> 'agent' then
        raise exception 'The room "%" has been edited by hand since Claude created it, so it can''t be undone automatically. Delete it from the room view if you want it gone.', v_r.room_name;
      end if;
      if exists (select 1 from public.project_note_filings where room_id = f.target_id and status = 'applied' and note_id <> f.note_id)
         or exists (select 1 from public.wiki_decisions where room_id = f.target_id)
         or exists (select 1 from public.wiki_questions where room_id = f.target_id)
         or exists (select 1 from public.wiki_labor where room_id = f.target_id)
         or exists (select 1 from public.wiki_room_bom_lines where room_id = f.target_id)
         or exists (select 1 from public.wiki_room_files where room_id = f.target_id)
         or exists (select 1 from public.wiki_action_items where room_id = f.target_id) then
        raise exception 'The room "%" has other work in it now (other notes, decisions, labor, BoM lines or files), so it can''t be undone automatically.', v_r.room_name;
      end if;
      delete from public.wiki_rooms where id = f.target_id;
    end if;
  elsif f.action = 'context_filled' then
    v_field := f.undo_payload->>'field';
    if v_field not in ('summary', 'scope_summary', 'design_basis') then
      raise exception 'undo_note_filing: unknown context field %', v_field;
    end if;
    execute format('select %I from public.project_wiki where id = $1', v_field) into v_cur using f.target_id;
    if v_cur is distinct from (f.undo_payload->>'value') then
      raise exception 'That part of the project context has been edited since Claude filled it, so it can''t be undone automatically.';
    end if;
    execute format('update public.project_wiki set %I = null where id = $1', v_field) using f.target_id;
  end if;

  update public.project_note_filings
     set status = 'undone', undone_at = now(), undone_by = auth.uid()
   where id = f.id;
  return jsonb_build_object('id', f.id, 'status', 'undone');
end;
$$;

grant execute on function public.undo_note_filing(uuid) to authenticated;

-- ── apply_note_filing(): write a filing plan in one transaction ──────────────
create or replace function public.apply_note_filing(
  p_note_id  uuid,
  p_plan     jsonb,
  p_model    text default null,
  p_replace  boolean default false
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  n          public.project_notes%rowtype;
  v_uid      uuid := auth.uid();
  v_author   text;
  v_label    text;
  v_marker   text;
  v_new      jsonb := '{}'::jsonb;
  v_key      text;
  v_kind     text;
  v_name     text;
  v_num      text;
  v_room     uuid;
  v_id       uuid;
  v_text     text;
  v_detail   text;
  v_block    text;
  v_owner    uuid;
  v_sort     int;
  v_area     numeric;
  v_wiki     uuid;
  v_field    text;
  v_cur      text;
  v_q        public.wiki_questions%rowtype;
  v_old      record;
  item       jsonb;
  v_count    int := 0;
begin
  if v_uid is null then
    raise exception 'apply_note_filing: not signed in';
  end if;
  select * into n from public.project_notes where id = p_note_id for update;
  if not found then
    raise exception 'apply_note_filing: note % not found', p_note_id;
  end if;
  if not public.is_project_member(n.project_id) then
    raise exception 'Only members of this project can file notes into its wiki.';
  end if;
  if p_plan is null or jsonb_typeof(p_plan) <> 'object' then
    raise exception 'apply_note_filing: plan must be an object';
  end if;

  if exists (select 1 from public.project_note_filings where note_id = n.id and status = 'applied') then
    if not p_replace then
      raise exception 'This note is already filed. Re-file it to replace its changes.';
    end if;
    for v_old in
      select id from public.project_note_filings where note_id = n.id and status = 'applied' order by created_at desc
    loop
      perform public.undo_note_filing(v_old.id);
    end loop;
  end if;

  select coalesce(nullif(full_name, ''), email, 'Someone') into v_author from public.profiles where id = n.noted_by;
  v_author := coalesce(v_author, 'Someone');
  v_label  := to_char(n.noted_at at time zone 'America/New_York', 'Mon FMDD');
  v_marker := format('**Note, %s (%s):**', v_label, v_author);

  -- New rooms (and the project-wide entry). An existing room with the same name
  -- (and number, when given), or the existing project-wide entry, is reused instead.
  for item in select * from jsonb_array_elements(coalesce(p_plan->'new_rooms', '[]'::jsonb)) loop
    v_key  := nullif(btrim(coalesce(item->>'key', '')), '');
    v_kind := coalesce(item->>'entry_kind', 'room');
    if v_kind not in ('room', 'subsystem', 'head_end', 'zone', 'project_wide') then v_kind := 'room'; end if;
    v_name := left(btrim(coalesce(item->>'room_name', '')), 200);
    if v_kind = 'project_wide' and v_name = '' then v_name := 'Project-wide'; end if;
    v_num  := nullif(left(btrim(coalesce(item->>'room_number', '')), 40), '');
    if v_key is null or v_name = '' then continue; end if;

    v_id := null;
    if v_kind = 'project_wide' then
      select id into v_id from public.wiki_rooms
       where project_id = n.project_id and entry_kind = 'project_wide' order by created_at limit 1;
    else
      select id into v_id from public.wiki_rooms
       where project_id = n.project_id
         and lower(btrim(room_name)) = lower(v_name)
         and (v_num is null or room_number is null or lower(btrim(room_number)) = lower(v_num))
       order by created_at limit 1;
    end if;

    if v_id is null then
      select coalesce(max(sort_order), 0) + 1 into v_sort from public.wiki_rooms where project_id = n.project_id;
      v_area := case when coalesce(item->>'area_sqft', '') ~ '^[0-9]+(\.[0-9]+)?$' then (item->>'area_sqft')::numeric end;
      v_text := left(btrim(coalesce(item->>'headline', '')), 300);
      v_detail := nullif(left(btrim(coalesce(item->>'detail', '')), 6000), '');
      insert into public.wiki_rooms (
        project_id, room_number, room_name, floor, sort_order, entry_kind, room_type, area_sqft,
        size_class, size_basis, has_conferencing, status, headline, detail, origin
      ) values (
        n.project_id, v_num, v_name,
        nullif(left(btrim(coalesce(item->>'floor', '')), 60), ''),
        case when v_kind = 'project_wide' then 0 else v_sort end,
        v_kind,
        nullif(left(btrim(coalesce(item->>'room_type', '')), 100), ''),
        v_area,
        case when item->>'size_class' in ('small_medium', 'large_xl', 'oversize') then item->>'size_class' end,
        case when item->>'size_basis' in ('sqft', 'seat_count', 'display_count', 'stated', 'undetermined') then item->>'size_basis' end,
        case when jsonb_typeof(item->'has_conferencing') = 'boolean' then (item->>'has_conferencing')::boolean end,
        'pending',
        coalesce(nullif(v_text, ''), v_name),
        case when v_detail is null then null else v_marker || public.note_marker_sep(v_detail) || v_detail end,
        'agent'
      )
      returning id into v_id;
      insert into public.project_note_filings (note_id, project_id, action, target_id, room_id, summary)
      values (n.id, n.project_id, 'room_created', v_id, v_id,
              left(case when v_kind = 'project_wide' then 'New entry: ' else 'New room: ' end
                   || concat_ws(' ', v_num, v_name), 600));
      v_count := v_count + 1;
    end if;
    v_new := v_new || jsonb_build_object(v_key, v_id);
  end loop;

  -- Project context: fill Summary / Scope / Design basis only while blank.
  if jsonb_typeof(p_plan->'context') = 'object' then
    select id into v_wiki from public.project_wiki where project_id = n.project_id;
    foreach v_field in array array['summary', 'scope_summary', 'design_basis'] loop
      v_text := left(btrim(coalesce(p_plan->'context'->>v_field, '')), 6000);
      if v_text = '' then continue; end if;
      if v_wiki is null then
        insert into public.project_wiki (project_id) values (n.project_id) returning id into v_wiki;
      end if;
      execute format('select %I from public.project_wiki where id = $1', v_field) into v_cur using v_wiki;
      if coalesce(btrim(v_cur), '') <> '' then continue; end if;
      execute format('update public.project_wiki set %I = $1 where id = $2', v_field) using v_text, v_wiki;
      insert into public.project_note_filings (note_id, project_id, action, target_id, summary, undo_payload)
      values (n.id, n.project_id, 'context_filled', v_wiki,
              left(case v_field when 'summary' then 'Wiki summary: ' when 'scope_summary' then 'Scope: ' else 'Design basis: ' end || v_text, 600),
              jsonb_build_object('field', v_field, 'value', v_text));
      v_count := v_count + 1;
    end loop;
  end if;

  -- Decisions
  for item in select * from jsonb_array_elements(coalesce(p_plan->'decisions', '[]'::jsonb)) loop
    v_room := public.note_plan_room(item->>'room_id', v_new, n.project_id);
    v_text := left(btrim(coalesce(item->>'title', '')), 300);
    if v_text = '' then continue; end if;
    insert into public.wiki_decisions (project_id, room_id, kind, title, rationale, source_ref, origin)
    values (n.project_id, v_room, coalesce(item->>'kind', 'rationale'), v_text,
            left(coalesce(item->>'rationale', ''), 4000),
            left(format('Note: %s, %s', coalesce(nullif(n.title, ''), p_plan->>'title', 'untitled'), v_label), 300),
            'agent')
    returning id into v_id;
    insert into public.project_note_filings (note_id, project_id, action, target_id, room_id, summary)
    values (n.id, n.project_id, 'decision_added', v_id, v_room, left('Decision: ' || v_text, 600));
    v_count := v_count + 1;
  end loop;

  -- New questions
  for item in select * from jsonb_array_elements(coalesce(p_plan->'questions', '[]'::jsonb)) loop
    v_room := public.note_plan_room(item->>'room_id', v_new, n.project_id);
    v_text := left(btrim(coalesce(item->>'question', '')), 1000);
    if v_text = '' then continue; end if;
    insert into public.wiki_questions (project_id, room_id, severity, question, context, status)
    values (n.project_id, v_room, coalesce(item->>'severity', 'estimating_escalation'), v_text,
            nullif(left(coalesce(item->>'context', ''), 2000), ''), 'open')
    returning id into v_id;
    insert into public.project_note_filings (note_id, project_id, action, target_id, room_id, summary)
    values (n.id, n.project_id, 'question_raised', v_id, v_room, left('Question: ' || v_text, 600));
    v_count := v_count + 1;
  end loop;

  -- Answers to open questions
  for item in select * from jsonb_array_elements(coalesce(p_plan->'answers', '[]'::jsonb)) loop
    select * into v_q from public.wiki_questions
     where id = nullif(item->>'question_id', '')::uuid and project_id = n.project_id
     for update;
    if not found or v_q.status <> 'open' then continue; end if;
    v_text := left(btrim(coalesce(item->>'answer', '')), 4000);
    if v_text = '' then continue; end if;
    update public.wiki_questions
       set status = 'answered', answer = v_text, answered_by = v_uid, answered_at = now()
     where id = v_q.id;
    insert into public.project_note_filings (note_id, project_id, action, target_id, room_id, summary, undo_payload)
    values (n.id, n.project_id, 'question_answered', v_q.id, v_q.room_id,
            left('Answered: ' || v_q.question, 600),
            jsonb_build_object('status', v_q.status, 'answer', v_q.answer,
                               'answered_by', v_q.answered_by, 'answered_at', v_q.answered_at,
                               'new_answer', v_text));
    v_count := v_count + 1;
  end loop;

  -- Action items
  for item in select * from jsonb_array_elements(coalesce(p_plan->'action_items', '[]'::jsonb)) loop
    v_room := public.note_plan_room(item->>'room_id', v_new, n.project_id);
    v_text := left(btrim(coalesce(item->>'text', '')), 500);
    if v_text = '' then continue; end if;
    select p.id into v_owner from public.profiles p
     where nullif(btrim(item->>'owner_name'), '') is not null
       and lower(p.full_name) = lower(btrim(item->>'owner_name'))
     limit 1;
    insert into public.wiki_action_items (project_id, room_id, note_id, text, owner_name, owner_id, due_date, origin)
    values (n.project_id, v_room, n.id, v_text, nullif(left(btrim(coalesce(item->>'owner_name', '')), 120), ''),
            v_owner, nullif(item->>'due_date', '')::date, 'agent')
    returning id into v_id;
    insert into public.project_note_filings (note_id, project_id, action, target_id, room_id, summary)
    values (n.id, n.project_id, 'action_item_added', v_id, v_room,
            left('Action: ' || v_text
                 || coalesce(' (' || nullif(btrim(item->>'owner_name'), '') || ')', '')
                 || coalesce(', due ' || to_char((nullif(item->>'due_date', ''))::date, 'Mon FMDD'), ''), 600));
    v_owner := null;
    v_count := v_count + 1;
  end loop;

  -- Room write-up additions (append only)
  for item in select * from jsonb_array_elements(coalesce(p_plan->'room_appends', '[]'::jsonb)) loop
    v_room := public.note_plan_room(item->>'room_id', v_new, n.project_id);
    v_text := left(btrim(coalesce(item->>'text', '')), 2000);
    if v_room is null or v_text = '' then continue; end if;
    select detail into v_detail from public.wiki_rooms where id = v_room for update;
    v_block := case when coalesce(btrim(v_detail, E' \n\r\t'), '') = '' then '' else E'\n\n' end || v_marker || public.note_marker_sep(v_text) || v_text;
    update public.wiki_rooms set detail = coalesce(v_detail, '') || v_block where id = v_room;
    insert into public.project_note_filings (note_id, project_id, action, target_id, room_id, summary, undo_payload)
    values (n.id, n.project_id, 'room_appended', v_room, v_room,
            left('Room write-up: ' || v_text, 600), jsonb_build_object('block', v_block));
    v_count := v_count + 1;
  end loop;

  update public.project_notes
     set text          = coalesce(nullif(left(btrim(coalesce(p_plan->>'summary', '')), 2000), ''), text),
         title         = coalesce(nullif(btrim(title), ''), nullif(left(btrim(coalesce(p_plan->>'title', '')), 200), '')),
         filing_status = 'filed',
         filed_at      = now(),
         filing_error  = null,
         filing_model  = left(p_model, 100)
   where id = n.id;

  return jsonb_build_object('note_id', n.id, 'changes', v_count);
end;
$$;

grant execute on function public.apply_note_filing(uuid, jsonb, text, boolean) to authenticated;
