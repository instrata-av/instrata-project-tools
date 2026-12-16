// New-estimate wizard (spec §2.2–2.4): Project information → Locations →
// Generate. Step 1 is prefilled from Salesforce, the project record and its
// D-Tools header (lib/estimating/prefill.ts); everything but the client
// contact is required. Step 2 seeds locations and can be skipped.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Cloud, Loader2, MapPin, RefreshCw, Sparkles } from 'lucide-react';
import { useStore } from '../../store';
import {
  addressComplete, emptyAddress, generateEstimate, lookupSalesforce,
  type Address, type Contact, type Estimate, type FieldSource, type Region, type SfLookup,
} from '../../lib/estimating/data';
import { buildPrefill, type HeaderField } from '../../lib/estimating/prefill';
import { assignToProject, fetchAssignableUsers, fetchRoleHolders, PRE_SALES_ENGINEER } from '../../lib/projectRoles';
import { LocationTree } from './LocationTree';
import { saveEstimate, useEstimate } from './useEstimate';

const STEPS = ['Project information', 'Locations'] as const;

const SOURCE_LABEL: Record<FieldSource, string> = { sf: 'Salesforce', project: 'Project', dtools: 'D-Tools', manual: 'Typed' };
const SOURCE_STYLE: Record<FieldSource, string> = {
  sf: 'bg-sky-100 text-sky-800', project: 'bg-slate-100 text-slate-700', dtools: 'bg-violet-100 text-violet-800', manual: 'bg-amber-100 text-amber-800',
};

function SourceChip({ source }: { source?: FieldSource }) {
  if (!source) return null;
  return <span className={`ml-2 text-[10px] font-semibold px-1.5 py-px rounded ${SOURCE_STYLE[source]}`}>{SOURCE_LABEL[source]}</span>;
}

function Field({ label, required, source, error, children }: { label: string; required?: boolean; source?: FieldSource; error?: boolean; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className={`flex items-center text-xs font-medium mb-1 ${error ? 'text-status-danger-fg' : 'text-fg-2'}`}>
        {label}{required && <span className="text-orange ml-0.5">*</span>}<SourceChip source={source} />
      </span>
      {children}
    </label>
  );
}

function AddressFields({ value, onChange, disabled }: { value: Address | null; onChange: (a: Address) => void; disabled: boolean }) {
  const a = value ?? emptyAddress();
  const set = (k: keyof Address) => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...a, [k]: e.target.value });
  return (
    <div className="grid grid-cols-6 gap-2">
      <input className="input col-span-6" placeholder="Street" value={a.street1} onChange={set('street1')} disabled={disabled} />
      <input className="input col-span-6" placeholder="Suite / floor (optional)" value={a.street2} onChange={set('street2')} disabled={disabled} />
      <input className="input col-span-3" placeholder="City" value={a.city} onChange={set('city')} disabled={disabled} />
      <input className="input col-span-1" placeholder="State" value={a.state} onChange={set('state')} disabled={disabled} maxLength={2} />
      <input className="input col-span-2" placeholder="ZIP" value={a.zip} onChange={set('zip')} disabled={disabled} />
    </div>
  );
}

interface Form {
  clientName: string; projectName: string; estimateNumber: string;
  salespersonName: string; salespersonEmail: string;
  presalesEngineerId: string;
  siteAddress: Address | null; billingAddress: Address | null;
  businessUnit: string; branch: string;
  clientContact: Contact;
}
const toForm = (e: Estimate): Form => ({
  clientName: e.clientName, projectName: e.projectName, estimateNumber: e.estimateNumber,
  salespersonName: e.salespersonName, salespersonEmail: e.salespersonEmail ?? '',
  presalesEngineerId: e.presalesEngineerId ?? '',
  siteAddress: e.siteAddress, billingAddress: e.billingAddress,
  businessUnit: e.businessUnit ?? '', branch: e.branch ?? '',
  clientContact: e.clientContact ?? { name: '', email: null, phone: null, sfContactId: null },
});

