/**
 * get_catalog_manufacturer_summary: a per-manufacturer rollup of the whole
 * product catalog in one call, or a few paged calls. Spec:
 * Product Spec/ProjectTools_Catalog-Manufacturer-Summary-Spec_v1.md.
 *
 * All aggregation runs in the catalog_manufacturer_summary RPC
 * (supabase/migrations/add_catalog_manufacturer_summary.sql). The RPC runs as
 * the calling user, so RLS applies just as it does for search_catalog. This
 * module only pages and formats the result.
 *
 * Formats:
 *   json        one object per manufacturer, vendors as a nested array
 *   csv         one row per manufacturer, vendors flattened into one cell
 *   vendor_csv  one row per manufacturer x vendor (vendor type, newest and
 *               oldest price date). This is the "Vendor Detail" tab of the report.
 * Output is compact (not pretty-printed), so a full page stays inside the
 * client's tool-result budget.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { fail, type ToolRegistrar, type ToolResult } from './toolHelpers.js';

type VendorRow = {
  vendor: string;
  vendor_type: string | null;
  product_count: number;
  latest_price_date: string | null;
  oldest_price_date: string | null;
};

type ManufacturerRow = {
  manufacturer: string;
  manufacturer_id: string | null;
  aliases: string[];
  product_count: number;
  priced_product_count: number;
  unpriced_product_count: number;
  legacy_only_product_count: number;
  latest_price_date: string | null;
  latest_price_vendor: string | null;
  days_since_latest: number | null;
  oldest_current_price_date: string | null;
  stale_product_count: number;
  stale: boolean;
  preferred_vendor_breakdown: Record<string, number>;
  vendors: VendorRow[];
};

type SummaryPayload = {
  generated_at: string;
  stale_days: number;
  total_manufacturers: number;
  total_products: number;
  offset: number;
  limit: number;
  rows: ManufacturerRow[];
};

const SUMMARY_CSV_COLUMNS = [
  'manufacturer',
  'aliases',
  'product_count',
  'priced_product_count',
  'unpriced_product_count',
  'legacy_only_product_count',
  'latest_price_date',
  'latest_price_vendor',
  'oldest_current_price_date',
  'stale_product_count',
  'vendor_count',
  'vendors',
] as const;

const VENDOR_CSV_COLUMNS = [
  'manufacturer',
  'vendor',
  'vendor_type',
  'product_count',
  'latest_price_date',
  'oldest_price_date',
] as const;

/** RFC 4180 field: quote when it holds a comma, quote, newline or edge space. */
export function csvField(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = String(value);
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const csvLine = (fields: unknown[]): string => fields.map(csvField).join(',');

/** "Synnex (1630 @ 2026-12-14); Legrand AV (2388 @ 2026-12-01)" */
function vendorCell(vendors: VendorRow[]): string {
  return vendors.map((v) => `${v.vendor} (${v.product_count} @ ${v.latest_price_date ?? 'no date'})`).join('; ');
}

export function toSummaryCsv(rows: ManufacturerRow[]): string {
  const lines = [SUMMARY_CSV_COLUMNS.join(',')];
  for (const r of rows) {
    lines.push(
      csvLine([
        r.manufacturer,
        r.aliases.join('|'),
        r.product_count,
        r.priced_product_count,
        r.unpriced_product_count,
        r.legacy_only_product_count,
        r.latest_price_date,
        r.latest_price_vendor,
        r.oldest_current_price_date,
        r.stale_product_count,
        r.vendors.length,
        vendorCell(r.vendors),
      ]),
    );
  }
  return lines.join('\n');
}

export function toVendorCsv(rows: ManufacturerRow[]): string {
  const lines = [VENDOR_CSV_COLUMNS.join(',')];
  for (const r of rows) {
    for (const v of r.vendors) {
      lines.push(
        csvLine([r.manufacturer, v.vendor, v.vendor_type, v.product_count, v.latest_price_date, v.oldest_price_date]),
      );
    }
  }
  return lines.join('\n');
}

export function registerCatalogSummaryTools(server: ToolRegistrar, supa: SupabaseClient): void {
  server.registerTool(
    'get_catalog_manufacturer_summary',
    {
      title: 'Catalog manufacturer summary',
      description:
        'Per-manufacturer rollup of the entire product catalog: product count, priced and unpriced counts, ' +
        'every vendor we hold pricing from (with per-vendor product count and newest and oldest price dates), ' +
        'the most recent vendor price list date, and the stale count. Use this for any catalog-wide question ' +
        "about manufacturers, vendor coverage or pricing freshness. Don't page through search_catalog for " +
        'these questions.\n\n' +
        'Paging: rows are sorted A-Z by manufacturer. Keep calling with offset = next_offset until next_offset ' +
        'is null. For the whole catalog use format "csv", which costs far fewer tokens than json. Use format ' +
        '"vendor_csv" for one row per manufacturer x vendor, with vendor type and oldest price date. ' +
        'legacy_only_product_count counts unpriced products that still carry a price date or cost from the ' +
        'original D-Tools import. Those legacy dates never count as vendor pricing.',
      inputSchema: {
        manufacturer: z
          .string()
          .optional()
          .describe('Filter by manufacturer name or alias, case-insensitive. Use % for wildcards, e.g. "Crestron%"'),
        vendor: z
          .string()
          .optional()
          .describe('Only manufacturers with pricing from this vendor, case-insensitive, e.g. "Synnex" or "%synnex%"'),
        stale_days: z
          .number()
          .int()
          .min(0)
          .max(3650)
          .optional()
          .describe('Days after which a vendor price counts as stale (default 90)'),
        format: z
          .enum(['json', 'csv', 'vendor_csv'])
          .optional()
          .describe('json (default), csv (one row per manufacturer) or vendor_csv (one row per manufacturer x vendor)'),
        limit: z.number().int().min(1).max(2000).optional().describe('Manufacturers per page (default 500, max 2000)'),
        offset: z.number().int().min(0).optional().describe('Paging offset (default 0)'),
      },
    },
    async ({ manufacturer, vendor, stale_days, format, limit, offset }): Promise<ToolResult> => {
      const { data, error } = await supa.rpc('catalog_manufacturer_summary', {
        p_manufacturer: manufacturer ?? null,
        p_vendor: vendor ?? null,
        p_stale_days: stale_days ?? 90,
        p_limit: limit ?? 500,
        p_offset: offset ?? 0,
      });
      if (error) return fail(error.message);

      const payload = data as SummaryPayload;
      const rows = payload.rows ?? [];
      const end = payload.offset + rows.length;
      const next_offset = rows.length > 0 && end < payload.total_manufacturers ? end : null;

      const meta = {
        generated_at: payload.generated_at,
        stale_days: payload.stale_days,
        total_manufacturers: payload.total_manufacturers,
        total_products: payload.total_products,
        offset: payload.offset,
        returned: rows.length,
        next_offset,
      };

      if (format === 'csv' || format === 'vendor_csv') {
        const csv = format === 'csv' ? toSummaryCsv(rows) : toVendorCsv(rows);
        return {
          content: [
            { type: 'text', text: JSON.stringify({ ...meta, format }) },
            { type: 'text', text: csv },
          ],
        };
      }
      return { content: [{ type: 'text', text: JSON.stringify({ ...meta, rows }) }] };
    },
  );
}
