-- Wiki Notes (Claude-filed): full notes in the project wiki, filed into decisions,
-- questions, action items and room write-ups by Claude, with a receipt and undo.
-- Spec: Product Spec/wiki-notes-spec.md. Needs add_project_wiki.sql and add_brain_pages.sql.
--
--   project_notes            + title, body_md, note_kind, attendees, filing_* columns
--   wiki_action_items        new: action items pulled from notes (or added by hand)
--   project_note_filings     new: one row per change Claude made from a note (receipt + undo)
--   apply_note_filing()      writes a filing plan in one transaction (optionally replacing
--                            the note's earlier filing)
--   undo_note_filing()       reverses one change, refusing if it was hand-edited since
--   search_project_wiki()    note branch now searches title and full body too
--
-- Everything runs as the signed-in user (security invoker), so the wiki's member-only
-- write rules apply to Claude's filing exactly as they do to hand edits. Safe to re-run.

-- ── project_notes: full notes ────────────────────────────────────────────────
alter table public.project_notes
  add column if not exists title         text check (char_length(title) <= 200),
  add column if not exists body_md       text check (char_length(body_md) <= 50000),
  add column if not exists note_kind     text not null default 'thought',
  add column if not exists attendees     text check (char_length(attendees) <= 1000),
  add column if not exists filing_status text not null default 'none',
  add column if not exists filed_at      timestamptz,
  add column if not exists filing_error  text check (char_length(filing_error) <= 1000),
  add column if not exists filing_model  text check (char_length(filing_model) <= 100);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'project_notes_note_kind_check') then
    alter table public.project_notes
      add constraint project_notes_note_kind_check check (note_kind in ('meeting', 'site_visit', 'thought'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'project_notes_filing_status_check') then
    alter table public.project_notes
      add constraint project_notes_filing_status_check check (filing_status in ('none', 'pending', 'filed', 'failed'));
  end if;
end $$;

-- Search over title + summary + full body (was summary only). A generated column's
-- expression can't be altered, so drop and re-add it (and its index) once.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'project_notes' and column_name = 'search_tsv'
       and generation_expression ilike '%body_md%'
  ) then
    drop index if exists public.idx_project_notes_search;
    alter table public.project_notes drop column if exists search_tsv;
    alter table public.project_notes add column search_tsv tsvector generated always as (
      setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
      setweight(to_tsvector('english', coalesce(text, '')), 'A') ||
      setweight(to_tsvector('english', coalesce(body_md, '')), 'B')
    ) stored;
    create index idx_project_notes_search on public.project_notes using gin (search_tsv);
  end if;
end $$;

