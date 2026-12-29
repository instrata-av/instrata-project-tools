/**
 * Settings → Labor Classes. Every product the Auto-Review labor check has
 * classified, newest first, for spot-checking. Claude fills it during reviews;
 * a reviewer's correction (source 'human') is kept and never overwritten.
 * Optional cleanup, not a gate: unclassified products just aren't checked.
 */
import { useCallback, useEffect, useState } from 'react';
import { Loader2, Search } from 'lucide-react';
import { CLASS_INFO, fetchLaborClasses, type LaborClass, type LaborClassRow } from '../lib/dtools/laborClasses';
import { LaborClassPicker } from './LaborClassPicker';

const SOURCE_LABEL: Record<LaborClassRow['source'], { label: string; cls: string }> = {
  ai: { label: 'Claude', cls: 'bg-sky-100 text-sky-800' },
  rule: { label: 'Rule', cls: 'bg-gray-100 text-gray-600' },
  human: { label: 'Reviewer', cls: 'bg-green-100 text-green-700' },
};

export function LaborClassesSettings() {
  const [rows, setRows] = useState<LaborClassRow[] | null>(null);
  const [source, setSource] = useState<'all' | 'ai' | 'human' | 'rule'>('all');
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setRows(await fetchLaborClasses({ source, search }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setRows([]);
    }
  }, [source, search]);

  useEffect(() => {
    const t = setTimeout(load, 250);   // debounce the search box
    return () => clearTimeout(t);
  }, [load]);

  const label = (r: LaborClassRow) => {
    let s = CLASS_INFO[r.labor_class as LaborClass]?.label ?? r.labor_class;
    if (r.labor_class === 'display' && r.display_size_in) s += ` ${r.display_size_in}"`;
    if (r.labor_class === 'rack' && r.rack_ru) s += ` ${r.rack_ru}RU`;
    if (r.units_per_item > 1) s += r.units_per_item === 2 ? ', pair' : `, ${r.units_per_item}-pack`;
    return s;
  };

  return (
    <div>
      <div className="flex items-center gap-2 flex-wrap mb-3">
        <div className="relative">
          <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-secondary" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Manufacturer or model"
            className="text-sm border border-border rounded-lg pl-7 pr-2.5 py-1.5 w-60 focus:outline-none focus:ring-2 focus:ring-accent/20"
          />
        </div>
        {(['all', 'ai', 'human', 'rule'] as const).map((s) => (
          <button
            key={s}
            onClick={() => setSource(s)}
            className={`text-xs px-3 py-1.5 rounded-lg font-medium transition-colors ${source === s ? 'bg-navy text-white' : 'text-text-secondary hover:bg-surface'}`}
          >
            {s === 'all' ? 'All' : SOURCE_LABEL[s].label}
          </button>
        ))}
        {rows && <span className="ml-auto text-xs text-text-secondary">{rows.length}{rows.length === 300 ? '+' : ''} products</span>}
      </div>
      {error && <div className="text-sm text-red-700 mb-2">{error}</div>}
      {rows === null ? (
        <div className="text-xs text-text-secondary flex items-center gap-1.5"><Loader2 size={12} className="animate-spin" /> Loading…</div>
      ) : rows.length === 0 ? (
        <p className="text-sm text-text-secondary">
          Nothing here yet. Products are classified the first time an Auto-Review labor check sees them.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border max-h-[480px] overflow-y-auto">
          <table className="w-full text-xs">
            <thead className="bg-surface text-text-secondary sticky top-0">
              <tr>
                <th className="text-left font-medium px-3 py-1.5">Product</th>
                <th className="text-left font-medium px-3 py-1.5">Class</th>
                <th className="text-left font-medium px-3 py-1.5">Why</th>
                <th className="text-left font-medium px-3 py-1.5">Source</th>
                <th className="px-3 py-1.5" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.manufacturer_key}|${r.model_key}`} className="border-t border-border align-top">
                  <td className="px-3 py-1.5">
                    <div className="font-medium text-text-primary">{r.manufacturer} {r.model}</div>
                    {r.description && <div className="text-text-secondary truncate max-w-[280px]" title={r.description}>{r.description}</div>}
                  </td>
                  <td className="px-3 py-1.5 whitespace-nowrap">
                    {label(r)}
                    <div className="text-text-secondary">{CLASS_INFO[r.labor_class as LaborClass]?.hours} hrs{r.smart ? ' · smart' : ''}</div>
                  </td>
                  <td className="px-3 py-1.5 text-text-secondary max-w-[260px]">
                    {r.reason}
                    {r.signals.length > 0 && <div>Signals: {r.signals.join(', ')}</div>}
                  </td>
                  <td className="px-3 py-1.5 whitespace-nowrap">
                    <span className={`px-1.5 py-0.5 rounded font-medium ${SOURCE_LABEL[r.source].cls}`}>{SOURCE_LABEL[r.source].label}</span>
                    {r.source === 'human' && r.corrected_by_name && <div className="text-text-secondary mt-0.5">{r.corrected_by_name}</div>}
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    <LaborClassPicker
                      manufacturer={r.manufacturer} model={r.model} compact
                      current={{ laborClass: r.labor_class, displaySizeIn: r.display_size_in, rackRu: r.rack_ru, unitsPerItem: r.units_per_item }}
                      onSaved={load}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
