// Rooms & Typicals (spec §7.2): the typicals (system types) and the room
// schedule (building, room, typical, plan / RCP / schematic refs, D-Tools
// location). Seed rooms from the wiki or the synced D-Tools locations, or paste
// the room schedule from Excel. Room-by-room projects use "typical of 1".
import { useMemo, useState } from 'react';
import { Plus, ClipboardPaste, Trash2, Sprout, Layers } from 'lucide-react';
import { useStore } from '../../store';
import { supabase } from '../../lib/supabase';
import {
  dropHeader, formatSheetRef, natSort, parseDtoolsLocation, parseSheetRef, roomsByTypical, typicalCode,
  type Room, type RoomSheet, type RoomSheetRole, type Typical,
} from '../../lib/drawings';
import { useDrawings } from './useDrawingSet';
import { previewScrub } from '../../lib/drawingScrub';
import { PasteModal, SectionHeader, SelectCell, TextCell } from './cells';

const REF_ROLES: { role: RoomSheetRole; label: string }[] = [
  { role: 'plan', label: 'Plan' },
  { role: 'rcp', label: 'RCP' },
  { role: 'schematic', label: 'Schematic' },
];

/** Short code for a typical created from a name ("Medium Meeting Room w/ Floor Box" → "MMRWFB"). */
function codeFromName(name: string, taken: Set<string>): string {
  const base = (name.match(/[A-Za-z0-9]+/g) ?? ['T']).map((w) => w[0]).join('').toUpperCase().slice(0, 8) || 'T';
  let code = base;
  for (let i = 2; taken.has(code.toUpperCase()); i++) code = `${base}${i}`;
  taken.add(code.toUpperCase());
  return code;
}

