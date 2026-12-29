// Auto-Review labor check: what each product IS, for labor quoting.
//
// Product Spec/auto-review-labor-spec.md §4.2. For every product line in a
// D-Tools project:
//   1. known product (labor_device_classes row) → use it, no AI call;
//   2. a cheap, certain rule (bulk wire, misc hardware, internal lines) → use it;
//   3. everything else → Claude, in batches, with structured output.
// New rows come back to the caller to save, so the next review reuses them.
//
// No Deno / Node / SDK imports: the Claude client is passed in (any object with
// beta.messages.create), so the edge function and scripts/try-classify-devices.mts
// run the same code.

import {
  LABOR_CLASSES, ROOM_SIGNALS, CLASS_DESCRIPTIONS, SIGNAL_DESCRIPTIONS,
  type LaborClass, type RoomSignal,
} from './laborRules.ts';
import { normalizeVendor, matchKey, type DtoolsItem } from './catalogCheck.ts';

// ── Types ───────────────────────────────────────────────────────────────────

export interface DeviceClassRow {
  manufacturer_key: string;
  model_key: string;
  manufacturer: string;
  model: string;
  description: string | null;
  product_id?: string | null;
  labor_class: LaborClass;
  display_size_in: number | null;
  rack_ru: number | null;
  units_per_item: number;
  smart: boolean;
  signals: RoomSignal[];
  source: 'rule' | 'ai' | 'human';
  reason: string | null;
  model_used?: string | null;
}

/** One distinct product in the project (several lines can share it). */
export interface ProductToClassify {
  key: string;                 // `${manufacturer_key}|${model_key}`
  manufacturer_key: string;
  model_key: string;
  manufacturer: string;
  model: string;
  description: string;
  category: string;
  subcategory: string;
  uom: string;
  rackMounted: boolean;
  bulkWire: boolean;
  packageName: string;
  rooms: string[];             // up to 3 location names, for context
  lineCount: number;
}

/** Structural type: the Anthropic SDK client satisfies it. */
export interface MessagesClient {
  beta: { messages: { create(params: Record<string, unknown>): Promise<any> } };
}

export interface ClassifyOptions {
  client: MessagesClient | null;          // null = rules only (offline)
  model: string;                          // e.g. 'claude-opus-5-6'
  effort?: 'low' | 'medium' | 'high';
  batchSize?: number;                     // products per Claude call
  concurrency?: number;
  /** Manufacturers that are internal line items (misc hardware, services): no labor. */
  skipManufacturers?: string[];
}

export interface ClassifyResult {
  /** key → class, for every product in the project (known + new). Products with no answer are absent. */
  classes: Map<string, DeviceClassRow>;
  /** Rows the caller should save (source 'rule' or 'ai'). Never contains a key that was already known. */
  newRows: DeviceClassRow[];
  stats: { products: number; known: number; byRule: number; byAi: number; unknown: number; aiCalls: number; inputTokens: number; outputTokens: number; cacheReadTokens: number };
  errors: string[];
}

// ── Keys and collection ─────────────────────────────────────────────────────

export function deviceKey(manufacturer: string | null | undefined, model: string | null | undefined) {
  const manufacturer_key = normalizeVendor(String(manufacturer ?? ''));
  const model_key = matchKey(model);
  return { manufacturer_key, model_key, key: `${manufacturer_key}|${model_key}` };
}

/** Distinct product lines (TypeId 1) in a project payload. */
export function collectProducts(items: DtoolsItem[], locations: Map<string, string>): ProductToClassify[] {
  const byKey = new Map<string, ProductToClassify>();
  for (const it of items) {
    if (Number(it.TypeId) !== 1) continue;
    const model = String(it.Model ?? '').trim();
    const manufacturer = String(it.Manufacturer ?? '').trim();
    if (!model) continue;
    const k = deviceKey(manufacturer, model);
    const room = locations.get(String(it.LocationId ?? '')) ?? '';
    const existing = byKey.get(k.key);
    if (existing) {
      existing.lineCount++;
      if (room && existing.rooms.length < 3 && !existing.rooms.includes(room)) existing.rooms.push(room);
      if (!existing.description && it.Description) existing.description = String(it.Description).trim();
      continue;
    }
    byKey.set(k.key, {
      ...k,
      manufacturer,
      model,
      description: String(it.Description ?? '').trim(),
      category: String(it.Category ?? '').trim(),
      subcategory: String((it as any).Subcategory ?? '').trim(),
      uom: String(it.OrderUom ?? '').trim(),
      rackMounted: Boolean((it as any).RackMounted),
      bulkWire: Boolean((it as any).BulkWire),
      packageName: String((it as any).PackageName ?? '').trim(),
      rooms: room ? [room] : [],
      lineCount: 1,
    });
  }
  return [...byKey.values()];
}

// ── Rules (only the certain ones; everything else goes to Claude) ──────────

const MISC_RE = /\bmisc(ellaneous)?\b.*\b(hardware|cables?|connectors?)\b/i;

