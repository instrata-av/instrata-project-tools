// Travel tab (spec §7): a calculator for travel blocks (a crew trip, a
// programmer visit…). Lodging and M&IE come from GSA by the site's ZIP and the
// trip's month (gsa-perdiem function, cached), or are typed when GSA isn't
// available; mileage, airfare and rental car rates come from Settings. Each
// block writes its Hotel / Per Diem / Airfare / Rental Car / Mileage / Travel
// Hours lines into Technical Services, priced at the travel margin.
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Car, CloudDownload, Loader2, Plane, Plus, Trash2 } from 'lucide-react';
import {
  estDelete, estInsert, estUpdate, fetchTravelRates, lookupGsaPerDiem, saveTravelLines,
  type EstItem, type EstTravel, type GsaInfo,
} from '../../lib/estimating/data';
import { computeTravelLines, defaultTravelInputs, fiscalYear, travelTrigger, type TravelInputs, type TravelRates } from '../../lib/estimating/travel';
import { money } from '../../lib/estimating/format';
import { roomMultiplier } from '../../lib/estimating/calc';
import { NumCell, TextCell } from './shared';
import { useEstimate } from './useEstimate';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function TravelTab() {
  const { estimate, data, setData, result, canEdit, setError, patchEstimate } = useEstimate();
  const ro = !canEdit;
  const [rates, setRates] = useState<TravelRates | null>(null);
  useEffect(() => { fetchTravelRates(estimate).then(setRates).catch((e) => setError(e instanceof Error ? e.message : String(e))); }, [estimate, setError]);
  const ts = data.locations.find((l) => l.kind === 'technical_services');
  const siteZip = (estimate.siteAddress?.zip ?? '').slice(0, 5);

  // Programming anywhere (location rows or item labor) triggers the travel check (D-14).
  const programmingHours = useMemo(() => {
    const byId = new Map(data.locations.map((l) => [l.id, l]));
    const rows = data.items.filter((i) => i.role === 'location_labor' && i.laborType === 'Programming')
      .reduce((s, i) => s + i.qty * roomMultiplier(i.locationId, byId), 0);
    const items = new Map(data.items.map((i) => [i.id, i]));
    const lab = data.labor.filter((l) => l.laborType === 'Programming')
      .reduce((s, l) => s + l.hoursPerUnit * (items.get(l.itemId)?.qty ?? 0), 0);
    return rows + lab;
  }, [data]);
  const trigger = travelTrigger(estimate.branchMiles, programmingHours);

  const addBlock = async () => {
    try {
      const inputs = defaultTravelInputs(siteZip);
      if (estimate.branchMiles) inputs.milesOneWay = estimate.branchMiles;
      const [row] = await estInsert<EstTravel>('est_travel', {
        estimateId: estimate.id, label: `Trip ${data.travel.length + 1}`, inputs, sortOrder: data.travel.length,
      });
      setData((d) => ({ ...d, travel: [...d.travel, row] }));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <div className="space-y-4">
      <div className="bg-surface-2 border border-border rounded-xl px-4 py-3 flex flex-wrap items-center gap-x-6 gap-y-2">
        <label className="flex items-center gap-2 text-xs text-fg-2">
          Distance from {estimate.branch ? <b className="text-fg">{estimate.branch}</b> : 'the branch office'} to the site (one way)
          <div className="w-24"><NumCell value={estimate.branchMiles} disabled={ro} decimals={1} suffix="mi" onCommit={(v) => void patchEstimate({ branchMiles: v })} /></div>
        </label>
        <span className="text-[11px] text-fg-3">
          Rates: mileage ${rates?.mileageRate ?? '…'}/mi (GSA) · airfare East {money(rates?.airfareEast)} / West {money(rates?.airfareWest)} · rental car {money(rates?.rentalCarDay)}/day · margin {rates?.marginPct ?? '…'}% · Travel Hours {money(rates?.travelHours.price)}/h
        </span>
      </div>

      {trigger && (
        <div className={`flex items-start gap-2 rounded-lg border px-4 py-2.5 text-sm ${data.travel.length ? 'border-border bg-surface-2 text-fg-2' : 'border-amber-400 bg-amber-50 text-amber-900'}`}>
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <span><b>Travel likely required.</b> {trigger}{data.travel.length ? '' : ' No travel is quoted yet.'}</span>
        </div>
      )}

      {data.travel.map((t) => rates && ts && (
        <TravelBlock key={t.id} block={t} rates={rates} tsId={ts.id} ro={ro} />
      ))}

      {!ro && (
        <button className="btn-secondary text-sm" onClick={() => void addBlock()} disabled={!ts}>
          <Plus size={14} /> Add travel
        </button>
      )}
      {data.travel.length > 0 && (
        <div className="text-right text-xs text-fg-2 tabular-nums">
          Travel total {money(result.totals.travel.price)} · cost {money(result.totals.travel.cost)}
        </div>
      )}
    </div>
  );
}

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block" title={hint}>
      <span className="block text-[10px] uppercase tracking-wide text-fg-3 mb-0.5">{label}</span>
      {children}
    </label>
  );
}

