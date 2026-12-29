// Trial run of the Auto-Review device classifier against saved D-Tools payloads.
// Runs the exact module the dtools-review-notes edge function will use. Writes
// nothing to Supabase or D-Tools.
//
//   node scripts/try-classify-devices.mts <payload.json> [more.json…]            # offline checks + rules only
//   node scripts/try-classify-devices.mts --ai <payload.json> [more.json…]       # also ask Claude
//        [--model claude-opus-5-6] [--effort medium] [--batch 40] [--out classes.csv]
//
// --ai needs ANTHROPIC_API_KEY in the environment (scripts/try-classify-devices.ps1
// sets it from the clipboard for this one run). Products are classified once
// across all payloads, the way the saved table works in production.

import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import {
  collectProducts, classifyDevices, parseBatchResult, buildBatchMessage, ruleClass, deviceKey,
  type DeviceClassRow, type ProductToClassify, type MessagesClient,
} from '../supabase/functions/dtools-review-notes/classifyDevices.ts';
import { DEFAULT_CHECK_CONFIG, type DtoolsItem } from '../supabase/functions/dtools-review-notes/catalogCheck.ts';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const opt = (name: string, dflt: string) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const valueFlags = new Set(['--model', '--effort', '--batch', '--out']);
const files = args.filter((a, i) => !a.startsWith('--') && !valueFlags.has(args[i - 1] ?? ''));

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) console.log(`  ✓ ${name}`);
  else { failures++; console.log(`  ✖ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

// ── 1. Offline checks of the pure parts ─────────────────────────────────────
console.log('\nOffline checks');
{
  const p = (model: string, extra: Partial<ProductToClassify> = {}): ProductToClassify => {
    const k = deviceKey('Samsung', model);
    return { ...k, manufacturer: 'Samsung', model, description: '', category: '', subcategory: '', uom: '', rackMounted: false, bulkWire: false, packageName: '', rooms: [], lineCount: 1, ...extra };
  };
  const batch = [p('QM65C'), p('XYZ-1'), p('RACK42')];
  const { idToKey, text } = buildBatchMessage(batch);
  check('batch message uses short ids', text.includes('"key": "p1"') && idToKey.get('p2') === batch[1].key);
  const rows = parseBatchResult({
    items: [
      { key: 'p1', labor_class: 'display', display_size_in: 65, rack_ru: 12, units_per_item: 1, smart: false, signals: ['display', 'bogus'], reason: 'Samsung 65-inch display' },
      { key: 'p3', labor_class: 'not_a_class', display_size_in: null, rack_ru: null, units_per_item: 0, smart: true, signals: [], reason: '' },
    ],
  }, batch, idToKey, 'test-model');
  check('display keeps its size, drops RU', rows[0].labor_class === 'display' && rows[0].display_size_in === 65 && rows[0].rack_ru === null);
  check('unknown signals are dropped', rows[0].signals.length === 1 && rows[0].signals[0] === 'display');
  check('missing answer → unknown', rows[1].labor_class === 'unknown' && rows[1].reason === 'Not returned by the classifier');
  check('invalid class → unknown, units clamped to 1', rows[2].labor_class === 'unknown' && rows[2].units_per_item === 1);
  check('bulk wire → cable by rule', ruleClass(p('W-1', { bulkWire: true }))?.labor_class === 'cable');
  check('misc hardware → no_labor by rule', ruleClass(p('Miscellaneous hardware. cables, connectors'))?.labor_class === 'no_labor');
  check('ordinary product → no rule', ruleClass(p('QM65C')) === null);
  check('manufacturer key ignores punctuation/case', deviceKey('Apple, Inc.', ' iPad  Air ').key === deviceKey('apple inc', 'ipad air').key);
}

if (!files.length) {
  console.log(failures ? `\n${failures} failure(s)` : '\nAll offline checks passed. Pass payload files to try real data.');
  process.exit(failures ? 1 : 0);
}

// ── 2. Real payloads ────────────────────────────────────────────────────────
let client: MessagesClient | null = null;
const model = opt('--model', 'claude-opus-5-6');
if (flag('--ai')) {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('\n--ai needs ANTHROPIC_API_KEY (run scripts/try-classify-devices.ps1, which reads it from the clipboard).');
    process.exit(1);
  }
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  client = new Anthropic({ timeout: 180_000, maxRetries: 2 }) as unknown as MessagesClient;
}

const known = new Map<string, DeviceClassRow>();
const csv: string[][] = [['project', 'manufacturer', 'model', 'description', 'category', 'lines', 'class', 'size_in', 'rack_ru', 'units', 'smart', 'signals', 'source', 'reason']];
const totals = { products: 0, byRule: 0, byAi: 0, known: 0, unknown: 0, aiCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
const byClass = new Map<string, number>();
const started = Date.now();

for (const file of files) {
  const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const project = raw?.Project ?? raw;
  const items: DtoolsItem[] = project?.Items ?? [];
  const locations = new Map<string, string>();
  for (const l of project?.Locations ?? []) locations.set(l.Id, l.FullName || l.Name);
  const products = collectProducts(items, locations);
  const t0 = Date.now();
  const res = await classifyDevices(products, known, {
    client, model,
    effort: opt('--effort', 'medium') as 'low' | 'medium' | 'high',
    batchSize: Number(opt('--batch', '40')),
    skipManufacturers: DEFAULT_CHECK_CONFIG.skipManufacturers,
  });
  for (const r of res.newRows) known.set(`${r.manufacturer_key}|${r.model_key}`, r);
  for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += res.stats[k];

  const name = basename(file);
  console.log(`\n${name}: ${products.length} distinct products · known ${res.stats.known} · rule ${res.stats.byRule} · Claude ${res.stats.byAi} · unknown ${res.stats.unknown} · ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  for (const e of res.errors) console.log(`  ! ${e}`);

  for (const p of products) {
    const c = res.classes.get(p.key);
    const cls = c?.labor_class ?? 'unclassified';
    byClass.set(cls, (byClass.get(cls) ?? 0) + 1);
    csv.push([
      name, p.manufacturer, p.model, p.description, p.category, String(p.lineCount), cls,
      c?.display_size_in?.toString() ?? '', c?.rack_ru?.toString() ?? '', String(c?.units_per_item ?? ''),
      c ? String(c.smart) : '', (c?.signals ?? []).join(' '), c?.source ?? '', c?.reason ?? '',
    ]);
  }
}

console.log('\nBy class (distinct products, per project):');
for (const [cls, n] of [...byClass.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${cls.padEnd(20)} ${n}`);
console.log(`\nTotal: ${totals.products} products · rule ${totals.byRule} · Claude ${totals.byAi} · reused ${totals.known} · unknown ${totals.unknown}`);
if (client) {
  console.log(`Claude: ${totals.aiCalls} calls · ${totals.inputTokens.toLocaleString()} input tokens (${totals.cacheReadTokens.toLocaleString()} from cache) · ${totals.outputTokens.toLocaleString()} output · ${((Date.now() - started) / 1000).toFixed(0)}s`);
}

const out = opt('--out', '');
if (out) {
  const esc = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  writeFileSync(out, '\uFEFF' + csv.map((r) => r.map(esc).join(',')).join('\r\n'), 'utf8');
  console.log(`\nWrote ${csv.length - 1} rows to ${out}`);
}
process.exit(failures ? 1 : 0);
