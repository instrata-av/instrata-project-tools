/**
 * Auto-Review → Labor. Shown under the line list when the labor check is on
 * (review_config labor_check_enabled). Product-line install notes already sit
 * on their lines above; this section covers everything else:
 *   • project rows: Engineering / Mobilization / Training / Travel, and the NPL
 *     each labor type carries (reported, never flagged)
 *   • findings with no line to sit on (a missing row, a missing MHCC line, …)
 *   • a per-room table: Bench, Cabling, Commissioning, Programming quoted vs.
 *     expected, and MHCC as a % of room material
 *   • products the check couldn't place, with a class picker
 * Product Spec/auto-review-labor-spec.md.
 */
import { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, HardHat, Info } from 'lucide-react';
import type { LaborResult, LaborRoomSummary, LaborRowResult } from '../lib/dtools/reviewNotes';
import { LaborClassPicker } from './LaborClassPicker';

const hrs = (n: number | null | undefined) => (typeof n === 'number' ? String(Math.round(n * 100) / 100) : '—');
/** JSON turns Infinity into null, so an open-ended range arrives with max null. */
const range = (r: { min: number; max: number | null } | null | undefined) =>
  !r ? '—' : r.max === null || r.max === Infinity ? `${hrs(r.min)}+` : r.min === r.max ? hrs(r.min) : `${hrs(r.min)}–${hrs(r.max)}`;
const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
/** Cabling is a floor (field-terminated runs aren't visible): "12+", or "—" when nothing is countable. */
const cablingFloor = (r: { min: number } | null) => (!r || r.min <= 0 ? '—' : `${hrs(r.min)}+`);

const ROOM_TYPES = ['bench', 'cabling', 'commissioning', 'programming'] as const;
const TYPE_LABEL: Record<string, string> = {
  bench: 'Bench', cabling: 'Cabling', commissioning: 'Commissioning', programming: 'Programming',
  engineering: 'Engineering', mobilization: 'Mobilization', training: 'Training', travel: 'Travel',
};

