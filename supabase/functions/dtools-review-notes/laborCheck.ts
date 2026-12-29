// Auto-Review labor check, phase 2: install hours on product lines, plus NPL.
//
// Product Spec/auto-review-labor-spec.md §2.1, §5. Pure module (no Deno / Node /
// Supabase APIs) so the edge function and scripts/verify-labor-check.mts run the
// same code.
//
// Every comparison uses RAW per-unit hours (ItemLaborTypes[].Hours, what the IC
// typed), never TotalHours, which includes the NPL multiplier. A raised NPL
// therefore never makes a line look wrong; it is reported separately.
//
// Rules (one line can hit more than one; notes are joined with "; "):
//   INSTALL_LOW / INSTALL_HIGH  hours/unit outside the class rate ± tolerance
//   INSTALL_MISSING             0 hours on a class that expects labor (OFE included)
//   PAIR_CHECK                  part sold in pairs, hours match ONE unit's rate
//   PROJECTOR_COMBINED          room's projector + projector-mount hours ≠ 8 per projector
//   DISPLAY_NO_MOUNT            room has more displays (≥ displayMountMinSize) than display mounts
// Not checked (listed, no note): unclassified / unknown products, displays with
// no known size, optional lines, classes that expect no labor.

import { installRate, classLabel, type LaborClass } from './laborRules.ts';
import { deviceKey, type DeviceClassRow } from './classifyDevices.ts';
import type { DtoolsItem } from './catalogCheck.ts';

// ── Types ───────────────────────────────────────────────────────────────────

export interface LaborCheckConfig {
  /** A rate "matches" within ± this % (min side down, max side up). */
  installTolerancePct: number;            // default 15
  /** The team's normal NPL multiplier; a higher derived NPL is reported (never flagged). */
  nplStandard: number;                    // default 1.03
  /** Displays smaller than this don't need a mount line (desk monitors, pen displays). */
  displayMountMinSize: number;            // default 40
  /** Note labor on accessory / cable / software lines that carry hours. Off: too noisy. */
  noteAccessoryLabor: boolean;            // default false
}

export const DEFAULT_LABOR_CONFIG: LaborCheckConfig = {
  installTolerancePct: 15,
  nplStandard: 1.03,
  displayMountMinSize: 40,
  noteAccessoryLabor: false,
};

export type LaborRuleId =
  | 'INSTALL_LOW' | 'INSTALL_HIGH' | 'INSTALL_MISSING' | 'PAIR_CHECK'
  | 'PROJECTOR_COMBINED' | 'DISPLAY_NO_MOUNT';

export interface LaborLineResult {
  siItemId: string;
  locationId: string;
  room: string;
  manufacturer: string;
  model: string;
  quantity: number;
  /** Raw install hours per unit (sum of the line's item labor types). */
  hoursPerUnit: number;
  key: string;
  laborClass: LaborClass | null;
  classLabel: string | null;
  classSource: DeviceClassRow['source'] | null;
  /** Expected hours per unit (units_per_item applied); null when not checked. */
  expected: { min: number; max: number } | null;
  rules: LaborRuleId[];
  /** Note body without the "[AR]" prefix, e.g. "Labor: Install 4 hrs/ea, guide 6 (Display 55\")". */
  note: string | null;
  skipped?: string;
}

export interface NplSummary {
  laborType: string;
  factor: number | null;                  // median TotalHours ÷ (qty × Hours)
  lines: number;
  raised: boolean;                        // factor above the standard
  inconsistent: { siItemId: string; model: string; factor: number }[];
}

