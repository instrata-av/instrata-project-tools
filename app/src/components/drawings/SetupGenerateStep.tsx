// Setup wizard, step 4: Verify / Generate (spec §7.0). One block per location:
// rooms to create, references with the quantity they'll be placed with next to
// D-Tools, misc groups, and D-Tools lines there that aren't references. Generate
// writes rooms, placements and misc groups (only adds; never deletes) and moves
// the set out of setup.
import { useMemo, useState } from 'react';
import { Loader2, Sparkles, AlertTriangle } from 'lucide-react';
import { dwInsert, type LineMarkRow, type Placement, type Ref, type Room } from '../../lib/drawings';
import { fmtQty, type ScrubResult } from '../../lib/drawingScrub';
import { useDrawings } from './useDrawingSet';
import { buildPlan, miscKey } from './setupPlan';

const up = (s: string | null | undefined) => String(s ?? '').trim().toUpperCase();

export function SetupGenerateStep({ preview, loading, onGenerated }: { preview: ScrubResult | null; loading: boolean; onGenerated: () => void }) {
  const { data, perms, set, patchSet, reload, run } = useDrawings();
  const ro = !perms.canEdit;
  const [busy, setBusy] = useState(false);
  const plan = useMemo(() => buildPlan(data, preview, set.setup), [data, preview, set.setup]);
  const roomsNew = plan.locations.reduce((s, l) => s + l.roomsNew.length, 0);
  const placementsNew = plan.locations.reduce((s, l) => s + l.placements.length, 0);
  const miscNew = plan.locations.reduce((s, l) => s + l.misc.length, 0);

  const generate = () => run(async () => {
    setBusy(true);
    try {
      // Rooms.
      let order = Math.max(0, ...data.rooms.map((r) => r.sortOrder));
      const rooms = plan.locations.flatMap((l) => l.roomsNew.map((r) => ({
        setId: set.id, typicalId: l.typical.id, building: l.typical.building, roomNumber: r.roomNumber, roomName: r.roomName,
        dtoolsLocation: l.typical.dtoolsLocation, sortOrder: (order += 10),
      })));
      if (rooms.length) await dwInsert<Room>('dw_rooms', rooms);
      // Placements (exact shares allowed: 16 across a typical of 26).
      const pls = plan.locations.flatMap((l) => l.placements.filter((p) => p.perRoom > 0).map((p) => ({
        refId: p.ref.id, typicalId: l.typical.id, roomId: null, count: p.perRoom,
      })));
      if (pls.length) await dwInsert<Placement>('dw_placements', pls);
      // Misc groups.
      let refOrder = Math.max(0, ...data.refs.map((r) => r.sortOrder));
      for (const l of plan.locations) {
        for (const a of l.misc) {
          const [ref] = await dwInsert<Ref>('dw_refs', {
            setId: set.id, kind: 'misc', tag: null, description: `Misc · ${l.typical.name}`,
            allocLocation: a.location, allocKey: a.key, allocQty: a.qty, allocAmount: a.amount, sortOrder: (refOrder += 10),
          });
          await dwInsert<Placement>('dw_placements', { refId: ref.id, typicalId: l.typical.id, roomId: null, count: 1 });
        }
      }
      // Misc ✗: kept out in that location only.
      const marks = plan.miscExcluded.filter((a) => !data.marks.some((m) => up(m.location) === up(a.location) &&
        up(m.manufacturer) === up(a.manufacturer) && up(m.model) === up(a.model)));
      if (marks.length) {
        await dwInsert<LineMarkRow>('dw_dtools_line_marks', marks.map((a) => ({
          setId: set.id, manufacturer: a.manufacturer, model: a.model, mark: 'not_drawn_keep', note: 'Misc not itemized (setup)', location: a.location,
        })));
      }
      await patchSet({ status: set.status === 'setup' ? 'in_progress' : set.status, generatedAt: new Date().toISOString(), setup: { ...(set.setup ?? {}), step: 1 } });
      await reload();
      onGenerated();
    } finally { setBusy(false); }
  });

  if (!preview && loading) return <div className="flex items-center gap-2 text-sm text-fg-2 py-6"><Loader2 size={14} className="animate-spin" /> Reading D-Tools…</div>;

  return (
    <div className="space-y-4">
      <div className="bg-surface-2 border border-border rounded-xl shadow-sm px-4 py-3 flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-[280px]">
          <h3 className="text-sm font-semibold text-accent m-0">Step 4 · Verify / Generate</h3>
          <p className="text-xs text-fg-3 m-0 mt-0.5">Check each location against D-Tools. Generate adds {roomsNew} room{roomsNew === 1 ? '' : 's'}, {placementsNew} placement{placementsNew === 1 ? '' : 's'} and {miscNew} misc group{miscNew === 1 ? '' : 's'}, then opens the log. It never deletes anything.</p>
        </div>
        {!ro && <button className="btn-primary text-sm disabled:opacity-50" disabled={busy || loading || !preview} onClick={generate}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} Generate
        </button>}
      </div>

      {(plan.unmapped.length > 0 || plan.shared.length > 0) && (
        <div className="rounded-lg bg-status-warn-bg text-status-warn-fg text-xs px-3 py-2 flex gap-2">
          <AlertTriangle size={14} className="shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            {plan.unmapped.map((u, i) => <div key={`u${i}`}>{u.ref.tag}: {fmtQty(u.qty)} in {u.location}, which has no location here. It stays unplaced.</div>)}
            {plan.shared.map((s, i) => <div key={`s${i}`}>{s.ref.tag} shares its product with {s.with}, so only {s.with} is placed. Place {s.ref.tag} in the log.</div>)}
          </div>
        </div>
      )}

      {plan.locations.map((l) => {
        const t = l.typical;
        const n = t.roomCount ?? 1;
        const empty = !l.placements.length && !l.misc.length && !l.notReferenced.length;
        return (
          <div key={t.id} className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-2.5 border-b border-border bg-surface">
              <span className="text-sm font-semibold text-accent">{t.code} · {t.name}</span>
              {t.building && <span className="text-xs text-fg-2">{t.building}</span>}
              <span className="text-xs text-fg-2">Typical of {n}</span>
              <span className="text-xs text-fg-3">D-Tools: {t.dtoolsLocation ?? '—'}{t.dtoolsIsNew ? ' (new)' : ''}</span>
              <span className="text-xs text-fg-2 ml-auto">
                {l.roomsNew.length
                  ? `Rooms to add: ${l.roomsNew.map((r) => r.roomNumber ?? r.roomName).join(', ')}`
                  : `${l.roomsExisting} room${l.roomsExisting === 1 ? '' : 's'} already`}
              </span>
            </div>
            {empty ? <p className="text-xs text-fg-3 px-4 py-2 m-0">Nothing to place here.</p> : (
              <table className="w-full text-sm">
                <tbody>
                  {l.placements.map((p, i) => (
                    <tr key={`p${i}`} className="border-b border-border-soft">
                      <td className="px-4 py-1.5 w-24 font-semibold">{p.ref.tag}</td>
                      <td className="px-3 py-1.5 text-[13px]">{p.item.manufacturer} {p.item.model}{p.item.isOfe && <span className="ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded bg-status-neutral-bg text-status-neutral-fg">OFE</span>}</td>
                      <td className={`px-3 py-1.5 w-56 text-right tabular-nums ${Number.isInteger(p.perRoom) ? '' : 'text-status-warn-fg'}`}
                        title={Number.isInteger(p.perRoom) ? '' : 'D-Tools quantity doesn\'t divide evenly across the rooms: placed as an exact share, adjust per room in the log'}>
                        {n === 1 ? fmtQty(p.perRoom)
                          : Number.isInteger(p.perRoom) ? `${fmtQty(p.perRoom)} per room × ${n} = ${fmtQty(p.dtoolsQty)}`
                          : `${fmtQty(p.dtoolsQty)} across ${n} rooms (uneven)`}
                      </td>
                      <td className="px-3 py-1.5 w-28 text-right tabular-nums text-fg-2">D-Tools {fmtQty(p.dtoolsQty)}</td>
                    </tr>
                  ))}
                  {l.misc.map((a) => (
                    <tr key={miscKey(a)} className="border-b border-border-soft">
                      <td className="px-4 py-1.5 w-24 font-semibold text-fg-2">Misc</td>
                      <td className="px-3 py-1.5 text-[13px]">{a.manufacturer} {a.model}</td>
                      <td className="px-3 py-1.5 w-56 text-right text-xs text-fg-2">misc group</td>
                      <td className="px-3 py-1.5 w-28 text-right tabular-nums text-fg-2">${a.amount.toFixed(2)}</td>
                    </tr>
                  ))}
                  {l.notReferenced.map(({ line, qty }, i) => (
                    <tr key={`n${i}`} className="border-b border-border-soft text-fg-3">
                      <td className="px-4 py-1.5 w-24 text-[11px] italic">no ref</td>
                      <td className="px-3 py-1.5 text-[13px]">{line.manufacturer} {line.model}</td>
                      <td className="px-3 py-1.5 w-56 text-right text-xs">not referenced yet</td>
                      <td className="px-3 py-1.5 w-28 text-right tabular-nums">D-Tools {fmtQty(qty)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        );
      })}
      {plan.locations.length === 0 && <p className="text-sm text-fg-3">No locations yet. Go back to step 1.</p>}
    </div>
  );
}
