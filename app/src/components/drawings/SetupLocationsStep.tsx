// Setup wizard, step 1: Locations (spec §7.0). Every D-Tools location that holds
// lines gets a map row (dw_location_map) with a role per path level. Rows that
// fold into the same room form one drawing location = one typical (prefix,
// name, building, Typical of N). ✓ verifies a location, ✗ excludes it (its lines
// drop out of the BoM steps and the scrub; restorable). Locations added here
// need a D-Tools target: an existing location or a new path of up to 6 levels.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, X, Plus, Trash2, Undo2, ChevronDown, ChevronRight, Loader2, CheckCheck } from 'lucide-react';
import {
  dwDelete, dwInsert, dwUpdate, natSort,
  type LocationMapRow, type SegmentRole, type Typical,
} from '../../lib/drawings';
import {
  describeLocation, guessRoles, normalizeRoles, prefixFor, ROLE_LABEL, SEGMENT_SEP, setRole, splitPath,
} from '../../lib/drawingSetup';
import type { ScrubResult } from '../../lib/drawingScrub';
import { useDrawings } from './useDrawingSet';
import { locationGroups, type Group } from './setupPlan';
import { TextCell } from './cells';

const up = (s: string | null | undefined) => String(s ?? '').trim().toUpperCase();
type Summary = NonNullable<ScrubResult['locationSummary']>[number];

const ROLE_CLS: Record<SegmentRole, string> = {
  building: 'border-border bg-surface text-fg-2',
  room: 'border-accent/50 bg-status-info-bg text-accent',
  inside: 'border-border-soft bg-surface text-fg-3',
  ignore: 'border-dashed border-border bg-transparent text-fg-3 line-through',
};

