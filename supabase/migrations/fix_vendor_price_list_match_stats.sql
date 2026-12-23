-- Fix for add_vendor_price_lists.sql (2026-12-23).
--
-- Uploading the Midwich price list failed with "canceling statement due to
-- statement timeout" in vendor_price_list_match, pass 1 rows 9001-12000.
--
-- Cause: matching starts right after ~21k rows are staged, before autovacuum
-- has analyzed them. The planner then thinks the new list has ~1 row and picks
-- a nested loop for "mark sku" that compares every row in the range with every
-- match the list has so far: 30.7M comparisons, 10.3 s on the 4th range, over
-- the 8 s API limit. Each range got slower (2.2, 5.3, 7.8, 9.8 s). Earlier
-- lists only got through when autoanalyze happened to run mid-upload.
--
-- Fix:
--   - the first match call (status 'loading') analyzes vendor_price_list_rows;
--   - learn_brands (once, between pass 1 and pass 2) analyzes
--     vendor_price_list_matches, which pass 2 joins against;
--   - "mark sku" only looks at matches in its own row range, by p_list_id.
-- Both functions are otherwise unchanged.

create or replace function public.vendor_price_list_match(p_list_id uuid, p_pass integer, p_from integer, p_to integer)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  lst  public.vendor_price_lists%rowtype;
  conn public.vendor_connections%rowtype;
  n    integer := 0;
begin
  if not public.vendor_can_upload() then raise exception 'not allowed to upload price lists'; end if;
  select * into lst from public.vendor_price_lists where id = p_list_id;
  if not found then raise exception 'price list % not found', p_list_id; end if;
  select * into conn from public.vendor_connections where id = lst.connection_id;
  if lst.status = 'loading' then
    update public.vendor_price_lists set status = 'matching' where id = p_list_id;
    -- The rows were just staged: without fresh statistics the planner treats
    -- the list as ~1 row and the joins below go quadratic.
    analyze public.vendor_price_list_rows;
  end if;

  if p_pass = 1 then
    delete from public.vendor_price_list_matches m
     where m.list_id = p_list_id and m.row_no between p_from and p_to and m.how <> 'manual';
    update public.vendor_price_list_rows
       set match = null, candidates = null
     where list_id = p_list_id and row_no between p_from and p_to
       and row_no not in (select row_no from public.vendor_price_list_matches where list_id = p_list_id and how = 'manual');

    insert into public.vendor_price_list_matches (list_id, row_no, product_id, how)
    select r.list_id, r.row_no, v.product_id, 'sku'
      from public.vendor_price_list_rows r
      join public.product_vendor_pricing v on v.vendor = conn.vendor_name and upper(v.vendor_sku) = upper(r.sku)
      join public.product_catalog p on p.id = v.product_id
      left join public.vendor_sku_map sm on sm.connection_id = conn.id and sm.product_id = v.product_id
     where r.list_id = p_list_id and r.row_no between p_from and p_to and r.sku is not null
       and not coalesce(p.discontinued, false)
       and sm.status is distinct from 'ignored'
    on conflict do nothing;
    get diagnostics n = row_count;

    update public.vendor_price_list_rows r
       set match = 'sku'
     where r.list_id = p_list_id and r.row_no between p_from and p_to
       and r.row_no in (select m.row_no from public.vendor_price_list_matches m
                         where m.list_id = p_list_id and m.row_no between p_from and p_to);
    return n;
  end if;

  -- pass 2. Catalog manufacturers each brand is known by: the brand map, plus
  -- every manufacturer its SKU matches landed on (e.g. KRAMER and Kramer Electronics).
  create temp table if not exists _vpl_bm (brand_key text, manufacturer text) on commit drop;
  truncate _vpl_bm;
  insert into _vpl_bm
  select b.brand_key, b.manufacturer
    from public.vendor_brand_map b
   where b.connection_id = conn.id and b.manufacturer is not null
  union
  select r.brand_key, p.manufacturer
    from public.vendor_price_list_matches m
    join public.vendor_price_list_rows r on r.list_id = m.list_id and r.row_no = m.row_no
    join public.product_catalog p on p.id = m.product_id
   where m.list_id = p_list_id and m.how = 'sku';

  -- Rows not matched by SKU → catalog products of a known manufacturer with the same model / part number.
  create temp table if not exists _vpl_hits (row_no integer, product_id uuid, manufacturer text, model_number text, usable boolean) on commit drop;
  truncate _vpl_hits;
  with todo as (
    select r.* from public.vendor_price_list_rows r
     where r.list_id = p_list_id and r.row_no between p_from and p_to and r.match is null
  ),
  keys as (
    select t.row_no, t.brand_key, public.vendor_norm_pn(k) as key
      from todo t, unnest(array[t.model, t.vendor_part]) as k
     where public.vendor_norm_pn(k) <> ''
  ),
  hits as (
    select k.row_no, k.brand_key, p.id, p.manufacturer, p.model_number, p.discontinued
      from keys k join public.product_catalog p on public.vendor_norm_pn(p.model_number) = k.key
    union
    select k.row_no, k.brand_key, p.id, p.manufacturer, p.model_number, p.discontinued
      from keys k join public.product_catalog p on public.vendor_norm_pn(p.part_number) = k.key
  )
  insert into _vpl_hits
  select distinct h.row_no, h.id, h.manufacturer, h.model_number,
         -- usable = can be linked: not discontinued, no row from this vendor yet, not ignored
         not coalesce(h.discontinued, false)
         and not exists (select 1 from public.product_vendor_pricing v where v.product_id = h.id and v.vendor = conn.vendor_name)
         and not exists (select 1 from public.vendor_sku_map sm
                          where sm.connection_id = conn.id and sm.product_id = h.id and sm.status = 'ignored')
    from hits h
    join _vpl_bm bm on bm.brand_key = h.brand_key and bm.manufacturer = h.manufacturer;

  with counted as (
    select row_no, count(*) as cnt,
           jsonb_agg(jsonb_build_object('product_id', product_id, 'manufacturer', manufacturer, 'model_number', model_number)) as c,
           min(product_id::text)::uuid as only_id
      from _vpl_hits where usable group by row_no
  ),
  ins as (
    insert into public.vendor_price_list_matches (list_id, row_no, product_id, how)
    select p_list_id, row_no, only_id, 'part' from counted where cnt = 1
    on conflict do nothing
    returning row_no
  )
  update public.vendor_price_list_rows r
     set match = case when c.cnt = 1 then 'part' else 'ambiguous' end,
         candidates = case when c.cnt > 1 then c.c end
    from counted c
   where r.list_id = p_list_id and r.row_no = c.row_no;
  get diagnostics n = row_count;

  -- Whatever is left: removed earlier, already in the catalog but not linkable
  -- (discontinued, priced under another SKU, ignored), not usable, or new.
  update public.vendor_price_list_rows r
     set match = case
                   when exists (select 1 from public.vendor_catalog_actions a
                                  join _vpl_bm bm on bm.brand_key = r.brand_key and bm.manufacturer = a.manufacturer
                                 where a.action = 'remove' and a.undone_at is null
                                   and a.model_number = coalesce(r.model, r.vendor_part, r.sku)) then 'removed'
                   when exists (select 1 from _vpl_hits h where h.row_no = r.row_no) then 'skip'
                   when r.dealer is null or r.dealer <= 0 or r.date_discontinued is not null
                        or coalesce(r.model, r.vendor_part, r.sku) is null then 'skip'
                   else 'new'
                 end
   where r.list_id = p_list_id and r.row_no between p_from and p_to and r.match is null;
  return n;