export function ruleClass(p: ProductToClassify, skipManufacturers: string[] = []): DeviceClassRow | null {
  const base = (labor_class: LaborClass, reason: string): DeviceClassRow => ({
    manufacturer_key: p.manufacturer_key, model_key: p.model_key,
    manufacturer: p.manufacturer, model: p.model, description: p.description || null,
    labor_class, display_size_in: null, rack_ru: null, units_per_item: 1, smart: false, signals: [],
    source: 'rule', reason,
  });
  if (p.bulkWire) return base('cable', 'Rule: D-Tools bulk wire item');
  if (MISC_RE.test(`${p.model} ${p.description}`) || /^(mhcc|s&h|misc)$/i.test(p.model)) {
    return base('no_labor', 'Rule: misc hardware / S&H line');
  }
  const skip = new Set(skipManufacturers.map(normalizeVendor));
  if (skip.has(p.manufacturer_key)) return base('no_labor', 'Rule: internal line item');
  return null;
}

// ── Claude ──────────────────────────────────────────────────────────────────

export const CLASSIFY_SYSTEM = [
  'You classify AV products for labor estimating at an AV integrator.',
  'For each product, decide what a field technician installs, using the class list below.',
  'Use your knowledge of the manufacturer and model number; when the D-Tools description or category disagrees with what the model number really is, trust the model number. Categories in D-Tools are often wrong or vague.',
  '',
  'Classes:',
  ...LABOR_CLASSES.map((c) => `- ${c}: ${CLASS_DESCRIPTIONS[c]}`),
  '',
  'Fields:',
  '- display_size_in: diagonal inches, for class display only (e.g. "QM65C" → 65, "LH55UR" → 55). null otherwise or if unsure.',
  '- rack_ru: rack height in RU, for class rack only. null otherwise or if unsure.',
  '- units_per_item: physical units in ONE quantity of this part number. 2 when the part is sold as a pair (e.g. Extron SF 26CT ceiling speakers are sold in pairs). Otherwise 1.',
  '- smart: true when the device needs firmware updates or configuration on the bench before install (touch panels, control tablets, control processors, DSPs, matrix switchers, codecs, VC bars, managed network switches, networked AV encoders/decoders, wireless presentation systems). false for passive or plug-and-play parts.',
  '- signals: what the device tells us about the room. Any of:',
  ...ROOM_SIGNALS.map((s) => `  - ${s}: ${SIGNAL_DESCRIPTIONS[s]}`),
  '  A VC bar is camera + mic + speaker + conferencing. A VC room kit is camera + conferencing, plus mic/speaker only if the kit includes them. A conferencing DSP with AEC is dsp + conferencing. Accessories, cables and software carry no signals.',
  '- reason: at most 15 words, saying what the product is (e.g. "Samsung 65-inch commercial display", "Extron 2-in-1 HDMI switcher, small box").',
  '',
  'Return exactly one entry per input key. If you cannot tell what a product is, use class unknown and say why in reason. Do not guess a size or RU.',
].join('\n');

export const CLASSIFY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['key', 'labor_class', 'display_size_in', 'rack_ru', 'units_per_item', 'smart', 'signals', 'reason'],
        properties: {
          key: { type: 'string' },
          labor_class: { type: 'string', enum: [...LABOR_CLASSES] },
          display_size_in: { type: ['number', 'null'] },
          rack_ru: { type: ['integer', 'null'] },
          units_per_item: { type: 'integer' },
          smart: { type: 'boolean' },
          signals: { type: 'array', items: { type: 'string', enum: [...ROOM_SIGNALS] } },
          reason: { type: 'string' },
        },
      },
    },
  },
} as const;

/** The user message for one batch: short ids, so keys survive any model-number oddities. */
export function buildBatchMessage(batch: ProductToClassify[]): { text: string; idToKey: Map<string, string> } {
  const idToKey = new Map<string, string>();
  const rows = batch.map((p, i) => {
    const id = `p${i + 1}`;
    idToKey.set(id, p.key);
    const row: Record<string, unknown> = { key: id, manufacturer: p.manufacturer, model: p.model };
    if (p.description) row.description = p.description.slice(0, 240);
    if (p.category) row.category = p.category;
    if (p.subcategory) row.subcategory = p.subcategory;
    if (p.uom && !/^(each|ea)$/i.test(p.uom)) row.uom = p.uom;
    if (p.rackMounted) row.rack_mounted = true;
    if (p.packageName) row.package = p.packageName;
    if (p.rooms.length) row.rooms = p.rooms;
    return row;
  });
  return { text: `Classify these ${rows.length} products:\n${JSON.stringify(rows, null, 1)}`, idToKey };
}