export function SetupLocationsStep({ preview, loading }: { preview: ScrubResult | null; loading: boolean }) {
  const { data, perms, set, setError, reload, update, remove } = useDrawings();
  const ro = !perms.canEdit;
  const [busy, setBusy] = useState(false);
  const [showExcluded, setShowExcluded] = useState(true);
  const [adding, setAdding] = useState(false);
  const dataRef = useRef(data);
  dataRef.current = data;

  const summary = useMemo(() => preview?.locationSummary ?? null, [preview]);
  const summaryByLoc = useMemo(() => new Map((summary ?? []).map((s) => [up(s.location), s])), [summary]);
  const groups = useMemo(() => locationGroups(data), [data]);
  const excluded = useMemo(() => data.locationMap.filter((r) => r.status === 'excluded').sort((a, b) => natSort(a.dtoolsLocation, b.dtoolsLocation)), [data.locationMap]);
  const mappedTypicalIds = useMemo(() => new Set(data.locationMap.map((r) => r.typicalId).filter(Boolean)), [data.locationMap]);
  const added = useMemo(() => data.typicals.filter((t) => !mappedTypicalIds.has(t.id)).sort((a, b) => natSort(a.code, b.code)), [data.typicals, mappedTypicalIds]);

  const act = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }, [setError]);

  /**
   * Bring the map in line with D-Tools and the roles: add rows for new D-Tools
   * locations, give every drawing location a typical, point rows at it, and
   * drop wizard typicals nothing maps to any more (only when they hold nothing).
   */
  const syncing = useRef(false);
  const sync = useCallback(async (overrides: Record<string, Partial<LocationMapRow>> = {}) => {
    if (ro || syncing.current) return;
    syncing.current = true;
    try {
      const d = dataRef.current;
      for (const [id, patch] of Object.entries(overrides)) await dwUpdate('dw_location_map', id, patch);
      let rows = d.locationMap.map((r) => (overrides[r.id] ? { ...r, ...overrides[r.id] } : r));
      const before = new Set(rows.map((r) => r.typicalId).filter(Boolean) as string[]);
      const have = new Set(rows.map((r) => up(r.dtoolsLocation)));
      const missing = (summary ?? []).filter((s) => s.location && !have.has(up(s.location)));
      if (missing.length) {
        rows = [...rows, ...await dwInsert<LocationMapRow>('dw_location_map', missing.map((s) => ({
          setId: set.id, dtoolsLocation: s.location, segmentRoles: guessRoles(s.location), status: 'pending',
        })))];
      }
      const typicals = [...d.typicals];
      const taken = new Set(typicals.map((t) => up(t.code)));
      let order = Math.max(0, ...typicals.map((t) => t.sortOrder));
      const after = new Set<string>();
      for (const g of locationGroups({ locationMap: rows, typicals })) {
        let t = g.typical && !after.has(g.typical.id) ? g.typical : null;
        if (!t) {
          const info = describeLocation(g.canonical, g.rows[0].segmentRoles);
          [t] = await dwInsert<Typical>('dw_typicals', {
            setId: set.id, code: prefixFor(info.name, info.building, taken), name: info.name, building: info.building,
            roomCount: info.count, isSingle: info.count === 1, dtoolsLocation: g.canonical, sortOrder: (order += 10),
          });
          typicals.push(t);
        }
        after.add(t.id);
        for (const r of g.rows) if (r.typicalId !== t.id) await dwUpdate('dw_location_map', r.id, { typicalId: t.id });
      }
      for (const r of rows) if (r.status === 'excluded' && r.typicalId) await dwUpdate('dw_location_map', r.id, { typicalId: null });
      const orphans = [...before].filter((id) => !after.has(id) &&
        !d.placements.some((p) => p.typicalId === id) && !d.rooms.some((r) => r.typicalId === id));
      if (orphans.length) await dwDelete('dw_typicals', orphans);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      await reload();
    } finally {
      syncing.current = false;
    }
  }, [ro, summary, set.id, reload, setError]);

  // New D-Tools locations get rows (and typicals) as soon as D-Tools is read.
  const summaryKey = (summary ?? []).map((s) => s.location).join('\n');
  useEffect(() => {
    if (summary && !ro) void act(() => sync());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summaryKey]);

  const setStatus = (rows: LocationMapRow[], status: LocationMapRow['status']) => act(async () => {
    for (const r of rows) if (r.status !== status) await dwUpdate('dw_location_map', r.id, { status });
    await reload();
  });

  const exclude = (g: Group) => {
    const t = g.typical;
    const placed = t ? data.placements.filter((p) => p.typicalId === t.id).length : 0;
    const rooms = t ? data.rooms.filter((r) => r.typicalId === t.id) : [];
    if ((placed || rooms.length) && !window.confirm(
      `Exclude ${g.canonical}? Its ${rooms.length} room${rooms.length === 1 ? '' : 's'} and ${placed} placement${placed === 1 ? '' : 's'} are deleted.`)) return;
    void act(async () => {
      if (rooms.length) await dwDelete('dw_rooms', rooms.map((r) => r.id));
      if (t) await dwDelete('dw_typicals', t.id);
      await sync(Object.fromEntries(g.rows.map((r) => [r.id, { status: 'excluded' as const, typicalId: null }])));
    });
  };

  const changeRole = (row: LocationMapRow, index: number, role: SegmentRole) =>
    act(() => sync({ [row.id]: { segmentRoles: setRole(row.dtoolsLocation, row.segmentRoles, index, role) } }));

  const restore = (row: LocationMapRow) => act(() => sync({ [row.id]: { status: 'pending' } }));

  const exactPending = groups.filter((g) => g.status === 'pending' && describeLocation(g.canonical, g.rows[0].segmentRoles).exact);
  const verifiedCount = groups.filter((g) => g.status === 'verified').length;

  if (!preview && loading) return <div className="flex items-center gap-2 text-sm text-fg-2 py-6"><Loader2 size={14} className="animate-spin" /> Reading D-Tools locations…</div>;

  return (
    <div className="space-y-5">
      <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3 border-b border-border">
          <div className="flex-1 min-w-[280px]">
            <h3 className="text-sm font-semibold text-accent m-0">Step 1 · Locations <span className="text-fg-3 font-normal">{verifiedCount} of {groups.length} verified</span></h3>
            <p className="text-xs text-fg-3 m-0 mt-0.5">
              Set what each level of a D-Tools location means. Levels marked <strong>Inside room</strong> fold into the room (Display, Rack…).
              ✓ each location, or ✗ it to leave its lines out (labor, technical services). Rooms are created from Typical of N at Generate.
            </p>
          </div>
          {busy && <Loader2 size={14} className="animate-spin text-fg-3" />}
          {!ro && <>
            <button className="btn-secondary text-xs py-1.5 px-3 disabled:opacity-50" disabled={busy || exactPending.length === 0}
              onClick={() => setStatus(exactPending.flatMap((g) => g.rows), 'verified')}
              title="✓ every location whose name spells out (Typical of N)"><CheckCheck size={12} /> Verify spelled-out matches {exactPending.length ? `(${exactPending.length})` : ''}</button>
            <button className="btn-secondary text-xs py-1.5 px-3" onClick={() => setAdding((a) => !a)}><Plus size={12} /> Add location</button>
          </>}
        </div>

        {adding && !ro && <AddLocation preview={preview} onDone={() => setAdding(false)} />}

        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[1100px]">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-fg-3 border-b border-border">
                <th className="px-3 py-2 w-20">Verify</th>
                <th className="px-3 py-2 w-28">Prefix</th>
                <th className="px-3 py-2 w-56">Name</th>
                <th className="px-3 py-2 w-40">Building</th>
                <th className="px-3 py-2 w-36">Typical of</th>
                <th className="px-3 py-2">D-Tools locations · level roles</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const t = g.typical;
                const info = describeLocation(g.canonical, g.rows[0].segmentRoles);
                const verified = g.status === 'verified';
                return (
                  <tr key={g.key} className={`border-b border-border-soft align-top ${verified ? '' : 'bg-status-warn-bg/20'}`}>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-1">
                        <button disabled={ro || busy} title={verified ? 'Verified (click to undo)' : 'Verify this location'}
                          onClick={() => setStatus(g.rows, verified ? 'pending' : 'verified')}
                          className={`p-1 rounded border ${verified ? 'bg-status-success-bg text-status-success-fg border-status-success-fg/40' : 'border-border text-fg-3 hover:text-status-success-fg hover:border-status-success-fg/50'}`}>
                          <Check size={14} />
                        </button>
                        <button disabled={ro || busy} title="Exclude this location (restorable)" onClick={() => exclude(g)}
                          className="p-1 rounded border border-border text-fg-3 hover:text-status-danger-fg hover:border-status-danger-fg/50">
                          <X size={14} />
                        </button>
                      </div>
                    </td>
                    <td className="px-2 py-1.5">{t && <TextCell value={t.code} readOnly={ro} className="font-semibold"
                      onCommit={(v) => v.trim() && update<Typical>('dw_typicals', t.id, { code: v.trim().toUpperCase() })} />}</td>
                    <td className="px-2 py-1.5">{t && <TextCell value={t.name} readOnly={ro} onCommit={(v) => v.trim() && update<Typical>('dw_typicals', t.id, { name: v.trim() })} />}</td>
                    <td className="px-2 py-1.5">{t && <TextCell value={t.building} readOnly={ro} onCommit={(v) => update<Typical>('dw_typicals', t.id, { building: v.trim() || null })} />}</td>
                    <td className="px-2 py-1.5">
                      {t && <div className="flex items-center gap-1.5">
                        <div className="w-14"><TextCell value={String(t.roomCount ?? 1)} readOnly={ro} align="right"
                          onCommit={(v) => { const n = parseInt(v, 10); if (Number.isFinite(n) && n >= 1) void update<Typical>('dw_typicals', t.id, { roomCount: n, isSingle: n === 1 }); }} /></div>
                        <CountBadge exact={info.exact} guessed={info.guessed} matches={(t.roomCount ?? 1) === info.count} />
                      </div>}
                    </td>
                    <td className="px-2 py-1.5">
                      <div className="space-y-1.5">
                        {g.rows.map((r) => <PathRow key={r.id} row={r} ro={ro || busy} summary={summaryByLoc.get(up(r.dtoolsLocation))} onRole={(i, role) => changeRole(r, i, role)} />)}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {groups.length === 0 && !busy && (
          <p className="text-sm text-fg-3 px-4 py-3 m-0">{summary?.length === 0 ? 'D-Tools returned no locations with lines for this project.' : 'No locations to map.'}</p>
        )}
      </div>

      {/* Added locations (no D-Tools lines yet) */}
      {added.length > 0 && (
        <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden">
          <div className="px-4 py-3 border-b border-border"><h3 className="text-sm font-semibold text-accent m-0">Added locations <span className="text-fg-3 font-normal">{added.length}</span></h3></div>
          <table className="w-full text-sm">
            <tbody>
              {added.map((t) => (
                <tr key={t.id} className="border-b border-border-soft">
                  <td className="px-3 py-1.5 w-28 font-semibold">{t.code}</td>
                  <td className="px-3 py-1.5">{t.name}{t.building ? <span className="text-fg-3"> · {t.building}</span> : null}</td>
                  <td className="px-3 py-1.5 w-28 text-right tabular-nums">Typical of {t.roomCount ?? 1}</td>
                  <td className="px-3 py-1.5 text-xs text-fg-2">
                    D-Tools: {t.dtoolsLocation ?? '—'}
                    {t.dtoolsIsNew && <span className="ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded bg-status-info-bg text-status-info-fg">new in D-Tools</span>}
                  </td>
                  <td className="px-3 py-1.5 w-10">{!ro && <button className="text-fg-3 hover:text-status-danger-fg" title="Delete location"
                    onClick={() => window.confirm(`Delete ${t.code} · ${t.name}? Its rooms and placements go too.`) && act(async () => {
                      const rooms = data.rooms.filter((r) => r.typicalId === t.id).map((r) => r.id);
                      if (rooms.length) await dwDelete('dw_rooms', rooms);
                      await remove('dw_typicals', t.id);
                    })}><Trash2 size={14} /></button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Excluded locations */}
      <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden">
        <button className="w-full flex items-center gap-1 px-4 py-3 text-sm font-semibold text-accent" onClick={() => setShowExcluded((s) => !s)}>
          {showExcluded ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Excluded locations <span className="text-fg-3 font-normal ml-1">{excluded.length}</span>
        </button>
        {showExcluded && (
          excluded.length === 0
            ? <p className="text-sm text-fg-3 px-4 pb-3 m-0">Nothing excluded. ✗ a location (Labor and Services, Technical Services…) to leave its lines out.</p>
            : <table className="w-full text-sm border-t border-border">
                <tbody>
                  {excluded.map((r) => (
                    <tr key={r.id} className="border-b border-border-soft">
                      <td className="px-4 py-1.5 text-[13px]">{r.dtoolsLocation}</td>
                      <td className="px-3 py-1.5 text-xs text-fg-3">{linesLabel(summaryByLoc.get(up(r.dtoolsLocation)))}</td>
                      <td className="px-3 py-1.5 w-28">{!ro && <button className="text-xs text-accent hover:underline flex items-center gap-1" disabled={busy}
                        onClick={() => restore(r)}><Undo2 size={12} /> Restore</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
        )}
      </div>
    </div>
  );
}

function linesLabel(s: Summary | undefined): string {
  if (!s) return 'no lines in D-Tools now';
  return [s.products && `${s.products} product${s.products === 1 ? '' : 's'}`, s.labor && `${s.labor} labor`, s.misc && `${s.misc} misc`]
    .filter(Boolean).join(' · ') || 'no lines';
}

function CountBadge({ exact, guessed, matches }: { exact: boolean; guessed: boolean; matches: boolean }) {
  if (!matches) return <span className="text-[10px] px-1.5 py-0.5 rounded bg-status-neutral-bg text-status-neutral-fg" title="Edited by hand">edited</span>;
  if (exact) return <span className="text-[10px] px-1.5 py-0.5 rounded bg-status-success-bg text-status-success-fg" title="Spelled out in the D-Tools name">from name</span>;
  if (guessed) return <span className="text-[10px] px-1.5 py-0.5 rounded bg-status-warn-bg text-status-warn-fg" title="Read from the name, but not as (Typical of N): check it">verify</span>;
  return <span className="text-[10px] px-1.5 py-0.5 rounded bg-status-warn-bg text-status-warn-fg" title="No count in the D-Tools name: 1 assumed">assumed</span>;
}

/** One D-Tools location: each path level with its role. */
function PathRow({ row, ro, summary, onRole }: { row: LocationMapRow; ro: boolean; summary: Summary | undefined; onRole: (i: number, role: SegmentRole) => void }) {
  const segs = splitPath(row.dtoolsLocation);
  const roles = normalizeRoles(row.dtoolsLocation, row.segmentRoles);
  const room = roles.indexOf('room');
  return (
    <div className="flex flex-wrap items-center gap-1">
      {segs.map((s, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="text-fg-3 text-xs">{SEGMENT_SEP}</span>}
          <div className={`rounded border px-1.5 py-0.5 leading-tight ${ROLE_CLS[roles[i]]}`}>
            <div className="text-[12px] font-medium">{s}</div>
            {ro || segs.length === 1 || i === room ? (
              <div className="text-[10px] uppercase tracking-wide">{ROLE_LABEL[roles[i]]}</div>
            ) : (
              <select className="text-[10px] uppercase tracking-wide bg-transparent border-0 p-0 cursor-pointer focus:outline-none" value={roles[i]}
                onChange={(e) => onRole(i, e.target.value as SegmentRole)}>
                {(i < room ? ['building', 'ignore', 'room'] : ['inside', 'room']).map((r) => <option key={r} value={r}>{ROLE_LABEL[r as SegmentRole]}</option>)}
              </select>
            )}
          </div>
        </Fragment>
      ))}
      <span className={`text-[11px] ml-1 ${summary ? 'text-fg-3' : 'text-status-warn-fg'}`}>{linesLabel(summary)}</span>
    </div>
  );
}

/** A location D-Tools doesn't have yet: it still needs a D-Tools target. */
function AddLocation({ preview, onDone }: { preview: ScrubResult | null; onDone: () => void }) {
  const { data, set, insert } = useDrawings();
  const [name, setName] = useState('');
  const [building, setBuilding] = useState('');
  const [count, setCount] = useState('1');
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [existing, setExisting] = useState('');
  const [path, setPath] = useState<string[]>(['', '']);
  const all = useMemo(() => [...(preview?.dtoolsLocations ?? [])].sort(natSort), [preview]);
  const newPath = path.map((p) => p.trim()).filter(Boolean);
  const target = mode === 'existing' ? existing : newPath.join(SEGMENT_SEP);
  const n = parseInt(count, 10);
  const ok = name.trim() && target && Number.isFinite(n) && n >= 1;

  const save = async () => {
    if (!ok) return;
    const taken = new Set(data.typicals.map((t) => up(t.code)));
    await insert<Typical>('dw_typicals', {
      setId: set.id, code: prefixFor(name.trim(), building.trim() || null, taken), name: name.trim(), building: building.trim() || null,
      roomCount: n, isSingle: n === 1, dtoolsLocation: target, dtoolsIsNew: mode === 'new' && !all.some((l) => up(l) === up(target)),
      sortOrder: Math.max(0, ...data.typicals.map((t) => t.sortOrder)) + 10,
    });
    onDone();
  };

  return (
    <div className="px-4 py-3 border-b border-border bg-surface space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-fg-2">Name<input className="input-sm block w-56" value={name} onChange={(e) => setName(e.target.value)} placeholder="Storage Room" autoFocus /></label>
        <label className="text-xs text-fg-2">Building<input className="input-sm block w-40" value={building} onChange={(e) => setBuilding(e.target.value)} /></label>
        <label className="text-xs text-fg-2">Typical of<input className="input-sm block w-20 text-right" value={count} onChange={(e) => setCount(e.target.value)} /></label>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-xs text-fg-2">
        <span className="font-semibold">D-Tools location</span>
        <label className="flex items-center gap-1"><input type="radio" checked={mode === 'existing'} onChange={() => setMode('existing')} /> Existing</label>
        <label className="flex items-center gap-1"><input type="radio" checked={mode === 'new'} onChange={() => setMode('new')} /> New path</label>
      </div>
      {mode === 'existing' ? (
        <select className="input-sm w-[480px]" value={existing} onChange={(e) => setExisting(e.target.value)}>
          <option value="">Pick a D-Tools location…</option>
          {all.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
      ) : (
        <div className="flex flex-wrap items-center gap-1">
          {path.map((p, i) => (
            <Fragment key={i}>
              {i > 0 && <span className="text-fg-3">{SEGMENT_SEP}</span>}
              <input className="input-sm w-40" value={p} placeholder={i === 0 ? 'Base location' : `Sublocation ${i}`}
                onChange={(e) => setPath((cur) => cur.map((x, j) => (j === i ? e.target.value : x)))} />
            </Fragment>
          ))}
          {path.length < 6 && <button className="text-xs text-accent hover:underline ml-1" onClick={() => setPath((cur) => [...cur, ''])}>+ level</button>}
        </div>
      )}
      <div className="flex items-center gap-2">
        <button className="btn-primary text-xs py-1.5 px-3 disabled:opacity-50" disabled={!ok} onClick={save}><Plus size={12} /> Add</button>
        <button className="btn-secondary text-xs py-1.5 px-3" onClick={onDone}>Cancel</button>
        {target && <span className="text-[11px] text-fg-3">Pushes land in: {target}</span>}
      </div>
    </div>
  );
}
