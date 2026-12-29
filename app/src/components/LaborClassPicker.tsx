/**
 * Change what a product IS for the labor check (labor_device_classes).
 * Saved as a reviewer's class (source 'human'): Claude never overwrites it,
 * and every later review of any project uses it.
 */
import { useState } from 'react';
import { Check, Loader2, Pencil, X } from 'lucide-react';
import { CLASS_INFO, LABOR_CLASSES, saveLaborClass, type LaborClass } from '../lib/dtools/laborClasses';

export function LaborClassPicker({
  manufacturer, model, current, onSaved, compact = false,
}: {
  manufacturer: string;
  model: string;
  current?: { laborClass: string | null; displaySizeIn?: number | null; rackRu?: number | null; unitsPerItem?: number | null };
  onSaved: () => void | Promise<void>;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [cls, setCls] = useState<LaborClass>((current?.laborClass as LaborClass) ?? 'unknown');
  const [size, setSize] = useState(current?.displaySizeIn ? String(current.displaySizeIn) : '');
  const [ru, setRu] = useState(current?.rackRu ? String(current.rackRu) : '');
  const [units, setUnits] = useState(String(current?.unitsPerItem ?? 1));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        title="Change what this product is for the labor check. Saved for every project."
        className={`flex items-center gap-1 text-xs ${compact ? 'px-1.5 py-0.5' : 'px-2.5 py-1'} border border-border rounded hover:bg-surface text-text-secondary`}
      >
        <Pencil size={11} /> {compact ? 'Class' : 'Change class'}
      </button>
    );
  }

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const n = (v: string) => { const x = parseFloat(v); return Number.isFinite(x) && x > 0 ? x : null; };
      if (cls === 'display' && !n(size)) throw new Error('Enter the display size in inches');
      await saveLaborClass(manufacturer, model, {
        labor_class: cls,
        display_size_in: n(size),
        rack_ru: n(ru) === null ? null : Math.round(n(ru)!),
        units_per_item: Math.max(1, Math.round(n(units) ?? 1)),
      });
      setOpen(false);
      await onSaved();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-1.5 flex-wrap text-xs">
      <select
        value={cls}
        onChange={(e) => setCls(e.target.value as LaborClass)}
        className="border border-border rounded px-1.5 py-1 bg-surface-2 focus:outline-none focus:ring-2 focus:ring-accent/20"
      >
        {LABOR_CLASSES.map((c) => (
          <option key={c} value={c}>{CLASS_INFO[c].label} ({CLASS_INFO[c].hours})</option>
        ))}
      </select>
      {cls === 'display' && (
        <input value={size} onChange={(e) => setSize(e.target.value)} placeholder='Size"' inputMode="decimal"
          className="w-16 border border-border rounded px-1.5 py-1 focus:outline-none focus:ring-2 focus:ring-accent/20" />
      )}
      {cls === 'rack' && (
        <input value={ru} onChange={(e) => setRu(e.target.value)} placeholder="RU" inputMode="numeric"
          className="w-14 border border-border rounded px-1.5 py-1 focus:outline-none focus:ring-2 focus:ring-accent/20" />
      )}
      <label className="flex items-center gap-1 text-text-secondary" title="Units in one part number: 2 for speakers sold in pairs">
        per part
        <input value={units} onChange={(e) => setUnits(e.target.value)} inputMode="numeric"
          className="w-10 border border-border rounded px-1.5 py-1 focus:outline-none focus:ring-2 focus:ring-accent/20" />
      </label>
      <button onClick={save} disabled={busy} className="flex items-center gap-1 px-2 py-1 bg-navy text-white rounded hover:bg-navy/90 disabled:opacity-50">
        {busy ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />} Save
      </button>
      <button onClick={() => setOpen(false)} disabled={busy} className="flex items-center gap-1 px-2 py-1 border border-border rounded hover:bg-surface disabled:opacity-50">
        <X size={11} />
      </button>
      {err && <span className="text-red-700">{err}</span>}
    </div>
  );
}
