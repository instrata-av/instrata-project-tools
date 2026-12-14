# Spec: `get_catalog_manufacturer_summary` MCP tool

**App:** Instrata AV Project Tools (Fly.io), MCP server
**Type:** Read-only tool, same OAuth 2.1 auth as the existing catalog tools
**Purpose:** Return a per-manufacturer rollup of the whole product catalog (~111k items) in one call or a few paged calls. The existing tools can't do this: `search_catalog` caps at 100 rows, `get_product_pricing` caps at 20, neither lists manufacturers, and vendor names aren't in the full-text index.

**First consumer:** a Claude-built Excel report that lists each manufacturer, its product count, the vendors we have pricing from, and the most recent vendor price list date. The hand-off at the bottom describes the report.

---

## 1. Tool contract

### Name
`get_catalog_manufacturer_summary`

### Description (shown to Claude)
> Per-manufacturer rollup of the entire product catalog: product count, priced and unpriced counts, every vendor we hold pricing from (with per-vendor product count and newest and oldest price dates), the most recent vendor price list date, and the stale count. Use this for any catalog-wide question about manufacturers, vendor coverage or pricing freshness. Don't page through search_catalog for these questions.

### Input
| Param | Type | Default | Notes |
|---|---|---|---|
| `manufacturer` | string, optional | null | Case-insensitive filter. Matches the canonical name **or** any alias. Supports `%` wildcards. |
| `vendor` | string, optional | null | Only return manufacturers with pricing from this vendor (case-insensitive). |
| `stale_days` | int, optional | 90 | Threshold for `stale_product_count` and `stale` flags. |
| `format` | `"json"` \| `"csv"` | `"json"` | CSV flattens the vendor list into one cell so the full catalog fits in fewer tokens. |
| `limit` | int, optional | 500 | Max 2000. |
| `offset` | int, optional | 0 | For paging. |

### Output (JSON)
```json
{
  "generated_at": "2026-12-14T19:45:00Z",
  "stale_days": 90,
  "total_manufacturers": 742,
  "total_products": 111204,
  "offset": 0,
  "next_offset": 500,
  "rows": [
    {
      "manufacturer": "Middle Atlantic",
      "manufacturer_id": "uuid-or-null",
      "aliases": ["Middle Atlantic Products", "Legrand | Middle Atlantic"],
      "product_count": 2410,
      "priced_product_count": 2388,
      "unpriced_product_count": 22,
      "legacy_only_product_count": 22,
      "latest_price_date": "2026-12-14",
      "latest_price_vendor": "Synnex",
      "oldest_current_price_date": "2026-12-01",
      "stale_product_count": 0,
      "preferred_vendor_breakdown": {"Legrand AV": 2101, "Synnex": 287},
      "vendors": [
        {"vendor": "Synnex", "vendor_type": "Distributor", "product_count": 1630, "latest_price_date": "2026-12-14", "oldest_price_date": "2026-12-14"},
        {"vendor": "Legrand AV", "vendor_type": "Direct", "product_count": 2388, "latest_price_date": "2026-12-01", "oldest_price_date": "2026-12-01"}
      ]
    }
  ]
}
```
The numbers above are illustrative, not real.

### Output (CSV, `format: "csv"`)
One row per manufacturer. Columns:
`manufacturer, aliases, product_count, priced_product_count, unpriced_product_count, legacy_only_product_count, latest_price_date, latest_price_vendor, oldest_current_price_date, stale_product_count, vendor_count, vendors`
`vendors` example: `Synnex (1630 @ 2026-12-14); Legrand AV (2388 @ 2026-12-01)`
`aliases` is pipe-separated.

---

## 2. Field definitions