end $$;

-- Brand → manufacturer suggestions from the SKU matches (learned rows only; a
-- manufacturer an admin picked is never changed). Every brand in the list gets a row.
create or replace function public.vendor_price_list_learn_brands(p_list_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  lst public.vendor_price_lists%rowtype;
  n   integer;
begin
  if not public.vendor_can_upload() then raise exception 'not allowed to upload price lists'; end if;
  select * into lst from public.vendor_price_lists where id = p_list_id;
  -- Pass 1 just added this list's SKU matches; this step and pass 2 join on them.
  analyze public.vendor_price_list_matches;
  with brands as (
    select brand_key, min(brand) as brand
      from public.vendor_price_list_rows
     where list_id = p_list_id and brand_key <> ''
     group by brand_key
  ),
  top_mfr as (
    select distinct on (r.brand_key) r.brand_key, p.manufacturer
      from public.vendor_price_list_matches m
      join public.vendor_price_list_rows r on r.list_id = m.list_id and r.row_no = m.row_no
      join public.product_catalog p on p.id = m.product_id
     where m.list_id = p_list_id and m.how = 'sku'
     group by r.brand_key, p.manufacturer
     order by r.brand_key, count(*) desc, p.manufacturer
  )
  insert into public.vendor_brand_map (connection_id, brand_key, brand, manufacturer, source)
  select lst.connection_id, b.brand_key, b.brand, t.manufacturer, 'learned'
    from brands b left join top_mfr t on t.brand_key = b.brand_key
  on conflict (connection_id, brand_key) do update
     set brand        = excluded.brand,
         manufacturer = case when vendor_brand_map.source = 'learned'
                             then coalesce(excluded.manufacturer, vendor_brand_map.manufacturer)
                             else vendor_brand_map.manufacturer end,
         updated_at   = now();
  get diagnostics n = row_count;

  -- Brands still without a manufacturer (none of their SKUs priced yet): use the
  -- catalog manufacturer most of their unmatched items share a model number with,
  -- e.g. Telex Intercom → Bosch. Needs at least 5 items and 5% of the brand.
  with un as (
    select r.brand_key, public.vendor_norm_pn(coalesce(r.model, r.vendor_part)) as k
      from public.vendor_price_list_rows r
     where r.list_id = p_list_id and r.match is null and r.brand_key <> ''
       and public.vendor_norm_pn(coalesce(r.model, r.vendor_part)) <> ''
  ),
  tot as (select brand_key, count(distinct k) as n from un group by brand_key),
  hits as (
    select u.brand_key, p.manufacturer, count(distinct u.k) as h
      from un u join public.product_catalog p on public.vendor_norm_pn(p.model_number) = u.k
     group by u.brand_key, p.manufacturer
  ),
  best as (
    select distinct on (h.brand_key) h.brand_key, h.manufacturer, h.h, t.n
      from hits h join tot t on t.brand_key = h.brand_key
     order by h.brand_key, h.h desc, h.manufacturer
  )
  update public.vendor_brand_map b
     set manufacturer = best.manufacturer, updated_at = now()
    from best
   where b.connection_id = lst.connection_id and b.brand_key = best.brand_key
     and b.source = 'learned' and b.manufacturer is null
     and best.h >= 5 and best.h >= 0.05 * best.n;
  return n;
end $$;