export function RoomsTypicalsTab() {
  const { data, perms, insert, update, remove, set, projectId, setError, run, reload } = useDrawings();
  const ro = !perms.canEdit;
  const bom = useStore((s) => s.projectBoM);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const byTypical = useMemo(() => roomsByTypical(data.rooms), [data.rooms]);
  const typicals = useMemo(() => [...data.typicals].sort((a, b) => a.sortOrder - b.sortOrder || natSort(a.code, b.code)), [data.typicals]);
  const rooms = useMemo(() => [...data.rooms].sort((a, b) => a.sortOrder - b.sortOrder || natSort(a.roomNumber ?? '', b.roomNumber ?? '')), [data.rooms]);
  const sheetByNumber = useMemo(() => new Map(data.sheets.map((s) => [s.number.toUpperCase(), s])), [data.sheets]);
  const sheetById = useMemo(() => new Map(data.sheets.map((s) => [s.id, s])), [data.sheets]);
  const dtoolsLocations = useMemo(() => {
    const locs = new Set<string>();
    for (const b of bom) if (b.projectId === projectId) for (const l of b.locations) if (l.room) locs.add(l.room);
    return [...locs].sort(natSort);
  }, [bom, projectId]);
  const typicalOptions = typicals.map((t) => ({ key: t.id, label: `${t.code}${t.name ? ` · ${t.name}` : ''}` }));

  const roomRefs = (roomId: string, role: RoomSheetRole) =>
    data.roomSheets.filter((rs) => rs.roomId === roomId && rs.role === role)
      .map((rs) => formatSheetRef(rs.detailNumber, sheetById.get(rs.sheetId)?.number ?? '?')).join(', ');

  /** Replace a room's refs of one role from text like "01 - AV115, 02 - AV116". */
  const setRefs = async (roomId: string, role: RoomSheetRole, text: string) => {
    const parsed = text.split(',').map((t) => parseSheetRef(t)).filter((p): p is NonNullable<typeof p> => !!p);
    const missing = parsed.filter((p) => !sheetByNumber.has(p.sheetNumber.toUpperCase())).map((p) => p.sheetNumber);
    if (missing.length) { setError(`Sheet ${missing.join(', ')} isn't in this set's sheet list. Add it on Sheets & Revisions first.`); return; }
    const old = data.roomSheets.filter((rs) => rs.roomId === roomId && rs.role === role).map((rs) => rs.id);
    if (old.length) await remove('dw_room_sheets', old);
    if (parsed.length) {
      await insert<RoomSheet>('dw_room_sheets', parsed.map((p) => ({
        roomId, role, sheetId: sheetByNumber.get(p.sheetNumber.toUpperCase())!.id, detailNumber: p.detailNumber,
      })));
    }
  };

  const nextRoomOrder = () => (rooms.at(-1)?.sortOrder ?? 0) + 10;
  const addTypical = () => {
    const code = window.prompt('Typical code (as on the equipment schedule, e.g. MR2)')?.trim();
    if (!code) return;
    void insert<Typical>('dw_typicals', { setId: set.id, code, name: '', sortOrder: (typicals.at(-1)?.sortOrder ?? 0) + 10 });
  };
  const addRoom = () => insert<Room>('dw_rooms', { setId: set.id, roomName: 'New room', sortOrder: nextRoomOrder() });

  // ── Seeding ──
  const existingKeys = () => new Set(data.rooms.map((r) => `${(r.roomNumber ?? '').toUpperCase()}|${r.roomName.toUpperCase()}`));

  const seedFromWiki = () => run(async () => {
    setBusy(true);
    try {
      const { data: wr, error } = await supabase.from('wiki_rooms')
        .select('id, room_number, room_name, dtools_location, sort_order').eq('project_id', projectId).order('sort_order');
      if (error) throw new Error(`Wiki rooms: ${error.message}`);
      const have = existingKeys();
      const linked = new Set(data.rooms.map((r) => r.wikiRoomId).filter(Boolean));
      let order = nextRoomOrder();
      const rows = (wr ?? []).filter((w) => !linked.has(w.id) && !have.has(`${(w.room_number ?? '').toUpperCase()}|${String(w.room_name).toUpperCase()}`))
        .map((w) => ({ setId: set.id, roomNumber: w.room_number, roomName: w.room_name, dtoolsLocation: w.dtools_location, wikiRoomId: w.id, sortOrder: (order += 10) }));
      if (rows.length === 0) { setError('No new rooms to add from the wiki.'); return; }
      await insert<Room>('dw_rooms', rows);
    } finally { setBusy(false); }
  });

  /**
   * One typical per live D-Tools location: "Final Pack\\Medium Meeting Room (Typical of 5)"
   * → building Final Pack, name Medium Meeting Room, count 5, code FP-MMR. Locations
   * already mapped to a typical are skipped. No placeholder rooms are created.
   */
  const typicalsFromDtools = () => run(async () => {
    setBusy(true);
    try {
      // Only locations that hold product lines: D-Tools parent folders ("Final Pack")
      // and labor-only locations ("Labor and Services") don't become typicals.
      let locs: string[] = [];
      try {
        const r = await previewScrub(projectId, set.id);
        const withProducts = new Set<string>();
        for (const l of r.lines) if (l.category !== 'not_drawn_keep') for (const x of l.dtoolsLocations) withProducts.add(x);
        for (const a of r.miscAllocations ?? []) withProducts.add(a.location);
        locs = (r.dtoolsLocations ?? []).filter((l) => withProducts.has(l));
      } catch { locs = dtoolsLocations; }                  // offline fallback: the synced BoM's locations
      if (locs.length === 0) { setError('D-Tools returned no locations for this project.'); return; }
      const mapped = new Set(data.typicals.map((t) => (t.dtoolsLocation ?? '').trim().toUpperCase()).filter(Boolean));
      const taken = new Set(data.typicals.map((t) => t.code.toUpperCase()));
      let order = (typicals.at(-1)?.sortOrder ?? 0) + 10;
      const rows = locs.filter((l) => !mapped.has(l.trim().toUpperCase())).map((l) => {
        const p = parseDtoolsLocation(l);
        return {
          setId: set.id, code: typicalCode(p.building, p.name, taken), name: p.name, building: p.building,
          roomCount: p.count ?? 1, isSingle: (p.count ?? 1) === 1, dtoolsLocation: l.trim(), sortOrder: (order += 10),
        };
      });
      if (rows.length === 0) { setError('Every D-Tools location already has a typical.'); return; }
      await insert<Typical>('dw_typicals', rows);
    } finally { setBusy(false); }
  });

  /** Typical of 1: every room without a typical gets its own single typical. */
  const typicalOfOne = () => run(async () => {
    setBusy(true);
    try {
      const taken = new Set(data.typicals.map((t) => t.code.toUpperCase()));
      let order = (typicals.at(-1)?.sortOrder ?? 0) + 10;
      for (const r of rooms.filter((x) => !x.typicalId)) {
        let code = (r.roomNumber || r.roomName).trim().slice(0, 30) || 'ROOM';
        for (let i = 2; taken.has(code.toUpperCase()); i++) code = `${(r.roomNumber || r.roomName).trim().slice(0, 26)}-${i}`;
        taken.add(code.toUpperCase());
        const [t] = (await insert<Typical>('dw_typicals', { setId: set.id, code, name: r.roomName, isSingle: true, sortOrder: (order += 10) })) ?? [];
        if (t) await update<Room>('dw_rooms', r.id, { typicalId: t.id });
      }
    } finally { setBusy(false); }
  });

  /** Room schedule as on AV002: Building | Room number | Room name | System type | Plan | RCP | Schematic | Remarks. */
  const importSchedule = async (pasted: string[][]) => {
    const body = dropHeader(pasted, /room\s*(number|name)|building|system\s*type/i);
    const taken = new Set(data.typicals.map((t) => t.code.toUpperCase()));
    const typByKey = new Map<string, string>();
    for (const t of data.typicals) { typByKey.set(t.code.toUpperCase(), t.id); if (t.name) typByKey.set(t.name.toUpperCase(), t.id); }
    let tOrder = (typicals.at(-1)?.sortOrder ?? 0) + 10;
    let rOrder = nextRoomOrder();
    const missingSheets = new Set<string>();
    await run(async () => {
      for (const [building = '', roomNumber = '', roomName = '', systemType = '', plan = '', rcp = '', schematic = '', remarks = ''] of body) {
        if (!roomNumber && !roomName) continue;
        // "(4) Information Screen - Column Mounted": the count goes to remarks.
        const m = /^\((\d+)\)\s*(.*)$/.exec(systemType.trim());
        const typName = (m ? m[2] : systemType).trim();
        let typicalId: string | null = null;
        if (typName) {
          typicalId = typByKey.get(typName.toUpperCase()) ?? null;
          if (!typicalId) {
            const [t] = (await insert<Typical>('dw_typicals', { setId: set.id, code: codeFromName(typName, taken), name: typName, sortOrder: (tOrder += 10) })) ?? [];
            if (t) { typicalId = t.id; typByKey.set(typName.toUpperCase(), t.id); }
          }
        }
        const [room] = (await insert<Room>('dw_rooms', {
          setId: set.id, building: building || null, roomNumber: roomNumber || null, roomName: roomName || roomNumber,
          typicalId, remarks: [m ? `(${m[1]}) per system type` : '', remarks].filter(Boolean).join('; ') || null, sortOrder: (rOrder += 10),
        })) ?? [];
        if (!room) continue;
        const links: Record<string, unknown>[] = [];
        for (const [role, text] of [['plan', plan], ['rcp', rcp], ['schematic', schematic]] as const) {
          for (const part of text.split(',')) {
            const p = parseSheetRef(part);
            if (!p) continue;
            const sheet = sheetByNumber.get(p.sheetNumber.toUpperCase());
            if (!sheet) { missingSheets.add(p.sheetNumber); continue; }
            links.push({ roomId: room.id, role, sheetId: sheet.id, detailNumber: p.detailNumber });
          }
        }
        if (links.length) await insert<RoomSheet>('dw_room_sheets', links);
      }
    });
    await reload();
    if (missingSheets.size) setError(`Imported. These sheets aren't in the sheet list, so their room references were skipped: ${[...missingSheets].sort(natSort).join(', ')}.`);
  };

  return (
    <div className="space-y-5">
      {/* Typicals */}
      <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden">
        <SectionHeader title="Typicals" count={typicals.length}
          actions={!ro && <>
            <button className="btn-secondary text-xs py-1.5 px-3" onClick={typicalsFromDtools} disabled={busy}
              title="One typical per D-Tools location, with its Typical of N count"><Sprout size={12} /> Typicals from D-Tools</button>
            <button className="btn-secondary text-xs py-1.5 px-3" onClick={addTypical}><Plus size={12} /> Typical</button>
          </>}>
          <span className="text-xs text-fg-3">Define a system once, place it in many rooms. Room-by-room projects: one typical per room.</span>
        </SectionHeader>
        <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[1000px]">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wide text-fg-3 border-b border-border">
              <th className="px-3 py-2 w-32">Code</th><th className="px-3 py-2 w-32">Building</th><th className="px-3 py-2">Name</th>
              <th className="px-3 py-2 w-28 text-right" title="D-Tools &quot;Typical of N&quot;. Blank = the rooms assigned below.">Count</th>
              <th className="px-3 py-2 w-24 text-center">Typical of 1</th><th className="px-3 py-2 w-72">D-Tools location</th><th className="px-3 py-2">Notes</th><th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {typicals.map((t) => (
              <tr key={t.id} className="border-b border-border-soft">
                <td className="px-2 py-0.5"><TextCell value={t.code} readOnly={ro} className="font-semibold" onCommit={(v) => v.trim() && update<Typical>('dw_typicals', t.id, { code: v.trim() })} /></td>
                <td className="px-2 py-0.5"><TextCell value={t.building} readOnly={ro} onCommit={(v) => update<Typical>('dw_typicals', t.id, { building: v || null })} /></td>
                <td className="px-2 py-0.5"><TextCell value={t.name} readOnly={ro} placeholder="Medium Meeting Room w/ Wall Box" onCommit={(v) => update<Typical>('dw_typicals', t.id, { name: v })} /></td>
                <td className="px-2 py-0.5">
                  <div className="flex items-center justify-end gap-1">
                    <div className="w-14"><TextCell value={t.roomCount === null ? '' : String(t.roomCount)} readOnly={ro} align="right" placeholder="rooms"
                      onCommit={(v) => { const n = parseInt(v, 10); update<Typical>('dw_typicals', t.id, { roomCount: Number.isFinite(n) && n > 0 ? n : null }); }} /></div>
                    {(byTypical.get(t.id)?.length ?? 0) > 0 && t.roomCount !== (byTypical.get(t.id)?.length ?? 0) && (
                      <span className="text-[10px] text-fg-3 whitespace-nowrap" title="Rooms listed in the room schedule">{byTypical.get(t.id)!.length} listed</span>
                    )}
                    {t.roomCount === null && <span className="text-[10px] text-fg-3">= {byTypical.get(t.id)?.length ?? 0}</span>}
                  </div>
                </td>
                <td className="px-3 py-0.5 text-center"><input type="checkbox" checked={t.isSingle} disabled={ro} onChange={(e) => update<Typical>('dw_typicals', t.id, { isSingle: e.target.checked })} /></td>
                <td className="px-2 py-0.5"><TextCell value={t.dtoolsLocation} readOnly={ro} placeholder="Building\\Room (Typical of N)" onCommit={(v) => update<Typical>('dw_typicals', t.id, { dtoolsLocation: v.trim() || null })} /></td>
                <td className="px-2 py-0.5"><TextCell value={t.notes} readOnly={ro} onCommit={(v) => update<Typical>('dw_typicals', t.id, { notes: v || null })} /></td>
                <td className="pr-2">{!ro && <button className="text-fg-3 hover:text-status-danger-fg" title="Delete typical"
                  onClick={() => window.confirm(`Delete typical ${t.code}? Its placements are deleted and its rooms lose the typical.`) && remove('dw_typicals', t.id)}><Trash2 size={14} /></button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        {typicals.length === 0 && <p className="text-sm text-fg-3 px-4 py-3 m-0">No typicals yet. <strong>Typicals from D-Tools</strong> makes one per D-Tools location with its count.</p>}
      </div>

      {/* Room schedule */}
      <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden">
        <SectionHeader title="Room schedule" count={rooms.length}
          actions={!ro && <>
            <button className="btn-secondary text-xs py-1.5 px-3" onClick={() => setPasteOpen(true)}><ClipboardPaste size={12} /> Paste room schedule</button>
            <button className="btn-secondary text-xs py-1.5 px-3" onClick={seedFromWiki} disabled={busy} title="Add the project wiki's rooms"><Sprout size={12} /> From wiki</button>
            <button className="btn-secondary text-xs py-1.5 px-3" onClick={typicalOfOne} disabled={busy || !rooms.some((r) => !r.typicalId)} title="Give every room without a typical its own typical (room-by-room projects)"><Layers size={12} /> Typical of 1</button>
            <button className="btn-secondary text-xs py-1.5 px-3" onClick={addRoom}><Plus size={12} /> Room</button>
          </>} />
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[1100px]">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-fg-3 border-b border-border">
                <th className="px-3 py-2 w-32">Building</th><th className="px-3 py-2 w-28">Room #</th><th className="px-3 py-2">Room name</th>
                <th className="px-3 py-2 w-48">Typical</th>
                {REF_ROLES.map((r) => <th key={r.role} className="px-3 py-2 w-32">{r.label}</th>)}
                <th className="px-3 py-2 w-52">D-Tools location</th><th className="px-3 py-2">Remarks</th><th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {rooms.map((r) => (
                <tr key={r.id} className="border-b border-border-soft">
                  <td className="px-2 py-0.5"><TextCell value={r.building} readOnly={ro} onCommit={(v) => update<Room>('dw_rooms', r.id, { building: v || null })} /></td>
                  <td className="px-2 py-0.5"><TextCell value={r.roomNumber} readOnly={ro} onCommit={(v) => update<Room>('dw_rooms', r.id, { roomNumber: v || null })} /></td>
                  <td className="px-2 py-0.5"><TextCell value={r.roomName} readOnly={ro} onCommit={(v) => update<Room>('dw_rooms', r.id, { roomName: v })} /></td>
                  <td className="px-2 py-0.5"><SelectCell value={r.typicalId} options={typicalOptions} readOnly={ro} allowEmpty emptyLabel="— none —"
                    onChange={(v) => update<Room>('dw_rooms', r.id, { typicalId: v })} /></td>
                  {REF_ROLES.map((x) => (
                    <td key={x.role} className="px-2 py-0.5"><TextCell value={roomRefs(r.id, x.role)} readOnly={ro} placeholder="01 - AV115"
                      onCommit={(v) => setRefs(r.id, x.role, v)} /></td>
                  ))}
                  <td className="px-2 py-0.5">
                    {ro ? <div className="text-[13px] px-1.5 truncate">{r.dtoolsLocation ?? ''}</div> : (
                      <TextCell value={r.dtoolsLocation} onCommit={(v) => update<Room>('dw_rooms', r.id, { dtoolsLocation: v.trim() || null })}
                        placeholder="Building > Floor > Room" dataCell="dtloc" />
                    )}
                  </td>
                  <td className="px-2 py-0.5"><TextCell value={r.remarks} readOnly={ro} onCommit={(v) => update<Room>('dw_rooms', r.id, { remarks: v || null })} /></td>
                  <td className="pr-2">{!ro && <button className="text-fg-3 hover:text-status-danger-fg" title="Delete room"
                    onClick={() => window.confirm(`Delete room ${r.roomNumber ?? r.roomName}? Placements in this room go too.`) && remove('dw_rooms', r.id)}><Trash2 size={14} /></button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rooms.length === 0 && <p className="text-sm text-fg-3 px-4 py-3 m-0">No rooms yet. Paste the room schedule, or seed from the wiki or D-Tools.</p>}
        {rooms.length > 0 && (
          <p className="text-xs text-fg-3 px-4 py-2 m-0 border-t border-border-soft">
            {rooms.every((r) => r.dtoolsLocation)
              ? 'Every room has a D-Tools location, so the scrub also shows a per-location breakdown.'
              : 'The scrub compares project totals. Map every room to a D-Tools location to also get a per-location breakdown.'}
          </p>
        )}
      </div>

      <PasteModal open={pasteOpen} onClose={() => setPasteOpen(false)} title="Paste room schedule"
        columns={['Building', 'Room number', 'Room name', 'System type', 'Plan', 'RCP', 'Schematic', 'Remarks']}
        hint={<>Sheet references look like “01 - AV115”. A system type that isn't a typical yet is created as one (edit its code after). Add the sheets first so references link.</>}
        onImport={importSchedule} />
    </div>
  );
}