export interface LaborCheckResult {
  lines: LaborLineResult[];
  npl: NplSummary[];
  notChecked: { key: string; manufacturer: string; model: string; reason: string; lines: number }[];
  counts: Record<LaborRuleId | 'checked' | 'ok' | 'notChecked', number>;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

const num = (v: unknown): number => {
  const n = typeof v === 'string' ? parseFloat(v) : Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** 0.16666667 → "0.17", 2 → "2", 1.5 → "1.5". */
export const fmtHrs = (h: number) => String(Math.round(h * 100) / 100);
const hrs = (h: number) => `${fmtHrs(h)} ${h === 1 ? 'hr' : 'hrs'}`;
const range = (min: number, max: number) =>
  max === Infinity ? `${fmtHrs(min)}+` : min === max ? fmtHrs(min) : `${fmtHrs(min)}–${fmtHrs(max)}`;

function lineHours(it: DtoolsItem): number {
  const ilt = (it as any).ItemLaborTypes as { Hours?: number }[] | undefined;
  if (Array.isArray(ilt) && ilt.length) return ilt.reduce((s, lt) => s + num(lt.Hours), 0);
  return num((it as any).LaborHours);
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// ── NPL ─────────────────────────────────────────────────────────────────────

/** Derived NPL per labor type, from product lines (bulk wire skipped: its totals include wire length). */
export function deriveNpl(items: DtoolsItem[], cfg: LaborCheckConfig = DEFAULT_LABOR_CONFIG): NplSummary[] {
  const byType = new Map<string, { siItemId: string; model: string; factor: number }[]>();
  for (const it of items) {
    if (Number(it.TypeId) !== 1 || (it as any).BulkWire) continue;
    const qty = num(it.Quantity);
    for (const lt of ((it as any).ItemLaborTypes ?? []) as { Name?: string; Hours?: number; TotalHours?: number }[]) {
      const h = num(lt.Hours);
      const total = num(lt.TotalHours);
      const name = String(lt.Name ?? '').trim();
      if (!name || h <= 0 || qty <= 0 || total <= 0) continue;
      const list = byType.get(name) ?? [];
      list.push({ siItemId: String(it.SIItemId ?? ''), model: String(it.Model ?? ''), factor: total / (qty * h) });
      byType.set(name, list);
    }
  }
  const out: NplSummary[] = [];
  for (const [laborType, list] of byType) {
    const factor = median(list.map((l) => l.factor));
    out.push({
      laborType,
      factor: factor === null ? null : Math.round(factor * 10000) / 10000,
      lines: list.length,
      raised: factor !== null && factor > cfg.nplStandard + 0.005,
      inconsistent: factor === null ? [] : list
        .filter((l) => Math.abs(l.factor - factor) > 0.005)
        .map((l) => ({ ...l, factor: Math.round(l.factor * 10000) / 10000 })),
    });
  }
  return out.sort((a, b) => b.lines - a.lines);
}

// ── The check ───────────────────────────────────────────────────────────────

export function runLaborCheck(
  items: DtoolsItem[],
  locations: Map<string, string>,
  classes: Map<string, DeviceClassRow>,
  cfg: LaborCheckConfig = DEFAULT_LABOR_CONFIG,
): LaborCheckResult {
  const tol = cfg.installTolerancePct / 100;
  const lines: LaborLineResult[] = [];
  const notChecked = new Map<string, { key: string; manufacturer: string; model: string; reason: string; lines: number }>();
  const skip = (r: LaborLineResult, reason: string) => {
    r.skipped = reason;
    const nc = notChecked.get(r.key);
    if (nc) nc.lines++;
    else notChecked.set(r.key, { key: r.key, manufacturer: r.manufacturer, model: r.model, reason, lines: 1 });
  };
  const notes = new Map<LaborLineResult, string[]>();
  const addNote = (r: LaborLineResult, rule: LaborRuleId, text: string) => {
    r.rules.push(rule);
    notes.set(r, [...(notes.get(r) ?? []), text]);
  };

  // 1. Per-line install check.
  for (const it of items) {
    if (Number(it.TypeId) !== 1) continue;
    const siItemId = String(it.SIItemId ?? '').trim();
    if (!siItemId) continue;                                   // calculated rows can't take notes
    const manufacturer = String(it.Manufacturer ?? '').trim();
    const model = String(it.Model ?? '').trim();
    const { key } = deviceKey(manufacturer, model);
    const c = classes.get(key) ?? null;
    const locationId = String(it.LocationId ?? '');
    const r: LaborLineResult = {
      siItemId, locationId, room: locations.get(locationId) ?? '', manufacturer, model,
      quantity: num(it.Quantity), hoursPerUnit: lineHours(it), key,
      laborClass: c?.labor_class ?? null,
      classLabel: c ? classLabel(c.labor_class, { displaySizeIn: c.display_size_in, rackRu: c.rack_ru, unitsPerItem: c.units_per_item }) : null,
      classSource: c?.source ?? null,
      expected: null, rules: [], note: null,
    };
    lines.push(r);

    if ((it as any).IsOptional) { r.skipped = 'optional line'; continue; }
    if (!c || c.labor_class === 'unknown') { skip(r, c ? 'classifier could not tell what this is' : 'not classified yet'); continue; }
    const rate = installRate(c.labor_class, { displaySizeIn: c.display_size_in, rackRu: c.rack_ru });
    if (!rate) { skip(r, c.labor_class === 'display' ? 'display size unknown' : 'no rate for this class'); continue; }
    if (rate.source === 'none') {
      if (cfg.noteAccessoryLabor && r.hoursPerUnit > 0) {
        r.expected = { min: 0, max: 0 };
        addNote(r, 'INSTALL_HIGH', `Install ${hrs(r.hoursPerUnit)}/ea on a part that normally carries none (${r.classLabel})`);
      } else r.skipped = 'no install labor expected';
      continue;
    }
    if (c.labor_class === 'projector' || c.labor_class === 'projector_mount') continue;   // step 2

    const units = Math.max(1, c.units_per_item);
    const min = rate.min * units;
    const max = rate.max * units;
    r.expected = { min, max };
    const word = rate.source === 'guide' ? 'guide' : 'standard';
    const per = units > 1 ? (units === 2 ? 'pair' : `${units}-pack`) : 'ea';
    const h = r.hoursPerUnit;

    if (h <= 0) {
      addNote(r, 'INSTALL_MISSING', `No install hours; ${word} ${range(min, max)} ${per === 'ea' ? 'each' : `per ${per}`} (${r.classLabel})`);
    } else if (units > 1 && Math.abs(h - rate.min) < 0.01 && h < min * (1 - tol)) {
      addNote(r, 'PAIR_CHECK', `Install ${hrs(h)} per ${per}, which is one speaker's worth; ${word} ${fmtHrs(rate.min)} each × ${units} = ${range(min, max)} (${r.classLabel})`);
    } else if (h < min * (1 - tol) - 1e-6) {
      addNote(r, 'INSTALL_LOW', `Install ${hrs(h)}/${per}, ${word} ${range(min, max)} (${r.classLabel})`);
    } else if (h > max * (1 + tol) + 1e-6) {
      addNote(r, 'INSTALL_HIGH', `Install ${hrs(h)}/${per}, ${word} ${range(min, max)} (${r.classLabel})`);
    }
  }

  // 2. Room-level pairings: projector + mount, displays vs. display mounts.
  const byRoom = new Map<string, LaborLineResult[]>();
  for (const r of lines) byRoom.set(r.locationId, [...(byRoom.get(r.locationId) ?? []), r]);
  for (const roomLines of byRoom.values()) {
    const live = roomLines.filter((r) => !r.skipped || r.laborClass === 'projector' || r.laborClass === 'projector_mount');
    const projectors = live.filter((r) => r.laborClass === 'projector' && !r.skipped);
    const pMounts = live.filter((r) => r.laborClass === 'projector_mount' && !r.skipped);
    const pQty = projectors.reduce((s, r) => s + r.quantity, 0);
    if (pQty > 0) {
      const combined = [...projectors, ...pMounts].reduce((s, r) => s + r.quantity * r.hoursPerUnit, 0);
      const expected = 8 * pQty;
      for (const p of projectors) p.expected = { min: 8, max: 8 };
      if (combined < expected * (1 - tol) - 1e-6 || combined > expected * (1 + tol) + 1e-6) {
        const target = projectors[0];
        const parts = pMounts.length ? `projector + mount ${hrs(combined)}` : `projector ${hrs(combined)}, no projector mount line`;
        addNote(target, 'PROJECTOR_COMBINED',
          `Install ${parts} for ${pQty} projector${pQty === 1 ? '' : 's'}; guide 8 per projector incl. mount = ${fmtHrs(expected)} (${target.classLabel})`);
      }
    } else {
      // Mounts with no projector in the room: check alone, 0–2 hrs.
      for (const m of pMounts) {
        m.expected = { min: 0, max: 2 };
        if (m.hoursPerUnit > 2 * (1 + tol) + 1e-6) addNote(m, 'INSTALL_HIGH', `Install ${hrs(m.hoursPerUnit)}/ea, guide 2 (${m.classLabel})`);
      }
    }

    const displays = roomLines.filter((r) => r.laborClass === 'display' && !r.skipped);
    const bigDisplays = displays.filter((r) => {
      const c = classes.get(r.key);
      return (c?.display_size_in ?? 0) >= cfg.displayMountMinSize;
    });
    const dQty = bigDisplays.reduce((s, r) => s + r.quantity, 0);
    const mQty = roomLines.filter((r) => r.laborClass === 'display_mount').reduce((s, r) => s + r.quantity, 0);
    if (dQty > mQty && bigDisplays.length) {
      const target = [...bigDisplays].sort((a, b) => b.quantity - a.quantity)[0];
      addNote(target, 'DISPLAY_NO_MOUNT',
        `${dQty} display${dQty === 1 ? '' : 's'} here but ${mQty || 'no'} display mount${mQty === 1 ? '' : 's'}; check mount hardware and 2 hrs mount labor each`);
    }
  }

  for (const [r, list] of notes) r.note = `Labor: ${list.join('; ')}`;

  const counts = {
    INSTALL_LOW: 0, INSTALL_HIGH: 0, INSTALL_MISSING: 0, PAIR_CHECK: 0, PROJECTOR_COMBINED: 0, DISPLAY_NO_MOUNT: 0,
    checked: 0, ok: 0, notChecked: 0,
  } as LaborCheckResult['counts'];
  for (const r of lines) {
    for (const rule of r.rules) counts[rule]++;
    if (r.expected) { counts.checked++; if (!r.rules.length) counts.ok++; }
  }
  counts.notChecked = [...notChecked.values()].reduce((s, n) => s + n.lines, 0);

  return { lines, npl: deriveNpl(items, cfg), notChecked: [...notChecked.values()], counts };
}

/**
 * One note for a line that may have a price note and a labor note. The price
 * note keeps its "[AR …]" prefix; the labor body goes after " | ".
 */
export function mergeLineNote(priceNote: string | null, laborNote: string | null, notePrefix: string): string | null {
  if (priceNote && laborNote) return `${priceNote} | ${laborNote}`;
  if (priceNote) return priceNote;
  if (laborNote) return `${notePrefix} ${laborNote}`.trim();
  return null;
}