-- ── wiki_action_items ────────────────────────────────────────────────────────
create table if not exists public.wiki_action_items (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects(id) on delete cascade,
  room_id     uuid references public.wiki_rooms(id) on delete set null,
  note_id     uuid references public.project_notes(id) on delete set null,
  text        text not null check (btrim(text) <> '' and char_length(text) <= 500),
  owner_name  text check (char_length(owner_name) <= 120),
  owner_id    uuid references public.profiles(id) on delete set null,
  due_date    date,
  done        boolean not null default false,
  done_at     timestamptz,
  done_by     uuid references public.profiles(id) on delete set null,
  origin      text not null default 'human' check (origin in ('agent', 'human', 'agent_human_edited')),
  created_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists idx_wiki_action_items_project on public.wiki_action_items (project_id, done, due_date);
create index if not exists idx_wiki_action_items_note on public.wiki_action_items (note_id);

drop trigger if exists trg_wiki_action_items_updated_at on public.wiki_action_items;
create trigger trg_wiki_action_items_updated_at
  before update on public.wiki_action_items
  for each row execute function public.set_updated_at();

-- ── project_note_filings ─────────────────────────────────────────────────────
create table if not exists public.project_note_filings (
  id            uuid primary key default gen_random_uuid(),
  note_id       uuid not null references public.project_notes(id) on delete cascade,
  project_id    uuid not null references public.projects(id) on delete cascade,
  action        text not null check (action in
                  ('decision_added', 'question_raised', 'question_answered', 'action_item_added', 'room_appended')),
  target_id     uuid not null,
  room_id       uuid references public.wiki_rooms(id) on delete set null,
  summary       text not null check (char_length(summary) <= 600),
  undo_payload  jsonb not null default '{}'::jsonb,
  status        text not null default 'applied' check (status in ('applied', 'undone')),
  filed_by      uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at    timestamptz not null default now(),
  undone_at     timestamptz,
  undone_by     uuid references public.profiles(id) on delete set null
);
create index if not exists idx_project_note_filings_note on public.project_note_filings (note_id, created_at);

-- ── RLS: open read, member-gated writes (same as the rest of the wiki) ───────
do $$
declare
  t text;
begin
  foreach t in array array['wiki_action_items', 'project_note_filings']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "Authenticated users can view %s" on public.%I', t, t);
    execute format('drop policy if exists "Members can insert %s" on public.%I', t, t);
    execute format('drop policy if exists "Members can update %s" on public.%I', t, t);
    execute format('drop policy if exists "Members can delete %s" on public.%I', t, t);
    execute format(
      'create policy "Authenticated users can view %s" on public.%I for select to authenticated using (true)', t, t);
    execute format(
      'create policy "Members can insert %s" on public.%I for insert to authenticated with check (public.is_project_member(project_id))', t, t);
    execute format(
      'create policy "Members can update %s" on public.%I for update to authenticated using (public.is_project_member(project_id)) with check (public.is_project_member(project_id))', t, t);
    execute format(
      'create policy "Members can delete %s" on public.%I for delete to authenticated using (public.is_project_member(project_id))', t, t);
  end loop;
end $$;

revoke all on public.wiki_action_items, public.project_note_filings from anon;
grant select, insert, update, delete on public.wiki_action_items, public.project_note_filings to authenticated;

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
  v_block text;
  v_room  text;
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
  end if;

  update public.project_note_filings
     set status = 'undone', undone_at = now(), undone_by = auth.uid()
   where id = f.id;
  return jsonb_build_object('id', f.id, 'status', 'undone');
end;
$$;

grant execute on function public.undo_note_filing(uuid) to authenticated;

-- ── apply_note_filing(): write a filing plan in one transaction ──────────────
-- p_plan (validated by the wiki-note-file edge function; re-checked here):
--   { title, summary,
--     decisions:    [{ title, rationale, kind, room_id }],
--     questions:    [{ question, context, severity, room_id }],
--     answers:      [{ question_id, answer }],
--     action_items: [{ text, owner_name, due_date, room_id }],
--     room_appends: [{ room_id, text }] }
-- p_replace = true undoes the note's earlier (still applied) filing first: re-file.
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
  v_room     uuid;
  v_id       uuid;
  v_text     text;
  v_detail   text;
  v_block    text;
  v_owner    uuid;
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

  -- Decisions
  for item in select * from jsonb_array_elements(coalesce(p_plan->'decisions', '[]'::jsonb)) loop
    v_room := nullif(item->>'room_id', '')::uuid;
    if v_room is not null and not exists (select 1 from public.wiki_rooms where id = v_room and project_id = n.project_id) then
      raise exception 'apply_note_filing: room % is not in this project', v_room;
    end if;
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
    v_room := nullif(item->>'room_id', '')::uuid;
    if v_room is not null and not exists (select 1 from public.wiki_rooms where id = v_room and project_id = n.project_id) then
      raise exception 'apply_note_filing: room % is not in this project', v_room;
    end if;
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
    v_room := nullif(item->>'room_id', '')::uuid;
    if v_room is not null and not exists (select 1 from public.wiki_rooms where id = v_room and project_id = n.project_id) then
      raise exception 'apply_note_filing: room % is not in this project', v_room;
    end if;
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
    v_room := nullif(item->>'room_id', '')::uuid;
    v_text := left(btrim(coalesce(item->>'text', '')), 2000);
    if v_room is null or v_text = '' then continue; end if;
    select detail into v_detail from public.wiki_rooms where id = v_room and project_id = n.project_id for update;
    if not found then
      raise exception 'apply_note_filing: room % is not in this project', v_room;
    end if;
    v_block := case when coalesce(btrim(v_detail, E' \n\r\t'), '') = '' then '' else E'\n\n' end || v_marker || ' ' || v_text;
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

-- ── search_project_wiki(): note branch searches title and full body ──────────
-- Same as add_brain_pages.sql, except the 'note' branch.
create or replace function public.search_project_wiki(
  p_project_id uuid,
  p_query      text,
  p_limit      int default 25
)
returns table (
  kind        text,      -- 'wiki' | 'room' | 'decision' | 'question' | 'note'
  id          uuid,
  room_id     uuid,
  room_label  text,
  title       text,
  snippet     text,
  rank        real
)
language sql
stable
set search_path = public
as $$
  with q as (
    select websearch_to_tsquery('english', coalesce(p_query, '')) as tsq
  ),
  hits as (
    select 'room'::text as kind, r.id, r.id as room_id, r.headline as title, r.search_tsv as tsv,
           concat_ws(E'\n', r.headline, r.detail, r.validation_notes) as body
    from public.wiki_rooms r, q
    where r.project_id = p_project_id and r.search_tsv @@ q.tsq
    union all
    select 'decision', d.id, d.room_id, d.title, d.search_tsv,
           concat_ws(E'\n', d.title, d.rationale, d.source_ref)
    from public.wiki_decisions d, q
    where d.project_id = p_project_id and d.search_tsv @@ q.tsq
    union all
    select 'question', qs.id, qs.room_id, qs.question, qs.search_tsv,
           concat_ws(E'\n', qs.question, qs.context, qs.answer, qs.resolution)
    from public.wiki_questions qs, q
    where qs.project_id = p_project_id and qs.search_tsv @@ q.tsq
    union all
    select 'wiki', w.id, null::uuid, 'Project context', w.search_tsv,
           concat_ws(E'\n', w.summary, w.scope_summary, w.design_basis)
    from public.project_wiki w, q
    where w.project_id = p_project_id and w.search_tsv @@ q.tsq
    union all
    select 'note', n.id, null::uuid,
           'Note · ' || to_char(n.noted_at at time zone 'America/New_York', 'Mon DD, YYYY')
             || coalesce(' · ' || nullif(n.title, ''), ''),
           n.search_tsv, concat_ws(E'\n', n.text, n.body_md)
    from public.project_notes n, q
    where n.project_id = p_project_id and n.search_tsv @@ q.tsq
  )
  select
    h.kind,
    h.id,
    h.room_id,
    (select concat_ws(' ', nullif(r.room_number, ''), r.room_name) from public.wiki_rooms r where r.id = h.room_id) as room_label,
    h.title,
    ts_headline('english', h.body, q.tsq,
      'MaxWords=45, MinWords=20, ShortWord=3, MaxFragments=2, FragmentDelimiter=" … "') as snippet,
    ts_rank(h.tsv, q.tsq) as rank
  from hits h, q
  where numnode(q.tsq) > 0
  order by rank desc, h.kind
  limit greatest(1, least(coalesce(p_limit, 25), 200));
$$;

grant execute on function public.search_project_wiki(uuid, text, int) to authenticated;