/** Turn Claude's JSON into rows. Anything missing or malformed becomes class unknown, never a guess. */
export function parseBatchResult(raw: unknown, batch: ProductToClassify[], idToKey: Map<string, string>, modelUsed: string): DeviceClassRow[] {
  const byKey = new Map(batch.map((p) => [p.key, p]));
  const answers = new Map<string, any>();
  const list = (raw as any)?.items;
  if (Array.isArray(list)) {
    for (const a of list) {
      const key = idToKey.get(String(a?.key ?? ''));
      if (key && !answers.has(key)) answers.set(key, a);
    }
  }
  const classes = new Set<string>(LABOR_CLASSES);
  const signals = new Set<string>(ROOM_SIGNALS);
  return batch.map((p) => {
    const a = answers.get(p.key);
    const cls = (a && classes.has(a.labor_class) ? a.labor_class : 'unknown') as LaborClass;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
    return {
      manufacturer_key: p.manufacturer_key, model_key: p.model_key,
      manufacturer: p.manufacturer, model: p.model, description: p.description || null,
      labor_class: cls,
      display_size_in: cls === 'display' ? num(a?.display_size_in) : null,
      rack_ru: cls === 'rack' ? (num(a?.rack_ru) !== null ? Math.round(a.rack_ru) : null) : null,
      units_per_item: Math.min(Math.max(Math.round(Number(a?.units_per_item) || 1), 1), 100),
      smart: a?.smart === true,
      signals: Array.isArray(a?.signals) ? [...new Set(a.signals.filter((s: unknown) => signals.has(String(s))))] as RoomSignal[] : [],
      source: 'ai',
      reason: a ? String(a.reason ?? '').slice(0, 200) || null : 'Not returned by the classifier',
      model_used: modelUsed,
    } satisfies DeviceClassRow;
  });
}

async function classifyBatch(
  client: MessagesClient, model: string, effort: string, batch: ProductToClassify[],
): Promise<{ rows: DeviceClassRow[]; usage: any }> {
  const { text, idToKey } = buildBatchMessage(batch);
  const request = {
    model,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: [{ type: 'text', text: CLASSIFY_SYSTEM, cache_control: { type: 'ephemeral' } }],
    output_config: { effort, format: { type: 'json_schema', schema: CLASSIFY_SCHEMA } },
    messages: [{ role: 'user', content: text }],
  };
  // schema_enforcement_failed: discard and resend once (the SDK does not retry it).
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await client.beta.messages.create(request);
    if (res.stop_reason === 'schema_enforcement_failed' && attempt === 1) continue;
    if (res.stop_reason === 'refusal') throw new Error('Claude declined to classify this batch');
    if (res.stop_reason === 'max_tokens') throw new Error('Classifier answer was cut off (max_tokens); use a smaller batch');
    if (res.stop_reason !== 'end_turn') throw new Error(`Classifier stopped early: ${res.stop_reason}`);
    const out = (res.content ?? []).map((b: any) => (b.type === 'text' ? b.text : '')).join('').trim();
    let parsed: unknown;
    try { parsed = JSON.parse(out); } catch { throw new Error('Classifier returned unreadable JSON'); }
    return { rows: parseBatchResult(parsed, batch, idToKey, String(res.model ?? model)), usage: res.usage };
  }
  throw new Error('Classifier output never matched the schema');
}

// ── Orchestration ───────────────────────────────────────────────────────────

/**
 * Classify every product in the project. `known` holds the labor_device_classes
 * rows already saved, keyed by deviceKey().key.
 */
export async function classifyDevices(
  products: ProductToClassify[],
  known: Map<string, DeviceClassRow>,
  opts: ClassifyOptions,
): Promise<ClassifyResult> {
  const classes = new Map<string, DeviceClassRow>();
  const newRows: DeviceClassRow[] = [];
  const errors: string[] = [];
  const stats = { products: products.length, known: 0, byRule: 0, byAi: 0, unknown: 0, aiCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };

  const toAi: ProductToClassify[] = [];
  for (const p of products) {
    const k = known.get(p.key);
    if (k) { classes.set(p.key, k); stats.known++; continue; }
    const r = ruleClass(p, opts.skipManufacturers);
    if (r) { classes.set(p.key, r); newRows.push(r); stats.byRule++; continue; }
    toAi.push(p);
  }

  if (toAi.length && opts.client) {
    const size = Math.max(1, opts.batchSize ?? 40);
    const batches: ProductToClassify[][] = [];
    for (let i = 0; i < toAi.length; i += size) batches.push(toAi.slice(i, i + size));
    const concurrency = Math.max(1, opts.concurrency ?? 3);
    let next = 0;
    const worker = async () => {
      while (next < batches.length) {
        const batch = batches[next++];
        try {
          stats.aiCalls++;
          const { rows, usage } = await classifyBatch(opts.client!, opts.model, opts.effort ?? 'medium', batch);
          stats.inputTokens += (usage?.input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0);
          stats.cacheReadTokens += usage?.cache_read_input_tokens ?? 0;
          stats.outputTokens += usage?.output_tokens ?? 0;
          for (const r of rows) {
            classes.set(`${r.manufacturer_key}|${r.model_key}`, r);
            // unknown answers are not saved, so the next review asks again
            if (r.labor_class !== 'unknown') { newRows.push(r); stats.byAi++; }
          }
        } catch (e) {
          errors.push(`${batch.length} products not classified: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, worker));
  }

  stats.unknown = products.filter((p) => (classes.get(p.key)?.labor_class ?? 'unknown') === 'unknown').length;
  return { classes, newRows, stats, errors };
}