| Field | Definition |
|---|---|
| `product_count` | All catalog products whose canonical manufacturer is this one, priced or not. |
| `priced_product_count` | Products with at least one row in the vendor-pricing table. |
| `unpriced_product_count` | `product_count - priced_product_count`. |
| `legacy_only_product_count` | Unpriced products that still carry a legacy catalog `price_date` or cost from the original D-Tools import. In the live data these show `priced_from = null`, `vendor_count = null` and `price_date = 2026-04-01` (e.g. AKG RMU40, Aurora DXB caps, BulletTrain, the KRAMER VIA-GO2-KED edu SKU). Report them separately so they aren't mistaken for current pricing. |
| `latest_price_date` | **MAX(vendor price_date)** across every vendor-pricing row for this manufacturer's products, i.e. the most recent vendor price list date. Legacy catalog `price_date` values are **excluded**. Null if nothing is vendor-priced. |
| `latest_price_vendor` | The vendor whose price list set `latest_price_date`. On ties, list both, comma-separated. |
| `oldest_current_price_date` | MIN over products of each product's newest vendor price_date. Shows how far behind the least-recently-priced product is. |
| `stale_product_count` | Priced products whose newest vendor price_date is older than `today - stale_days`. |
| `vendors[]` | One entry per distinct vendor holding pricing for any of this manufacturer's products: product count, newest and oldest price_date. Sorted by `latest_price_date` desc, then `product_count` desc. |
| `preferred_vendor_breakdown` | Count of products by their current `preferred_vendor`. |

**Grouping rule:** group by the **canonical manufacturer record**, not the raw text column, so aliases (e.g. Crestron / Crestron Electronics) collapse into one row and the alias list is returned. If the alias field hasn't landed yet, group by raw `manufacturer` text and return `aliases: []`. The report will flag near-duplicates. The live catalog already shows `Samsung` vs `Samsung Pro AV` and `KRAMER` vs `Kramer`.

---

## 3. Reference SQL (Postgres / Supabase)

Table and column names are placeholders. Map them to the real schema:
- `catalog_products`: `id, manufacturer_id, manufacturer, price_date, cost, preferred_vendor`
- `catalog_vendor_prices`: `product_id, vendor, vendor_type, price_date, dealer_cost, promo_cost`
- `manufacturers` / `manufacturer_aliases`: if the alias model exists

```sql
-- $1 manufacturer filter (text, nullable), $2 vendor filter (text, nullable), $3 stale_days (int)
with prod as (
  select p.id,
         coalesce(m.name, p.manufacturer)              as manufacturer,
         m.id                                          as manufacturer_id,
         p.price_date                                  as legacy_price_date,
         p.preferred_vendor
  from catalog_products p
  left join manufacturers m on m.id = p.manufacturer_id
  where $1::text is null
     or coalesce(m.name, p.manufacturer) ilike $1
     or exists (select 1 from manufacturer_aliases a
                where a.manufacturer_id = m.id and a.alias ilike $1)
),
per_product as (
  select pr.id, pr.manufacturer, pr.manufacturer_id, pr.legacy_price_date, pr.preferred_vendor,
         max(v.price_date) as newest_vendor_date
  from prod pr
  left join catalog_vendor_prices v on v.product_id = pr.id
  group by pr.id, pr.manufacturer, pr.manufacturer_id, pr.legacy_price_date, pr.preferred_vendor
),
mfr as (
  select manufacturer, manufacturer_id,
         count(*)                                                    as product_count,
         count(newest_vendor_date)                                   as priced_product_count,
         count(*) - count(newest_vendor_date)                        as unpriced_product_count,
         count(*) filter (where newest_vendor_date is null
                            and legacy_price_date is not null)       as legacy_only_product_count,
         max(newest_vendor_date)                                     as latest_price_date,
         min(newest_vendor_date)                                     as oldest_current_price_date,
         count(*) filter (where newest_vendor_date < current_date - $3) as stale_product_count
  from per_product
  group by manufacturer, manufacturer_id
),
vend_raw as (
  select pr.manufacturer, v.vendor, v.vendor_type,
         count(distinct v.product_id) as product_count,
         max(v.price_date)            as latest_price_date,
         min(v.price_date)            as oldest_price_date
  from prod pr
  join catalog_vendor_prices v on v.product_id = pr.id
  group by pr.manufacturer, v.vendor, v.vendor_type
),
vend as (
  select manufacturer,
         jsonb_agg(jsonb_build_object(
           'vendor', vendor, 'vendor_type', vendor_type, 'product_count', product_count,
           'latest_price_date', latest_price_date, 'oldest_price_date', oldest_price_date)
           order by latest_price_date desc, product_count desc) as vendors,
         string_agg(distinct vendor, ', ') filter (
           where latest_price_date = (select max(latest_price_date) from vend_raw r2
                                      where r2.manufacturer = vend_raw.manufacturer)
         ) as latest_price_vendor
  from vend_raw
  group by manufacturer
),
pref as (
  select manufacturer, jsonb_object_agg(preferred_vendor, n) as preferred_vendor_breakdown
  from (select manufacturer, preferred_vendor, count(*) n
        from per_product where preferred_vendor is not null
        group by 1, 2) x
  group by manufacturer
)
select m.*,
       v.latest_price_vendor,
       coalesce(v.vendors, '[]'::jsonb)                     as vendors,
       coalesce(p.preferred_vendor_breakdown, '{}'::jsonb)  as preferred_vendor_breakdown
from mfr m
left join vend v using (manufacturer)
left join pref p using (manufacturer)
where $2::text is null
   or exists (select 1 from vend_raw r where r.manufacturer = m.manufacturer and r.vendor ilike $2)
order by m.manufacturer
limit $4 offset $5;
```

