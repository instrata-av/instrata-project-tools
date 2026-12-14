/**
 * Smoke test for get_catalog_manufacturer_summary (src/catalogSummaryTools.ts).
 * It runs the real tool handler as a real user, through RLS, against the live
 * catalog, and checks the acceptance list in
 * Product Spec/ProjectTools_Catalog-Manufacturer-Summary-Spec_v1.md section 4.
 * Read-only.
 *
 *   cd mcp-server
 *   SMOKE_USER_ID=<your profile uuid> npx tsx --env-file=.env scripts/catalog-summary-smoke.mts
 *
 * Exit 0 = every check passed.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { clientForUser } from '../src/supabase.js';
import { registerCatalogSummaryTools } from '../src/catalogSummaryTools.js';
import type { ToolRegistrar, ToolResult } from '../src/toolHelpers.js';

const userId = (process.env.SMOKE_USER_ID ?? '').trim();
if (!/^[0-9a-f-]{36}$/i.test(userId)) {
  console.error('Set SMOKE_USER_ID to your profile uuid.');
  process.exit(2);
}

type Handler = (args: Record<string, unknown>) => Promise<ToolResult>;
let handler: Handler | null = null;
const registrar: ToolRegistrar = {
  registerTool: ((_name: string, _config: unknown, h: Handler) => {
    handler = h;
    return {};
  }) as unknown as McpServer['registerTool'],
};

const supa = await clientForUser(userId);
registerCatalogSummaryTools(registrar, supa);

async function call(args: Record<string, unknown>) {
  const t0 = Date.now();
  const res = await handler!(args);
  const ms = Date.now() - t0;
  if (res.isError) throw new Error(res.content[0].text);
  return { res, ms };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function json(args: Record<string, unknown>): Promise<{ body: any; ms: number }> {
  const { res, ms } = await call({ ...args, format: 'json' });
  return { body: JSON.parse(res.content[0].text), ms };
}

let failures = 0;
function check(label: string, pass: boolean, detail = '') {
  if (!pass) failures++;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const vendorOf = (row: any, name: string) => row?.vendors?.find((v: any) => v.vendor.toLowerCase() === name.toLowerCase());

// 6 + 7: full paging. Every manufacturer exactly once, products sum to the total.
{
  const seen = new Set<string>();
  let offset: number | null = 0;
  let sum = 0;
  let total = 0;
  let pages = 0;
  let slowest = 0;
  const firstMs = (await json({ limit: 500 })).ms; // warm-up: the first call may read from disk
  while (offset !== null) {
    const { body, ms } = await json({ limit: 500, offset });
    slowest = Math.max(slowest, ms);
    pages++;
    total = body.total_products;
    for (const r of body.rows) {
      if (seen.has(r.manufacturer)) check(`duplicate manufacturer across pages: ${r.manufacturer}`, false);
      seen.add(r.manufacturer);
      sum += r.product_count;
    }
    offset = body.next_offset;
    if (pages > 50) throw new Error('paging did not terminate');
  }
  console.log(`      ${seen.size} manufacturers, ${total} products, ${pages} pages, slowest page ${slowest} ms`);
  check('6. sum(product_count) over pages = total_products', sum === total, `${sum} vs ${total}`);
  check('7. paging ends with next_offset null', offset === null);
  console.log(`      first (possibly cold-cache) page: ${firstMs} ms`);
  check('   slowest page under 5 s (warm cache)', slowest < 5000, `${slowest} ms`);
}

// 1. Extron. The spec's 1839 is search_catalog's total for "Extron", which also
// matches other manufacturers' products that mention Extron (Wiremold, Middle
// Atlantic, ...). Compare with the search hits whose manufacturer IS Extron.
{
  const { body } = await json({ manufacturer: 'Extron' });
  const r = body.rows.find((x: { manufacturer: string }) => x.manufacturer === 'Extron');
  const v = vendorOf(r, 'Extron');
  const { data: hits, error: hErr } = await supa.rpc('search_catalog', {
    search_term: 'Extron', page_from: 0, page_to: 9999,
  });
  if (hErr) throw new Error(hErr.message);
  const expected = (hits as { manufacturer: string }[]).filter((h) => h.manufacturer.trim() === 'Extron').length;
  check('1. Extron product_count = search_catalog hits with manufacturer Extron', r?.product_count === expected,
    `${r?.product_count} vs ${expected} of ${(hits as unknown[]).length} search hits`);
  check('1. Extron vendor Extron (Direct) latest 2026-11-24', v?.vendor_type === 'Direct' && v?.latest_price_date === '2026-11-24',
    JSON.stringify(v));
}

// 2. Middle Atlantic
{
  const { body } = await json({ manufacturer: 'Middle Atlantic' });
  const r = body.rows[0];
  check('2. Middle Atlantic has Legrand AV + Synnex', !!vendorOf(r, 'Legrand AV') && !!vendorOf(r, 'Synnex'),
    r?.vendors?.map((v: { vendor: string }) => v.vendor).join(', '));
  check('2. Middle Atlantic latest 2026-12-14 from Synnex',
    r?.latest_price_date === '2026-12-14' && /synnex/i.test(r?.latest_price_vendor ?? ''),
    `${r?.latest_price_date} ${r?.latest_price_vendor}`);
  check('2. Middle Atlantic has a third vendor', (r?.vendors?.length ?? 0) >= 3, String(r?.vendors?.length));
}

// 3. Absen
{
  const { body } = await json({ manufacturer: 'Absen' });
  const r = body.rows[0];
  check('3. Absen vendors Almo + Midwich', !!vendorOf(r, 'Almo') && !!vendorOf(r, 'Midwich'),
    r?.vendors?.map((v: { vendor: string }) => `${v.vendor}@${v.latest_price_date}`).join(', '));
  check('3. Absen latest 2026-12-14', r?.latest_price_date === '2026-12-14', r?.latest_price_date);
}

// 4. Innovox Audio staleness
{
  const { body } = await json({ manufacturer: 'Innovox%', stale_days: 90 });
  const r = body.rows[0];
  check('4. Innovox single Direct vendor, latest 2026-08-28',
    r?.vendors?.length === 1 && r.vendors[0].vendor_type === 'Direct' && r.latest_price_date === '2026-08-28',
    `${r?.manufacturer} ${JSON.stringify(r?.vendors)}`);
  check('4. Innovox stale_product_count > 0 at 90 days', (r?.stale_product_count ?? 0) > 0, String(r?.stale_product_count));
}

// 5. Legacy-only rows
for (const name of ['AKG', 'Aurora%', 'BulletTrain%']) {
  const { body } = await json({ manufacturer: name });
  const r = body.rows[0];
  check(`5. ${r?.manufacturer ?? name} legacy_only_product_count > 0`, (r?.legacy_only_product_count ?? 0) > 0,
    `legacy=${r?.legacy_only_product_count} latest=${r?.latest_price_date}`);
  check(`5. ${r?.manufacturer ?? name} latest_price_date is not the legacy 2026-04-01`, r?.latest_price_date !== '2026-04-01');
}

// Vendor filter + CSV shapes
{
  const { body } = await json({ vendor: 'Midwich', limit: 2000 });
  const allHave = body.rows.every((r: unknown) => !!vendorOf(r, 'Midwich'));
  check('vendor filter: every row has Midwich pricing', allHave && body.rows.length > 0, `${body.rows.length} rows`);

  const { res } = await call({ manufacturer: 'Middle Atlantic', format: 'csv' });
  const csv = res.content[1].text.split('\n');
  console.log(`      csv: ${csv[1]}`);
  check('csv: header + 1 row with 12 columns', csv.length === 2 && csv[0].split(',').length === 12);

  const { res: vres } = await call({ manufacturer: 'Middle Atlantic', format: 'vendor_csv' });
  console.log(`      vendor_csv:\n        ${vres.content[1].text.split('\n').join('\n        ')}`);
}

// Token cost of a full csv page.
{
  const { res } = await call({ format: 'csv', limit: 500 });
  const chars = res.content.reduce((n, c) => n + c.text.length, 0);
  console.log(`      a 500-row csv page is ${chars} chars, about ${Math.round(chars / 3.5)} tokens`);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