function TravelBlock({ block, rates, tsId, ro }: { block: EstTravel; rates: TravelRates; tsId: string; ro: boolean }) {
  const { estimate, data, setData, result, setError } = useEstimate();
  const [inputs, setInputs] = useState<TravelInputs>(block.inputs);
  const [gsa, setGsa] = useState<GsaInfo | null>(block.gsa);
  const [looking, setLooking] = useState(false);
  const [saving, setSaving] = useState(false);
  const lines = useMemo(() => computeTravelLines(inputs, rates), [inputs, rates]);
  const saved = data.items.filter((i) => i.travelRef === block.id);
  const fy = fiscalYear(inputs.month, inputs.year);

  // Save inputs and regenerate the lines a moment after a change.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (ro) return;
    const t = setTimeout(async () => {
      setSaving(true);
      try {
        const [row, items] = await Promise.all([
          estUpdate<EstTravel>('est_travel', block.id, { inputs, gsa }),
          saveTravelLines(estimate.id, tsId, block.id, lines, 100 + block.sortOrder * 10),
        ]);
        setData((d) => ({
          ...d,
          travel: d.travel.map((x) => (x.id === row.id ? row : x)),
          items: [...d.items.filter((i) => i.travelRef !== block.id), ...items],
        }));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setSaving(false);
      }
    }, 700);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputs, gsa]);

  const set = <K extends keyof TravelInputs>(k: K, v: TravelInputs[K]) => setInputs((i) => ({ ...i, [k]: v }));
  const setNum = (k: keyof TravelInputs) => (v: number | null) => set(k, (v ?? 0) as never);

  const applyGsa = (g: GsaInfo, month = inputs.month) => {
    setGsa(g);
    setInputs((i) => ({ ...i, lodging: g.lodging[String(month)] ?? i.lodging, mie: g.mie, ratesSource: 'gsa' }));
  };
  const lookup = async () => {
    if (!/^\d{5}$/.test(inputs.zip)) { setError('Enter a 5-digit ZIP for the GSA lookup.'); return; }
    setLooking(true);
    try { applyGsa(await lookupGsaPerDiem(inputs.zip, fy)); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setLooking(false); }
  };
  // Changing the month re-picks the lodging rate from the GSA months already fetched (same fiscal year).
  const setMonth = (month: number, year = inputs.year) => {
    setInputs((i) => {
      const next = { ...i, month, year };
      if (gsa && i.ratesSource === 'gsa' && gsa.fiscalYear === fiscalYear(month, year) && gsa.lodging[String(month)] !== undefined) next.lodging = gsa.lodging[String(month)];
      return next;
    });
  };
  const stale = gsa && inputs.ratesSource === 'gsa' && (gsa.zip !== inputs.zip || gsa.fiscalYear !== fy);
  const blockTotal = saved.reduce((s, i) => ({ cost: s.cost + (result.items.get(i.id)?.ext.cost ?? 0), price: s.price + (result.items.get(i.id)?.ext.price ?? 0) }), { cost: 0, price: 0 });

  return (
    <div className="bg-surface-2 border border-border rounded-xl overflow-hidden">
      <div className="px-4 py-2 border-b border-border bg-surface flex items-center gap-3">
        <div className="w-56"><TextCell value={block.label} disabled={ro} onCommit={(v) => void estUpdate<EstTravel>('est_travel', block.id, { label: v.trim() || 'Travel' })
          .then((row) => setData((d) => ({ ...d, travel: d.travel.map((x) => (x.id === row.id ? row : x)) })))
          .catch((e) => setError(e instanceof Error ? e.message : String(e)))} /></div>
        <div className="flex rounded-lg border border-border overflow-hidden text-xs">
          {(['drive', 'fly'] as const).map((m) => (
            <button key={m} disabled={ro} onClick={() => set('mode', m)}
              className={`px-3 py-1 flex items-center gap-1 ${inputs.mode === m ? 'bg-accent text-white' : 'text-fg-2 hover:bg-surface'}`}>
              {m === 'drive' ? <Car size={12} /> : <Plane size={12} />} {m === 'drive' ? 'Drive' : 'Fly'}
            </button>
          ))}
        </div>
        {saving && <Loader2 size={13} className="animate-spin text-fg-3" />}
        <span className="ml-auto text-xs text-fg-2 tabular-nums">{money(blockTotal.price)} · cost {money(blockTotal.cost)}</span>
        {!ro && <button className="text-fg-3 hover:text-status-danger-fg" title="Delete this travel" onClick={() => void removeBlock()}><Trash2 size={13} /></button>}
      </div>

      <div className="p-4 grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-3 text-xs">
        <Field label="People"><NumCell value={inputs.people} decimals={0} disabled={ro} onCommit={setNum('people')} /></Field>
        <Field label="Trips"><NumCell value={inputs.trips} decimals={0} disabled={ro} onCommit={setNum('trips')} /></Field>
        <Field label="Nights / trip"><NumCell value={inputs.nightsPerTrip} decimals={0} disabled={ro}
          onCommit={(v) => setInputs((i) => ({ ...i, nightsPerTrip: v ?? 0, daysPerTrip: i.daysPerTrip === i.nightsPerTrip + 1 ? (v ?? 0) + 1 : i.daysPerTrip }))} /></Field>
        <Field label="Days / trip" hint="Travel days for per diem (usually nights + 1)"><NumCell value={inputs.daysPerTrip} decimals={0} disabled={ro} onCommit={setNum('daysPerTrip')} /></Field>
        <Field label="Month">
          <div className="flex gap-1">
            <select className="input-sm w-full" value={inputs.month} disabled={ro} onChange={(e) => setMonth(Number(e.target.value))}>
              {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
            </select>
            <select className="input-sm w-full" value={inputs.year} disabled={ro} onChange={(e) => setMonth(inputs.month, Number(e.target.value))}>
              {[inputs.year - 1, inputs.year, inputs.year + 1, inputs.year + 2].map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
          </div>
        </Field>
        <Field label="Travel hours / person / trip" hint="Time on the road or in the air, there and back"><NumCell value={inputs.travelHoursPerTrip} disabled={ro} onCommit={setNum('travelHoursPerTrip')} /></Field>
        {inputs.mode === 'drive' ? (
          <>
            <Field label="Vehicles"><NumCell value={inputs.vehicles} decimals={0} disabled={ro} onCommit={setNum('vehicles')} /></Field>
            <Field label="Miles one way"><NumCell value={inputs.milesOneWay} decimals={1} disabled={ro} onCommit={setNum('milesOneWay')} /></Field>
          </>
        ) : (
          <>
            <Field label="Airfare">
              <div className="flex gap-1">
                <select className="input-sm w-full" value={inputs.fare} disabled={ro} onChange={(e) => set('fare', e.target.value as TravelInputs['fare'])}>
                  <option value="east">East {money(rates.airfareEast)}</option>
                  <option value="west">West {money(rates.airfareWest)}</option>
                  <option value="custom">Quoted fare</option>
                </select>
                {inputs.fare === 'custom' && <NumCell value={inputs.customFare} disabled={ro} onCommit={setNum('customFare')} />}
              </div>
            </Field>
            <Field label="Rental cars · days / trip">
              <div className="flex gap-1">
                <NumCell value={inputs.rentalCars} decimals={0} disabled={ro} onCommit={setNum('rentalCars')} />
                <NumCell value={inputs.rentalDays ?? inputs.daysPerTrip} decimals={0} disabled={ro} onCommit={(v) => set('rentalDays', v)} />
              </div>
            </Field>
          </>
        )}
      </div>

      <div className="px-4 pb-3 flex flex-wrap items-end gap-3 text-xs border-b border-border">
        <Field label="Destination ZIP">
          <input className="input-sm w-24" value={inputs.zip} disabled={ro} maxLength={5} onChange={(e) => set('zip', e.target.value.replace(/\D/g, ''))} />
        </Field>
        <button className="btn-secondary text-xs py-1.5 px-3" disabled={ro || looking} onClick={() => void lookup()}>
          {looking ? <Loader2 size={12} className="animate-spin" /> : <CloudDownload size={12} />} GSA rates for FY{fy}
        </button>
        <Field label="Lodging / night"><div className="w-28"><NumCell value={inputs.lodging} disabled={ro} onCommit={(v) => setInputs((i) => ({ ...i, lodging: v ?? 0, ratesSource: 'manual' }))} /></div></Field>
        <Field label="M&IE / day"><div className="w-24"><NumCell value={inputs.mie} disabled={ro} onCommit={(v) => setInputs((i) => ({ ...i, mie: v ?? 0, ratesSource: 'manual' }))} /></div></Field>
        <label className="flex items-center gap-1.5 text-fg-2 pb-1.5">
          <input type="checkbox" className="accent-orange" checked={inputs.firstLastDay75} disabled={ro} onChange={(e) => set('firstLastDay75', e.target.checked)} />
          First and last day at 75% (GSA rule)
        </label>
        <span className="pb-1.5 text-[11px] text-fg-3">
          {inputs.ratesSource === 'gsa' && gsa
            ? `GSA ${gsa.city ?? ''}${gsa.state ? `, ${gsa.state}` : ''}${gsa.standardRate ? ' (standard rate)' : ''}, FY${gsa.fiscalYear}, ${MONTHS[inputs.month - 1]} lodging. Excludes hotel taxes.`
            : 'Rates typed by hand.'}
          {stale && <span className="text-amber-700"> ZIP or fiscal year changed: look the rates up again.</span>}
        </span>
      </div>

      <table className="w-full text-xs">
        <thead className="text-[10px] uppercase tracking-wide text-fg-3">
          <tr><th className="text-left px-4 py-1.5 w-28">Line</th><th className="text-left px-2 py-1.5">How it's figured</th>
            <th className="text-right px-2 py-1.5 w-20">Qty</th><th className="text-right px-2 py-1.5 w-24">Unit cost</th>
            <th className="text-right px-2 py-1.5 w-24">Unit price</th><th className="text-right px-4 py-1.5 w-28">Price</th></tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.model} className="border-t border-border/60">
              <td className="px-4 py-1 font-medium text-fg">{l.model}</td>
              <td className="px-2 py-1 text-fg-2">{l.description}</td>
              <td className="px-2 py-1 text-right tabular-nums">{+l.qty.toFixed(2)}</td>
              <td className="px-2 py-1 text-right tabular-nums">{money(l.unitCost)}</td>
              <td className="px-2 py-1 text-right tabular-nums">{money(l.unitPrice)}</td>
              <td className="px-4 py-1 text-right tabular-nums text-fg">{money(l.qty * l.unitPrice)}</td>
            </tr>
          ))}
          {lines.length === 0 && <tr><td colSpan={6} className="px-4 py-2 text-fg-3">Nothing to price yet: set people, trips, nights and rates.</td></tr>}
        </tbody>
      </table>
    </div>
  );

  async function removeBlock() {
    if (!window.confirm(`Delete "${block.label}" and its travel lines?`)) return;
    try {
      await estDelete('est_travel', block.id);
      setData((d) => ({ ...d, travel: d.travel.filter((x) => x.id !== block.id), items: d.items.filter((i: EstItem) => i.travelRef !== block.id) }));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
}
