// Location tree editor for the estimate: used by the wizard's Locations step
// and the Locations tab. A base location can hold up to 5 sublocation levels
// (the same rule D-Tools and the Drawings module use); any location can be a
// "Typical of N". Typing a path ("Building A \ 2nd Floor \ 236 - Conference")
// creates the missing levels; pasting several lines adds one location per line.
import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, CornerDownRight, Copy, Loader2, Plus, Trash2 } from 'lucide-react';
import { estDelete, estInsert, estUpdate, type EstItem, type EstLocation } from '../../lib/estimating/data';
import { buildTree, MAX_DEPTH, type TreeNode } from '../../lib/estimating/tree';

export function LocationTree({ estimateId, locations, items, canEdit, onChange, onError }: {
  estimateId: string;
  locations: EstLocation[];
  items: EstItem[];
  canEdit: boolean;
  onChange: (next: EstLocation[]) => void | Promise<void>;
  onError: (msg: string) => void;
}) {
  const tree = useMemo(() => buildTree(locations), [locations]);
  const lineCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of items) if (i.role === 'equipment' || i.role === 'custom') m.set(i.locationId, (m.get(i.locationId) ?? 0) + 1);
    return m;
  }, [items]);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState('');
  const [addUnder, setAddUnder] = useState<string | null>(null);

  const run = async (fn: () => Promise<EstLocation[]>) => {
    setBusy(true);
    try { await onChange(await fn()); } catch (e) { onError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  const nextSort = (parentId: string | null, list: EstLocation[]) =>
    Math.max(-1, ...list.filter((l) => l.kind === 'room' && l.parentId === parentId).map((l) => l.sortOrder)) + 1;

  /** Adds one path ("A \ B \ C"), reusing existing levels by name. */
  const addPath = async (raw: string, under: string | null, list: EstLocation[]): Promise<EstLocation[]> => {
    const segs = raw.split(/\s*[\\>›]\s*/).map((s) => s.trim()).filter(Boolean);
    let parent = under;
    let depth = under ? (list.find((l) => l.id === under)?.depth ?? 0) + 1 : 0;
    let out = list;
    for (const seg of segs) {
      const typ = seg.match(/^(.*?)\s*\(\s*typical of\s*(\d+)\s*\)\s*$/i);
      const name = (typ ? typ[1] : seg).trim();
      const count = typ ? Math.max(1, Number(typ[2])) : 1;
      if (!name) continue;
      const existing = out.find((l) => l.kind === 'room' && l.parentId === parent && l.name.toLowerCase() === name.toLowerCase());
      if (existing) { parent = existing.id; depth = existing.depth + 1; continue; }
      if (depth > MAX_DEPTH) throw new Error(`"${raw}" is deeper than ${MAX_DEPTH} sublocation levels.`);
      const [loc] = await estInsert<EstLocation>('est_locations', { estimateId, parentId: parent, name, typicalCount: count, sortOrder: nextSort(parent, out) });
      out = [...out, loc];
      parent = loc.id;
      depth = loc.depth + 1;
    }
    return out;
  };

  const addLines = (text: string, under: string | null) => run(async () => {
    let out = locations;
    for (const line of text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) out = await addPath(line, under, out);
    return out;
  });

  const patch = (loc: EstLocation, p: Partial<EstLocation>) => run(async () => {
    const saved = await estUpdate<EstLocation>('est_locations', loc.id, p);
    return locations.map((l) => (l.id === saved.id ? saved : l));
  });

  const move = (loc: EstLocation, dir: -1 | 1) => run(async () => {
    const sibs = locations.filter((l) => l.kind === 'room' && l.parentId === loc.parentId)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
    const i = sibs.findIndex((s) => s.id === loc.id);
    const j = i + dir;
    if (j < 0 || j >= sibs.length) return locations;
    const order = [...sibs];
    [order[i], order[j]] = [order[j], order[i]];
    const saved = await Promise.all(order.map((s, k) => (s.sortOrder === k ? Promise.resolve(s) : estUpdate<EstLocation>('est_locations', s.id, { sortOrder: k }))));
    const byId = new Map(saved.map((s) => [s.id, s]));
    return locations.map((l) => byId.get(l.id) ?? l);
  });

  const duplicate = (loc: EstLocation) => run(async () => {
    const copyOf = async (src: EstLocation, parentId: string | null, list: EstLocation[], name: string): Promise<EstLocation[]> => {
      const [c] = await estInsert<EstLocation>('est_locations', { estimateId, parentId, name, typicalCount: src.typicalCount, sortOrder: nextSort(parentId, list) });
      let out = [...list, c];
      for (const child of locations.filter((l) => l.parentId === src.id)) out = await copyOf(child, c.id, out, child.name);
      return out;
    };
    return copyOf(loc, loc.parentId, locations, `${loc.name} (copy)`);
  });

  const remove = (loc: EstLocation) => {
    const sub = locations.filter((l) => l.parentId === loc.id).length;
    if (!window.confirm(`Delete "${loc.name}"${sub ? ' and its sublocations' : ''}? Locations that still hold equipment can't be deleted; move or delete their lines first.`)) return;
    void run(async () => {
      const ids = new Set<string>([loc.id]);
      let grew = true;
      while (grew) { grew = false; for (const l of locations) if (l.parentId && ids.has(l.parentId) && !ids.has(l.id)) { ids.add(l.id); grew = true; } }
      if ([...ids].some((id) => (lineCount.get(id) ?? 0) > 0)) throw new Error(`"${loc.name}" still holds equipment. Move or delete its lines on the Equipment tab first.`);
      // Seeded rows (labor at 0, Misc, S&H) go with the location.
      const seeded = items.filter((i) => ids.has(i.locationId)).map((i) => i.id);
      if (seeded.length) await estDelete('est_items', seeded);
      await estDelete('est_locations', loc.id);
      return locations.filter((l) => !ids.has(l.id));
    });
  };

  const ctx: RowCtx = { busy, canEdit, lineCount, addUnder, setAddUnder, patch, move, duplicate, remove, addLines };

  return (
    <div className="space-y-2">
      {tree.length === 0 && <p className="text-sm text-fg-3 m-0">No locations yet.</p>}
      <div>{tree.map((n) => <LocationRow key={n.loc.id} node={n} depth={0} ctx={ctx} />)}</div>
      {canEdit && (
        <div className="flex items-start gap-2 pt-1">
          <textarea className="input-sm flex-1 min-h-[34px] resize-y" rows={1} value={draft} disabled={busy}
            placeholder={'Add a location, e.g. "Building A \\ 2nd Floor \\ 236 - Conference (Typical of 4)". Paste several lines to add several.'}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && draft.trim()) { e.preventDefault(); void addLines(draft, null); setDraft(''); } }} />
          <button className="btn-primary text-xs py-1.5 px-3" disabled={!draft.trim() || busy} onClick={() => { void addLines(draft, null); setDraft(''); }}>
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />} Add
          </button>
        </div>
      )}
    </div>
  );
}

