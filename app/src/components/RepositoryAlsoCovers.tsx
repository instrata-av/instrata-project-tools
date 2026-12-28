// Admin editor for repository "Also covers models" (spec §10.5): the other
// models a family sheet covers, so auto-attach finds it for all of them.
// Writes cutsheet_repository.also_covers directly (admin-only by RLS).

import { useEffect, useState } from 'react';
import { Loader2, Search, X as XIcon } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { Eyebrow } from './ui';

interface RepoRow {
  id: string;
  manufacturer: string;
  model_number: string;
  also_covers: string[] | null;
  sharepoint_path: string;
}

/** "QB55C, QB65C; QB75C" → ["QB55C", "QB65C", "QB75C"]. */
function parseModelList(text: string): string[] {
  return text.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
}

export function RepositoryAlsoCovers() {
  const [rows, setRows] = useState<RepoRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const { data, error: err } = await supabase
        .from('cutsheet_repository')
        .select('id, manufacturer, model_number, also_covers, sharepoint_path')
        .order('manufacturer')
        .order('model_number');
      if (err) setError(err.message);
      else setRows((data ?? []) as RepoRow[]);
    })();
  }, []);

  const save = async (row: RepoRow, next: string[]) => {
    setSaving(row.id);
    setError(null);
    const { error: err } = await supabase.from('cutsheet_repository').update({ also_covers: next }).eq('id', row.id);
    setSaving(null);
    if (err) { setError(`${row.manufacturer} ${row.model_number}: ${err.message}`); return; }
    setRows((cur) => cur?.map((r) => (r.id === row.id ? { ...r, also_covers: next } : r)) ?? null);
  };

  const add = (row: RepoRow) => {
    const current = row.also_covers ?? [];
    const lower = new Set([row.model_number.toLowerCase(), ...current.map((m) => m.toLowerCase())]);
    const extra = parseModelList(adding[row.id] ?? '').filter((m) => !lower.has(m.toLowerCase()));
    setAdding((a) => ({ ...a, [row.id]: '' }));
    if (extra.length) void save(row, [...current, ...extra]);
  };

  const needle = q.trim().toLowerCase();
  const filtered = (rows ?? []).filter((r) =>
    !needle || `${r.manufacturer} ${r.model_number} ${(r.also_covers ?? []).join(' ')}`.toLowerCase().includes(needle));
  const shown = filtered.slice(0, 40);

  return (
    <div className="mt-6 bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden">
      <div className="px-4 py-3 border-b border-border flex items-center gap-3">
        <Eyebrow>Family sheets · Also covers</Eyebrow>
        <span className="text-xs text-fg-2">
          List the other models a sheet covers, and auto-attach will find it for them too.
        </span>
        <div className="ml-auto flex items-center gap-2 border border-border rounded-lg px-2.5 py-1 w-72 bg-surface focus-within:border-accent">
          <Search size={13} className="text-text-secondary" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search manufacturer or model"
            className="flex-1 bg-transparent text-sm outline-none"
          />
        </div>
      </div>
      {error && <div className="px-4 py-2 text-xs text-red-700 bg-red-50 border-b border-red-200">{error}</div>}
      {!rows ? (
        <div className="px-4 py-6 text-sm text-fg-2 flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> Loading the repository…</div>
      ) : (
        <>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-fg-2 border-b border-border">
                <th className="px-4 py-2 font-semibold w-48">Manufacturer</th>
                <th className="px-4 py-2 font-semibold w-56">Model</th>
                <th className="px-4 py-2 font-semibold">Also covers</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {shown.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-2 text-fg-2">{r.manufacturer}</td>
                  <td className="px-4 py-2 font-mono" title={r.sharepoint_path}>{r.model_number}</td>
                  <td className="px-4 py-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(r.also_covers ?? []).map((m) => (
                        <span key={m} className="inline-flex items-center gap-1 font-mono text-xs bg-navy/5 border border-navy/15 text-accent rounded-full px-2 py-0.5">
                          {m}
                          <button
                            className="hover:text-red-500"
                            onClick={() => void save(r, (r.also_covers ?? []).filter((x) => x !== m))}
                            disabled={saving === r.id}
                            aria-label={`Remove ${m}`}
                          ><XIcon size={11} /></button>
                        </span>
                      ))}
                      <input
                        value={adding[r.id] ?? ''}
                        onChange={(e) => setAdding((a) => ({ ...a, [r.id]: e.target.value }))}
                        onKeyDown={(e) => { if (e.key === 'Enter') add(r); }}
                        onBlur={() => { if ((adding[r.id] ?? '').trim()) add(r); }}
                        placeholder="Add models, comma-separated"
                        className="text-xs font-mono bg-transparent border-b border-dashed border-border focus:border-accent outline-none px-1 py-0.5 w-56"
                        disabled={saving === r.id}
                      />
                      {saving === r.id && <Loader2 size={12} className="animate-spin text-fg-2" />}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="px-4 py-2 text-xs text-fg-2 border-t border-border">
            {filtered.length > shown.length ? `Showing ${shown.length} of ${filtered.length}. Search to narrow.` : `${filtered.length} sheet${filtered.length === 1 ? '' : 's'}`}
          </div>
        </>
      )}
    </div>
  );
}