function missing(f: Form): Set<HeaderField> {
  const m = new Set<HeaderField>();
  if (!f.clientName.trim()) m.add('clientName');
  if (!f.projectName.trim()) m.add('projectName');
  if (!f.estimateNumber.trim()) m.add('estimateNumber');
  if (!f.salespersonName.trim()) m.add('salesperson');
  if (!f.presalesEngineerId) m.add('presalesEngineerId');
  if (!addressComplete(f.siteAddress)) m.add('siteAddress');
  if (!addressComplete(f.billingAddress)) m.add('billingAddress');
  if (!f.businessUnit) m.add('businessUnit');
  return m;
}

export function EstimateWizard({ regions, onGenerated }: { regions: Region[]; onGenerated: (e: Estimate) => void }) {
  const { estimate, data, setData, canEdit, patchEstimate, setError } = useEstimate();
  const [step, setStep] = useState(() => Math.min(2, Math.max(1, estimate.setup?.step ?? 1)));
  const [generating, setGenerating] = useState(false);

  const go = (n: number) => {
    setStep(n);
    if (canEdit) void patchEstimate({ setup: { ...(estimate.setup ?? {}), step: n } });
  };

  const generate = async (skipped: boolean) => {
    setGenerating(true);
    try {
      const saved = await generateEstimate({ ...estimate, setup: { ...(estimate.setup ?? {}), skippedLocations: skipped } });
      setError(null);
      onGenerated(saved);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setGenerating(false);
    }
  };

  const roomCount = data.locations.filter((l) => l.kind === 'room').length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 bg-surface-2 border border-border rounded-xl px-4 py-3">
        <div className="mr-2">
          <div className="text-sm font-semibold text-accent">New estimate</div>
          <div className="text-[11px] text-fg-3">Nothing is priced until Generate. Locations can change any time afterwards.</div>
        </div>
        <ol className="flex flex-wrap items-center gap-1 m-0 p-0 list-none">
          {STEPS.map((label, i) => {
            const n = i + 1;
            const state = n < step ? 'done' : n === step ? 'current' : 'next';
            return (
              <li key={label} className="flex items-center gap-1">
                {i > 0 && <span className="w-4 h-px bg-border" />}
                <button onClick={() => n < step && go(n)} disabled={n >= step}
                  className={`flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full border ${
                    state === 'current' ? 'border-orange text-accent font-semibold bg-surface'
                      : state === 'done' ? 'border-status-success-fg/40 text-status-success-fg hover:bg-status-success-bg' : 'border-border text-fg-3'}`}>
                  <span className="tabular-nums">{state === 'done' ? <Check size={11} /> : n}</span> {label}
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      {step === 1 && <ProjectInfoStep regions={regions} onNext={() => go(2)} />}

      {step === 2 && (
        <div className="bg-surface-2 border border-border rounded-xl p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-accent m-0 flex items-center gap-2"><MapPin size={15} /> Locations</h3>
            <p className="text-xs text-fg-2 mt-1 mb-0">
              Add the rooms and areas this estimate covers. A location can have up to five levels of sublocations, and
              <b> Typical of</b> lets one location stand for several identical rooms (quantities are entered per room).
            </p>
            <p className="text-xs text-fg-2 mt-2 mb-0 rounded-md bg-surface border border-border px-3 py-2">
              Locations can be changed at any point from the <b>Locations</b> tab in the estimate. Skip this step to start with a single “Room”.
            </p>
          </div>
          <LocationTree estimateId={estimate.id} locations={data.locations} items={data.items} canEdit={canEdit}
            onChange={(next) => setData((d) => ({ ...d, locations: next }))} onError={setError} />
          <div className="flex items-center justify-between pt-2 border-t border-border">
            <button className="btn-secondary text-sm" onClick={() => go(1)}><ArrowLeft size={14} /> Back</button>
            <div className="flex items-center gap-2">
              <button className="btn-secondary text-sm" disabled={!canEdit || generating} onClick={() => void generate(true)}
                title="Generate with a single “Room” (add locations later)">Skip</button>
              <button className="btn-primary text-sm" disabled={!canEdit || generating || roomCount === 0} onClick={() => void generate(false)}
                title={roomCount === 0 ? 'Add a location, or Skip' : undefined}>
                {generating ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} Generate estimate
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ProjectInfoStep({ regions, onNext }: { regions: Region[]; onNext: () => void }) {
  const { projectId, estimate, canEdit, patchEstimate, setError } = useEstimate();
  const project = useStore((s) => s.projects.find((p) => p.id === projectId));
  const [form, setForm] = useState<Form>(() => toForm(estimate));
  const [sources, setSources] = useState<Record<string, FieldSource>>(estimate.fieldSources ?? {});
  const [touched, setTouched] = useState(false);
  const [users, setUsers] = useState<{ id: string; name: string; email: string }[]>([]);
  const [sf, setSf] = useState<{ state: 'idle' | 'loading' | 'done' | 'error'; msg?: string; lookup?: SfLookup }>({ state: 'idle' });
  const [saving, setSaving] = useState(false);
  const sameAsSite = !!form.siteAddress && !!form.billingAddress && JSON.stringify(form.siteAddress) === JSON.stringify(form.billingAddress);

  useEffect(() => { fetchAssignableUsers().then(setUsers).catch(() => setUsers([])); }, []);

  const set = <K extends keyof Form>(k: K, v: Form[K], field: HeaderField) => {
    setForm((f) => ({ ...f, [k]: v }));
    setSources((s) => ({ ...s, [field]: 'manual' }));
    setTouched(true);
  };

  const formToPatch = (f: Form, src: Record<string, FieldSource>): Partial<Estimate> => ({
    clientName: f.clientName.trim(), projectName: f.projectName.trim(), estimateNumber: f.estimateNumber.trim(),
    salespersonName: f.salespersonName.trim(), salespersonEmail: f.salespersonEmail.trim() || null,
    presalesEngineerId: f.presalesEngineerId || null,
    siteAddress: f.siteAddress, billingAddress: f.billingAddress,
    businessUnit: f.businessUnit || null, branch: f.branch.trim() || null,
    clientContact: f.clientContact.name.trim() ? f.clientContact : null,
    fieldSources: src,
  });

  // Autosave a moment after typing stops.
  const latest = useRef({ form, sources });
  latest.current = { form, sources };
  useEffect(() => {
    if (!touched || !canEdit) return;
    const t = setTimeout(() => { void patchEstimate(formToPatch(latest.current.form, latest.current.sources)); }, 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, touched, canEdit]);

  const applySf = async (opportunityId?: string) => {
    setSf({ state: 'loading' });
    try {
      const lookup = await lookupSalesforce(projectId, { estimateNumber: form.estimateNumber || undefined, opportunityId });
      if (lookup.found) {
        const holders = await fetchRoleHolders(projectId).catch(() => []);
        const { patch, sources: src } = buildPrefill(
          { project, regions, presalesEngineerIds: holders.filter((h) => h.roleKey === PRE_SALES_ENGINEER).map((h) => h.userId), sf: lookup.opportunity },
          { ...formToPatch(form, sources), fieldSources: sources },
        );
        const next = { ...toForm({ ...estimate, ...formToPatch(form, sources), ...patch } as Estimate) };
        setForm(next);
        setSources(src);
        if (canEdit) await patchEstimate({ ...formToPatch(next, src), sfOpportunityId: patch.sfOpportunityId ?? estimate.sfOpportunityId });
        setSf({ state: 'done', lookup, msg: `Filled from “${lookup.opportunity.name}”.` });
      } else {
        setSf({ state: 'done', lookup, msg: lookup.candidates.length ? 'Several opportunities share this estimate number. Pick one:' : 'No matching Salesforce opportunity was found. Fill the fields in by hand.' });
      }
    } catch (e) {
      setSf({ state: 'error', msg: e instanceof Error ? e.message : String(e) });
    }
  };

  const miss = missing(form);
  const engineer = users.find((u) => u.id === form.presalesEngineerId);
  const regionKnown = useMemo(() => regions.some((r) => r.key === form.businessUnit), [regions, form.businessUnit]);

  const next = async () => {
    if (miss.size) { setTouched(true); setError(`Fill in the required fields: ${[...miss].map((m) => LABEL[m]).join(', ')}.`); return; }
    setSaving(true);
    try {
      const saved = await saveEstimate(estimate.id, formToPatch(form, sources));
      await patchEstimate(saved);
      // The chosen pre-sales engineer gets the project role if they don't hold it.
      const holders = await fetchRoleHolders(projectId).catch(() => []);
      if (!holders.some((h) => h.roleKey === PRE_SALES_ENGINEER && h.userId === form.presalesEngineerId)) {
        await assignToProject(projectId, form.presalesEngineerId, PRE_SALES_ENGINEER).catch((e) => setError(e instanceof Error ? e.message : String(e)));
      }
      onNext();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const ro = !canEdit;
  return (
    <div className="bg-surface-2 border border-border rounded-xl p-5 space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-accent m-0">Project information</h3>
          <p className="text-xs text-fg-2 mt-1 mb-0">Pulled from Salesforce, this project and its D-Tools header where available. The chip on each field shows where it came from. Everything except the client contact is required.</p>
        </div>
        <button className="btn-secondary text-xs py-1.5 px-3 shrink-0" disabled={ro || sf.state === 'loading'} onClick={() => void applySf()}>
          {sf.state === 'loading' ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />} Refresh from Salesforce
        </button>
      </div>
      {sf.msg && (
        <div className={`text-xs rounded-md px-3 py-2 border ${sf.state === 'error' ? 'border-status-danger-fg/30 bg-status-danger-bg text-status-danger-fg' : 'border-border bg-surface text-fg-2'}`}>
          <Cloud size={12} className="inline mr-1.5 -mt-0.5" />{sf.msg}
          {sf.lookup && !sf.lookup.found && sf.lookup.candidates.length > 0 && (
            <div className="mt-2 flex flex-col gap-1">
              {sf.lookup.candidates.map((c) => (
                <button key={c.id} className="text-left text-xs px-2 py-1 rounded border border-border hover:bg-surface-2" onClick={() => void applySf(c.id)}>
                  <b>{c.name}</b> {c.account ? `· ${c.account}` : ''} {c.stage ? `· ${c.stage}` : ''}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Field label="Client name" required source={sources.clientName} error={touched && miss.has('clientName')}>
          <input className="input" value={form.clientName} disabled={ro} onChange={(e) => set('clientName', e.target.value, 'clientName')} />
        </Field>
        <Field label="Project name" required source={sources.projectName} error={touched && miss.has('projectName')}>
          <input className="input" value={form.projectName} disabled={ro} onChange={(e) => set('projectName', e.target.value, 'projectName')} />
        </Field>
        <Field label="Estimate number" required source={sources.estimateNumber} error={touched && miss.has('estimateNumber')}>
          <input className="input" value={form.estimateNumber} disabled={ro} onChange={(e) => set('estimateNumber', e.target.value, 'estimateNumber')} />
        </Field>
        <Field label="Salesperson" required source={sources.salesperson} error={touched && miss.has('salesperson')}>
          <div className="grid grid-cols-2 gap-2">
            <input className="input" placeholder="Name" value={form.salespersonName} disabled={ro} onChange={(e) => set('salespersonName', e.target.value, 'salesperson')} />
            <input className="input" placeholder="Email" value={form.salespersonEmail} disabled={ro} onChange={(e) => set('salespersonEmail', e.target.value, 'salesperson')} />
          </div>
        </Field>
        <Field label="Pre-sales engineer" required source={sources.presalesEngineerId} error={touched && miss.has('presalesEngineerId')}>
          <select className="input" value={form.presalesEngineerId} disabled={ro} onChange={(e) => set('presalesEngineerId', e.target.value, 'presalesEngineerId')}>
            <option value="">Choose…</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
          {engineer && <span className="text-[11px] text-fg-3">Gets the project's pre-sales engineer role if they don't have it.</span>}
        </Field>
        <Field label="Instrata business unit (region)" required source={sources.businessUnit} error={touched && miss.has('businessUnit')}>
          <div className="grid grid-cols-2 gap-2">
            <select className="input" value={form.businessUnit} disabled={ro} onChange={(e) => set('businessUnit', e.target.value, 'businessUnit')}>
              <option value="">Choose…</option>
              {regions.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
              {form.businessUnit && !regionKnown && <option value={form.businessUnit}>{form.businessUnit}</option>}
            </select>
            <input className="input" placeholder="Branch (office)" value={form.branch} disabled={ro} onChange={(e) => set('branch', e.target.value, 'branch')} />
          </div>
        </Field>
        <Field label="Site address" required source={sources.siteAddress} error={touched && miss.has('siteAddress')}>
          <AddressFields value={form.siteAddress} disabled={ro} onChange={(a) => set('siteAddress', a, 'siteAddress')} />
          {sources.siteAddress !== 'manual' && !addressComplete(form.siteAddress) && (
            <span className="text-[11px] text-fg-3">Salesforce has no job-site address field, so this usually needs typing in.</span>
          )}
        </Field>
        <Field label="Billing address" required source={sources.billingAddress} error={touched && miss.has('billingAddress')}>
          <AddressFields value={form.billingAddress} disabled={ro} onChange={(a) => set('billingAddress', a, 'billingAddress')} />
          <label className="flex items-center gap-1.5 text-[11px] text-fg-2 mt-1">
            <input type="checkbox" disabled={ro || !form.siteAddress} checked={sameAsSite}
              onChange={(e) => e.target.checked && form.siteAddress && set('billingAddress', { ...form.siteAddress }, 'billingAddress')} />
            Same as site address
          </label>
        </Field>
        <Field label="Client contact (optional)" source={sources.clientContact}>
          <div className="grid grid-cols-3 gap-2">
            <input className="input" placeholder="Name" value={form.clientContact.name} disabled={ro}
              onChange={(e) => set('clientContact', { ...form.clientContact, name: e.target.value }, 'clientContact')} />
            <input className="input" placeholder="Email" value={form.clientContact.email ?? ''} disabled={ro}
              onChange={(e) => set('clientContact', { ...form.clientContact, email: e.target.value || null }, 'clientContact')} />
            <input className="input" placeholder="Phone" value={form.clientContact.phone ?? ''} disabled={ro}
              onChange={(e) => set('clientContact', { ...form.clientContact, phone: e.target.value || null }, 'clientContact')} />
          </div>
        </Field>
      </div>

      <div className="flex items-center justify-between pt-2 border-t border-border">
        <span className="text-xs text-fg-3">{miss.size ? `${miss.size} required field${miss.size === 1 ? '' : 's'} left` : 'All required fields are filled.'}</span>
        <button className="btn-primary text-sm" disabled={ro || saving} onClick={() => void next()}>
          {saving ? <Loader2 size={14} className="animate-spin" /> : null} Next: Locations <ArrowRight size={14} />
        </button>
      </div>
    </div>
  );
}

const LABEL: Record<HeaderField, string> = {
  clientName: 'Client name', projectName: 'Project name', estimateNumber: 'Estimate number', salesperson: 'Salesperson',
  presalesEngineerId: 'Pre-sales engineer', siteAddress: 'Site address', billingAddress: 'Billing address',
  businessUnit: 'Business unit', branch: 'Branch', clientContact: 'Client contact',
};