interface RowCtx {
  busy: boolean;
  canEdit: boolean;
  lineCount: Map<string, number>;
  addUnder: string | null;
  setAddUnder: (id: string | null) => void;
  patch: (loc: EstLocation, p: Partial<EstLocation>) => Promise<void>;
  move: (loc: EstLocation, dir: -1 | 1) => Promise<void>;
  duplicate: (loc: EstLocation) => Promise<void>;
  remove: (loc: EstLocation) => void;
  addLines: (text: string, under: string | null) => Promise<void>;
}

function LocationRow({ node, depth, ctx }: { node: TreeNode; depth: number; ctx: RowCtx }) {
  const { loc } = node;
  const { busy, canEdit, lineCount, addUnder, setAddUnder, patch, move, duplicate, remove, addLines } = ctx;
  const [name, setName] = useState(loc.name);
  const [count, setCount] = useState(String(loc.typicalCount));
  const [subDraft, setSubDraft] = useState('');
  const typical = loc.typicalCount > 1;
  const n = lineCount.get(loc.id) ?? 0;
  return (
    <>
      <div className="group flex items-center gap-2 py-1 pr-2 rounded hover:bg-surface" style={{ paddingLeft: 8 + depth * 22 }}>
        {depth > 0 ? <CornerDownRight size={12} className="text-fg-3 shrink-0" /> : <ChevronRight size={12} className="text-fg-3 shrink-0" />}
        {canEdit ? (
          <input className="input-sm flex-1 min-w-[180px]" value={name} disabled={busy}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => { const t = name.trim(); if (t && t !== loc.name) void patch(loc, { name: t }); else setName(loc.name); }}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
        ) : <span className="flex-1 text-sm text-fg">{loc.name}</span>}
        <label className="flex items-center gap-1.5 text-xs text-fg-2 shrink-0" title="One location standing for several identical rooms. Quantities are entered per room.">
          <input type="checkbox" checked={typical} disabled={!canEdit || busy}
            onChange={(e) => { const c = e.target.checked ? 2 : 1; setCount(String(c)); void patch(loc, { typicalCount: c }); }} />
          Typical of
        </label>
        <input className="input-sm w-14 text-right tabular-nums" type="number" min={2} value={typical ? count : ''} disabled={!canEdit || busy || !typical}
          placeholder="—"
          onChange={(e) => setCount(e.target.value)}
          onBlur={() => { const c = Math.max(2, Math.floor(Number(count) || 2)); setCount(String(c)); if (c !== loc.typicalCount) void patch(loc, { typicalCount: c }); }} />
        <span className="text-[11px] text-fg-3 w-16 text-right tabular-nums">{n ? `${n} line${n === 1 ? '' : 's'}` : ''}</span>
        {canEdit && (
          <span className="flex items-center gap-0.5 opacity-60 group-hover:opacity-100">
            <button className="p-1 text-fg-3 hover:text-accent disabled:opacity-30" title="Add a sublocation" disabled={busy || loc.depth >= MAX_DEPTH}
              onClick={() => { setAddUnder(loc.id); setSubDraft(''); }}><Plus size={13} /></button>
            <button className="p-1 text-fg-3 hover:text-accent" title="Move up" disabled={busy} onClick={() => void move(loc, -1)}><ArrowUp size={13} /></button>
            <button className="p-1 text-fg-3 hover:text-accent" title="Move down" disabled={busy} onClick={() => void move(loc, 1)}><ArrowDown size={13} /></button>
            <button className="p-1 text-fg-3 hover:text-accent" title="Duplicate (with sublocations, no equipment)" disabled={busy} onClick={() => void duplicate(loc)}><Copy size={13} /></button>
            <button className="p-1 text-fg-3 hover:text-status-danger-fg" title="Delete" disabled={busy} onClick={() => remove(loc)}><Trash2 size={13} /></button>
          </span>
        )}
      </div>
      {addUnder === loc.id && (
        <div className="flex items-center gap-2 py-1" style={{ paddingLeft: 8 + (depth + 1) * 22 }}>
          <CornerDownRight size={12} className="text-fg-3" />
          <input autoFocus className="input-sm flex-1" placeholder={`Sublocation of ${loc.name}`} value={subDraft}
            onChange={(e) => setSubDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setAddUnder(null);
              if (e.key === 'Enter' && subDraft.trim()) { void addLines(subDraft, loc.id); setSubDraft(''); }
            }} />
          <button className="btn-secondary text-xs py-1 px-2.5" disabled={!subDraft.trim() || busy}
            onClick={() => { void addLines(subDraft, loc.id); setSubDraft(''); }}>Add</button>
          <button className="text-xs text-fg-3 hover:text-fg" onClick={() => setAddUnder(null)}>Done</button>
        </div>
      )}
      {node.children.map((c) => <LocationRow key={c.loc.id} node={c} depth={depth + 1} ctx={ctx} />)}
    </>
  );
}
