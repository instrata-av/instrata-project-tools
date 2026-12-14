-- ============================================================================
-- Catalog manufacturer summary
--
-- Backs the MCP tool get_catalog_manufacturer_summary
-- (Product Spec/ProjectTools_Catalog-Manufacturer-Summary-Spec_v1.md): a
-- per-manufacturer rollup of the whole catalog in one call. It returns product
-- counts, priced/unpriced/legacy-only counts, every vendor we hold pricing from,
-- the newest vendor price list date and the stale count.
--
-- Grouping: there is no manufacturer table, so rows group by the trimmed
-- product_catalog.manufacturer text. "aliases" is the de-duplicated union of
-- that manufacturer's per-product aliases column ("; "-separated). Case
-- variants such as KRAMER / Kramer stay separate rows on purpose; the report
-- flags them.
--
-- Dates: only product_vendor_pricing.price_date counts as vendor pricing. The
-- legacy product_catalog.price_date / cost from the original D-Tools import is
-- reported only as legacy_only_product_count.
--
-- Read-only. SECURITY INVOKER, so RLS applies to the caller as it does for
-- search_catalog. Run in the Supabase SQL Editor. Safe to re-run.
-- ============================================================================

create or replace function public.catalog_manufacturer_summary(
  p_manufacturer text default null,   -- name or alias; case-insensitive; % or * wildcards
  p_vendor       text default null,   -- only manufacturers with pricing from this vendor
  p_stale_days   int  default 90,
  p_limit        int  default 500,    -- capped at 2000
  p_offset       int  default 0
)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  -- ILIKE patterns: only % (or *) is a wildcard; a literal _ or \ is escaped.
  v_mfr    text := case when nullif(btrim(p_manufacturer), '') is null then null
                        else replace(replace(replace(btrim(p_manufacturer), '\', '\\'), '_', '\_'), '*', '%') end;
  v_vendor text := case when nullif(btrim(p_vendor), '') is null then null
                        else replace(replace(replace(btrim(p_vendor), '\', '\\'), '_', '\_'), '*', '%') end;
  v_stale_days   int  := greatest(coalesce(p_stale_days, 90), 0);
  v_stale_before date := current_date - greatest(coalesce(p_stale_days, 90), 0);
  v_limit  int := least(greatest(coalesce(p_limit, 500), 1), 2000);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
  result   jsonb;
begin
  with base as materialized (
    select p.id,
           coalesce(nullif(btrim(p.manufacturer), ''), '(no manufacturer)') as manufacturer,
           p.aliases,
           nullif(btrim(p.preferred_vendor), '')                           as preferred_vendor,
           (p.price_date is not null or coalesce(p.cost, 0) > 0)           as has_legacy,
           (v_mfr is not null and exists (
              select 1 from unnest(string_to_array(p.aliases, ';')) a
              where btrim(a) ilike v_mfr))                                  as alias_hit
    from public.product_catalog p
  ),
  -- Manufacturers whose name, or any product's alias, matches the filter.
  named as (
    select b.manufacturer
    from base b
    group by b.manufacturer
    having v_mfr is null or b.manufacturer ilike v_mfr or bool_or(b.alias_hit)
  ),
  prod as materialized (
    select b.* from base b join named n using (manufacturer)
  ),
  -- One row per product x vendor (product_vendor_pricing is unique on that pair).
  pricing as materialized (
    select pr.manufacturer, v.product_id, btrim(v.vendor) as vendor, v.vendor_type, v.price_date
    from prod pr
    join public.product_vendor_pricing v on v.product_id = pr.id
  ),
  per_vendor_product as (
    select product_id, max(price_date) as newest
    from pricing
    group by product_id
  ),
  per_product as (
    select pr.id, pr.manufacturer, pr.preferred_vendor, pr.has_legacy,
           (pvp.product_id is not null) as priced,
           pvp.newest
    from prod pr
    left join per_vendor_product pvp on pvp.product_id = pr.id
  ),
  mfr as (
    select manufacturer,
           count(*)                                               as product_count,
           count(*) filter (where priced)                         as priced_product_count,
           count(*) filter (where not priced)                     as unpriced_product_count,
           count(*) filter (where not priced and has_legacy)      as legacy_only_product_count,
           max(newest)                                            as latest_price_date,
           min(newest)                                            as oldest_current_price_date,
           count(*) filter (where priced and newest < v_stale_before) as stale_product_count
    from per_product
    group by manufacturer
  ),
  vend_raw as (
    select manufacturer, vendor,
           max(vendor_type)        as vendor_type,
           count(*)                as product_count,
           max(price_date)         as latest_price_date,
           min(price_date)         as oldest_price_date
    from pricing
    group by manufacturer, vendor
  ),
  kept as (
    select m.*
    from mfr m
    where v_vendor is null
       or exists (select 1 from vend_raw r
                  where r.manufacturer = m.manufacturer and r.vendor ilike v_vendor)
  ),
  page as (
    select * from kept
    order by lower(manufacturer), manufacturer
    limit v_limit offset v_offset
  ),
  -- Detail aggregates below are built only for the page's manufacturers.
  vend as (
    select r.manufacturer,
           jsonb_agg(jsonb_build_object(
             'vendor',            r.vendor,
             'vendor_type',       r.vendor_type,
             'product_count',     r.product_count,
             'latest_price_date', r.latest_price_date,
             'oldest_price_date', r.oldest_price_date)
             order by r.latest_price_date desc nulls last, r.product_count desc, r.vendor) as vendors,
           string_agg(r.vendor, ', ' order by r.vendor)
             filter (where r.latest_price_date = pg.latest_price_date)                 as latest_price_vendor
    from vend_raw r
    join page pg using (manufacturer)
    group by r.manufacturer, pg.latest_price_date
  ),
  pref as (
    select x.manufacturer, jsonb_object_agg(x.preferred_vendor, x.n) as preferred_vendor_breakdown
    from (
      select pp.manufacturer, pp.preferred_vendor, count(*) as n
      from per_product pp
      join page pg using (manufacturer)
      where pp.preferred_vendor is not null
      group by pp.manufacturer, pp.preferred_vendor
    ) x
    group by x.manufacturer
  ),
  als as (
    select d.manufacturer, jsonb_agg(d.alias order by lower(d.alias)) as aliases
    from (
      select distinct on (pr.manufacturer, lower(btrim(a)))
             pr.manufacturer, btrim(a) as alias
      from prod pr
      join page pg using (manufacturer)
      cross join lateral unnest(string_to_array(pr.aliases, ';')) a
      where btrim(a) <> '' and lower(btrim(a)) <> lower(pr.manufacturer)
      order by pr.manufacturer, lower(btrim(a)), btrim(a)
    ) d
    group by d.manufacturer
  )
  select jsonb_build_object(
    'generated_at',        now(),
    'stale_days',          v_stale_days,
    'total_manufacturers', (select count(*) from kept),
    'total_products',      (select coalesce(sum(product_count), 0) from kept),
    'offset',              v_offset,
    'limit',               v_limit,
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
               'manufacturer',               pg.manufacturer,
               'manufacturer_id',            null,
               'aliases',                    coalesce(a.aliases, '[]'::jsonb),
               'product_count',              pg.product_count,
               'priced_product_count',       pg.priced_product_count,
               'unpriced_product_count',     pg.unpriced_product_count,
               'legacy_only_product_count',  pg.legacy_only_product_count,
               'latest_price_date',          pg.latest_price_date,
               'latest_price_vendor',        v.latest_price_vendor,
               'days_since_latest',          current_date - pg.latest_price_date,
               'oldest_current_price_date',  pg.oldest_current_price_date,
               'stale_product_count',        pg.stale_product_count,
               'stale',                      coalesce(pg.latest_price_date < v_stale_before, false),
               'preferred_vendor_breakdown', coalesce(pf.preferred_vendor_breakdown, '{}'::jsonb),
               'vendors',                    coalesce(v.vendors, '[]'::jsonb))
             order by lower(pg.manufacturer), pg.manufacturer)
      from page pg
      left join vend v  using (manufacturer)
      left join pref pf using (manufacturer)
      left join als a   using (manufacturer)
    ), '[]'::jsonb)
  )
  into result;

  return result;
end;
$$;

comment on function public.catalog_manufacturer_summary(text, text, int, int, int) is
  'Per-manufacturer catalog rollup for the MCP tool get_catalog_manufacturer_summary. Read-only; RLS applies.';

revoke all on function public.catalog_manufacturer_summary(text, text, int, int, int) from public, anon;
grant execute on function public.catalog_manufacturer_summary(text, text, int, int, int) to authenticated;