Run a separate `count(distinct manufacturer)` / `count(*)` for `total_manufacturers` / `total_products`. Alternatively, wrap the query and use `count(*) over ()`.

### Performance
- Index `catalog_vendor_prices(product_id)` and `catalog_vendor_prices(vendor)`. Index `catalog_products(manufacturer_id)`.
- Target: under 5 s for the full catalog. If it runs slower, back it with a materialized view (`mv_catalog_manufacturer_summary`) refreshed at the end of every price-sheet ingest and nightly. Return `generated_at` from the view's refresh time so the report shows how fresh it is.

---

## 4. Acceptance checks (from live MCP data, 2026-12-14)

1. **Extron**: `product_count` = **1839**, matching `get_product_pricing(query:"Extron", manufacturer:"Extron").total_matches`. Vendors include `Extron` (Direct) with `latest_price_date` 2026-11-24.
2. **Middle Atlantic**: vendors include **Legrand AV** (2026-12-01) and **Synnex** (2026-12-14). `latest_price_date` = 2026-12-14 and `latest_price_vendor` = Synnex. HP500 has 3 vendors, so a third vendor should show up.
3. **Absen**: vendors **Almo** (2026-11-30) and **Midwich** (2026-12-14). `latest_price_date` = 2026-12-14.
4. **Innovox Audio**: a single Direct vendor, `latest_price_date` = 2026-08-28. That date is 108 days old on 2026-12-14, so with `stale_days: 90` the `stale_product_count` must be > 0. Use this as the staleness test.
5. **AKG / Aurora / BulletTrain**: legacy-only rows (`priced_from` null, `price_date` 2026-04-01) count toward `legacy_only_product_count`, **not** toward `latest_price_date`.
6. `sum(product_count)` over all pages equals the catalog's total row count (~111k).
7. Paging: `offset`/`next_offset` returns every manufacturer exactly once. The last page returns `next_offset: null`.
8. Read-only: no writes, and it respects the same per-user OAuth scope as `search_catalog`.

---

## 5. Hand-off: the Excel report this feeds

Once the tool is deployed, Claude pulls it with `format: "csv"` (paged), then builds an Excel workbook:

**Tab 1, Manufacturer Summary** (one row per manufacturer, sorted A–Z):
Manufacturer | Aliases | # Products | # Priced | # Unpriced | Vendors w/ Pricing | Vendor Count | Latest Price List Date | Latest Price List Vendor | Days Since Latest | Stale Products (>90d)

**Tab 2, Vendor Detail** (one row per manufacturer × vendor):
Manufacturer | Vendor | Vendor Type | # Products Priced | Newest Price Date | Oldest Price Date | Days Since Newest

**Tab 3, Flags**: manufacturers with no vendor pricing, manufacturers whose latest price list is over 90 days old, and likely duplicate manufacturer names (case or suffix variants such as `KRAMER`/`Kramer` or `Samsung`/`Samsung Pro AV`).

Formatting: Instrata navy/orange header, frozen header row, autofilter, conditional fill on "Days Since Latest" (amber at 75+ days, red at 90+ days).