export function AutoReviewLaborSection({
  labor, isAdmin, onChanged,
}: {
  labor: LaborResult;
  isAdmin: boolean;
  onChanged: () => void | Promise<void>;
}) {
  const [roomsOpen, setRoomsOpen] = useState(false);
  const notedRows = labor.laborRows.filter((r) => r.note);
  const noteFor = (room: string, type: string): LaborRowResult | undefined =>
    notedRows.find((r) => r.room === room && r.type === type);
  const p = labor.project;
  const stats = labor.classify?.stats;

  return (
    <div className="border-t border-border p-5">
      <div className="flex items-center gap-3 flex-wrap">
        <h3 className="text-sm font-semibold text-text-primary flex items-center gap-1.5">
          <HardHat size={15} className="text-accent" /> Labor
        </h3>
        <span className="text-xs text-text-secondary">
          Raw hours (before NPL) against the D-Tools Quoting Guide 1/14/26. Install notes are on the product lines above.
        </span>
      </div>

      {/* Classifier problems */}
      {(labor.classify?.errors ?? []).map((e) => (
        <div key={e} className="mt-3 flex items-center gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          <AlertTriangle size={13} /> {e}
        </div>
      ))}

      {/* Project rows + NPL */}
      {p && (
        <div className="mt-3 grid gap-3 md:grid-cols-[2fr_1fr]">
          <div className="rounded-lg border border-border overflow-hidden">
            <table className="w-full text-xs">
              <thead className="bg-surface text-text-secondary">
                <tr>
                  <th className="text-left font-medium px-3 py-1.5">Project labor</th>
                  <th className="text-right font-medium px-3 py-1.5">Quoted</th>
                  <th className="text-right font-medium px-3 py-1.5">Expected</th>
                  <th className="text-left font-medium px-3 py-1.5">Note</th>
                </tr>
              </thead>
              <tbody>
                {(['engineering', 'mobilization', 'training', 'travel'] as const).map((t) => {
                  const row = notedRows.find((r) => r.type === t);
                  const page = labor.page.find((f) => f.room === null && f.rule.startsWith(t.toUpperCase()));
                  const eng = p.expected.engineering;
                  const exp = t === 'engineering' ? (eng.guide !== undefined ? `${eng.guide} (${range(eng)} ok)` : range(eng))
                    : t === 'training' ? range(p.expected.training) : '—';
                  return (
                    <tr key={t} className="border-t border-border">
                      <td className="px-3 py-1.5 font-medium text-text-primary">{TYPE_LABEL[t]}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{p.quoted[t] === null ? 'none' : hrs(p.quoted[t])}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums text-text-secondary">{exp}</td>
                      <td className="px-3 py-1.5 text-amber-800">{(row?.note ?? page?.text ?? '').replace(/^Labor:\s*/, '')}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="px-3 py-1.5 text-[11px] text-text-secondary border-t border-border bg-surface">
              Project value {money(p.value)} (equipment + install){p.region ? ` · ${p.region} region` : ''} · {p.roomTypes.length} room type{p.roomTypes.length === 1 ? '' : 's'} for training
            </div>
          </div>
          <div className="rounded-lg border border-border p-3 text-xs">
            <div className="font-medium text-text-primary mb-1.5 flex items-center gap-1">
              NPL by labor type
              <span title="Non-productive labor multiplier, worked out from each line's hours. Reported only: a raised NPL is a deliberate call."><Info size={12} className="text-text-secondary" /></span>
            </div>
            {labor.npl.length === 0 ? <div className="text-text-secondary">No product labor.</div> : (
              <ul className="space-y-1">
                {labor.npl.map((n) => (
                  <li key={n.laborType} className="flex items-center justify-between gap-2">
                    <span>{n.laborType} <span className="text-text-secondary">({n.lines} lines)</span></span>
                    <span className={`tabular-nums font-medium ${n.raised ? 'text-orange' : 'text-text-primary'}`}>
                      {n.factor ?? '—'}{n.raised ? ' raised' : ''}{n.inconsistent.length ? ` · ${n.inconsistent.length} differ` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {stats && (
              <div className="mt-2 pt-2 border-t border-border text-text-secondary">
                {stats.products} products: {stats.known} known, {stats.byAi + stats.byRule} newly classified{stats.unknown ? `, ${stats.unknown} unknown` : ''}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Findings with no line to note */}
      {labor.page.filter((f) => f.room !== null || !/^(ENGINEERING|MOBILIZATION|TRAINING|TRAVEL)/.test(f.rule)).length > 0 && (
        <div className="mt-4">
          <div className="text-xs font-semibold text-text-primary mb-1.5">Findings with no D-Tools line to note</div>
          <ul className="space-y-1.5">
            {labor.page
              .filter((f) => f.room !== null || !/^(ENGINEERING|MOBILIZATION|TRAINING|TRAVEL)/.test(f.rule))
              .map((f, i) => (
                <li key={i} className="text-xs rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-amber-900">
                  <span className="font-medium">{f.room ?? 'Whole project'}:</span> {f.text}
                </li>
              ))}
          </ul>
        </div>
      )}

      {/* Labor-row notes going to D-Tools */}
      {notedRows.filter((r) => !['engineering', 'mobilization', 'training', 'travel'].includes(r.type)).length > 0 && (
        <div className="mt-4">
          <div className="text-xs font-semibold text-text-primary mb-1.5">Notes on room labor rows</div>
          <ul className="space-y-1.5">
            {notedRows.filter((r) => !['engineering', 'mobilization', 'training', 'travel'].includes(r.type)).map((r) => (
              <li key={r.siItemId} className="text-xs rounded border border-border px-2.5 py-1.5">
                <span className="text-text-secondary">{r.room} · {r.model}:</span> {r.note?.replace(/^Labor:\s*/, '')}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Rooms */}
      {labor.rooms.length > 0 && (
        <div className="mt-4">
          <button onClick={() => setRoomsOpen((o) => !o)} className="text-xs font-semibold text-text-primary flex items-center gap-1 hover:text-accent">
            {roomsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Room by room ({labor.rooms.length})
          </button>
          {roomsOpen && (
            <div className="mt-2 overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-xs">
                <thead className="bg-surface text-text-secondary">
                  <tr>
                    <th className="text-left font-medium px-3 py-1.5">Room</th>
                    {ROOM_TYPES.map((t) => <th key={t} className="text-right font-medium px-3 py-1.5">{TYPE_LABEL[t]}</th>)}
                    <th className="text-right font-medium px-3 py-1.5">MHCC</th>
                  </tr>
                </thead>
                <tbody>
                  {labor.rooms.map((r) => <RoomRow key={r.locationId} room={r} noteFor={noteFor} />)}
                </tbody>
              </table>
              <div className="px-3 py-1.5 text-[11px] text-text-secondary border-t border-border bg-surface">
                Each cell is quoted / expected hours. Cabling shows the countable minimum; field-terminated runs add 2 each.
                Head-end rooms (core, MDF, rack with DSP) aren't flagged for high hours.
              </div>
            </div>
          )}
        </div>
      )}

      {/* Products the check couldn't place */}
      {labor.notChecked.length > 0 && (
        <div className="mt-4">
          <div className="text-xs font-semibold text-text-primary mb-1.5">Labor not checked ({labor.notChecked.length})</div>
          <ul className="space-y-1.5">
            {labor.notChecked.map((n) => (
              <li key={n.key} className="text-xs flex items-center gap-2 flex-wrap rounded border border-border px-2.5 py-1.5">
                <span className="font-medium text-text-primary">{n.manufacturer} {n.model}</span>
                <span className="text-text-secondary">{n.reason}{n.lines > 1 ? ` · ${n.lines} lines` : ''}</span>
                {isAdmin && <span className="ml-auto"><LaborClassPicker manufacturer={n.manufacturer} model={n.model} onSaved={onChanged} compact /></span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function RoomRow({ room, noteFor }: { room: LaborRoomSummary; noteFor: (room: string, type: string) => LaborRowResult | undefined }) {
  return (
    <tr className="border-t border-border">
      <td className="px-3 py-1.5">
        <span className="text-text-primary">{room.room}</span>
        <span className="text-text-secondary">
          {room.headEnd ? ' · head-end' : ''}{room.conferencing ? ' · conferencing' : ''}
        </span>
      </td>
      {ROOM_TYPES.map((t) => {
        const note = noteFor(room.room, t);
        return (
          <td key={t} className={`px-3 py-1.5 text-right tabular-nums ${note ? 'text-amber-700 font-medium' : ''}`} title={note?.note ?? ''}>
            {room.quoted[t] === null ? <span className="text-text-secondary">none</span> : hrs(room.quoted[t])}
            <span className="text-text-secondary"> / {t === 'cabling' ? cablingFloor(room.expected.cabling) : range(room.expected[t])}</span>
          </td>
        );
      })}
      <td className="px-3 py-1.5 text-right tabular-nums">
        {room.mhcc ? `${room.mhcc.pct === null ? '—' : `${room.mhcc.pct.toFixed(1)}%`} · ${hrs(room.mhcc.hours)}h` : <span className="text-text-secondary">—</span>}
      </td>
    </tr>
  );
}
