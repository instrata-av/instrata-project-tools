// Directory on the phone (/field/directory): the vendor contacts from /directory,
// built for looking someone up and calling or emailing them. Read-only here (add and
// edit on the web page). Cached on the phone so it works with no signal.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Search, Phone, Mail, Globe, ChevronDown, X, Wrench } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import {
  type VendorContact, rowToContact, matchesSearch, sortContacts, groupByCompany, typeLabel, cleanDomain,
} from '../../lib/vendorContacts';
import { VendorLogo } from '../../components/VendorLogo';
import { FieldHeader, FieldCard, OnlinePill } from '../../components/field/FieldShell';
import { useOnline } from '../../lib/fieldUser';

const CACHE_KEY = 'field-directory';

function cached(): VendorContact[] {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) ?? '[]') as VendorContact[]; } catch { return []; }
}

export function FieldDirectory() {
  const online = useOnline();
  const [contacts, setContacts] = useState<VendorContact[]>(() => cached());
  const [loading, setLoading] = useState(() => cached().length === 0);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!online) return;
    let cancelled = false;
    void supabase.from('vendor_contacts').select('*').eq('active', true).order('company').then(({ data, error }) => {
      if (cancelled) return;
      if (error) setErr(`Couldn't load the directory: ${error.message}`);
      else {
        const list = sortContacts((data ?? []).map(rowToContact));
        setContacts(list);
        setErr(null);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(list)); } catch { /* storage full */ }
      }
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [online]);

  const groups = useMemo(() => groupByCompany(contacts.filter((c) => matchesSearch(c, q))), [contacts, q]);
  const count = groups.reduce((n, g) => n + g.contacts.length, 0);

  return (
    <>
      <FieldHeader eyebrow="Instrata" title="Directory" back="/field" right={<OnlinePill online={online} />}>
        <label className="mt-3 flex items-center gap-2 rounded-lg px-3 py-2 bg-white text-fg focus-within:ring-[3px] focus-within:ring-orange/30">
          <Search size={16} className="text-fg-3 flex-shrink-0" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search company, name, brand, role"
            className="flex-1 min-w-0 bg-transparent outline-none text-base placeholder:text-fg-3"
            aria-label="Search the directory"
            enterKeyHint="search"
          />
          {q && (
            <button type="button" onClick={() => setQ('')} className="text-fg-3 p-0.5" aria-label="Clear search"><X size={16} /></button>
          )}
        </label>
      </FieldHeader>

      <main className="flex-1 px-4 py-4 space-y-4" style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}>
        {err && <p className="text-sm text-status-danger-fg m-0">{err}</p>}
        {!online && contacts.length > 0 && (
          <p className="text-xs text-fg-3 m-0">Offline: showing the list from the last time you had signal.</p>
        )}
        {loading && online ? (
          <p className="text-sm text-fg-3 text-center py-8 m-0">Loading contacts…</p>
        ) : contacts.length === 0 ? (
          <p className="text-sm text-fg-3 text-center py-8 m-0">{online ? 'No contacts yet. Add them on the web Directory.' : 'Connect once to load the directory.'}</p>
        ) : count === 0 ? (
          <p className="text-sm text-fg-3 text-center py-8 m-0">No one matches “{q.trim()}”.</p>
        ) : (
          <>
            <div className="text-[10px] font-bold uppercase tracking-[0.15em] text-orange px-1">
              {count} contact{count === 1 ? '' : 's'} · {groups.length} compan{groups.length === 1 ? 'y' : 'ies'}
            </div>
            {groups.map((g) => (
              <FieldCard key={g.company || '(none)'}>
                <div className="flex items-center gap-2.5 px-4 py-2.5 border-b border-border-soft bg-surface/60">
                  <VendorLogo domain={g.domain} company={g.company} size={28} />
                  <h2 className="text-sm font-semibold text-accent m-0 flex-1 min-w-0 truncate">{g.company || 'No company'}</h2>
                </div>
                <ul className="m-0 p-0 list-none divide-y divide-border-soft">
                  {g.contacts.map((c) => (
                    <ContactRow key={c.id} contact={c} open={open === c.id} onToggle={() => setOpen(open === c.id ? null : c.id)} />
                  ))}
                </ul>
              </FieldCard>
            ))}
          </>
        )}
        <div className="pt-2 text-center text-xs text-fg-3">
          <Link to="/directory" className="underline">Add or edit contacts in full Project Tools</Link>
        </div>
      </main>
    </>
  );
}

function ContactRow({ contact: c, open, onToggle }: { contact: VendorContact; open: boolean; onToggle: () => void }) {
  const kind = typeLabel(c.companyType);
  const meta = [c.title, kind].filter(Boolean).join(' · ');
  const action = 'flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 rounded-lg text-sm font-semibold';
  return (
    <li>
      <div className="flex items-center gap-2 px-4 py-3">
        <button type="button" onClick={onToggle} className="flex-1 min-w-0 text-left" aria-expanded={open}>
          <div className="text-[15px] font-semibold text-fg truncate flex items-center gap-1.5">
            {c.name || c.email || 'Unnamed contact'}
            {c.technical && <Wrench size={12} className="text-fg-3 flex-shrink-0" aria-label="Technical contact" />}
          </div>
          {meta && <div className="text-xs text-fg-2 truncate">{meta}</div>}
          {c.role && !open && <div className="text-xs text-fg-3 truncate">{c.role}</div>}
        </button>
        {c.phone && (
          <a href={`tel:${c.phone}`} className="w-10 h-10 rounded-full bg-navy text-white inline-flex items-center justify-center flex-shrink-0" aria-label={`Call ${c.name || c.company}`}>
            <Phone size={17} />
          </a>
        )}
        {c.email && (
          <a href={`mailto:${c.email}`} className="w-10 h-10 rounded-full border border-border text-accent inline-flex items-center justify-center flex-shrink-0" aria-label={`Email ${c.name || c.company}`}>
            <Mail size={17} />
          </a>
        )}
        <button type="button" onClick={onToggle} className="p-1 text-fg-3" aria-label={open ? 'Less' : 'More'}>
          <ChevronDown size={16} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      </div>
      {open && (
        <div className="px-4 pb-4 space-y-3">
          <dl className="m-0 grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-1.5 text-sm">
            {c.phone && <Info label="Phone"><a href={`tel:${c.phone}`} className="text-accent font-medium">{c.phone}</a></Info>}
            {c.email && <Info label="Email"><a href={`mailto:${c.email}`} className="text-accent font-medium break-all">{c.email}</a></Info>}
            {c.website && (
              <Info label="Website">
                <a href={/^https?:\/\//.test(c.website) ? c.website : `https://${cleanDomain(c.website)}`} target="_blank" rel="noreferrer" className="text-accent inline-flex items-center gap-1">
                  <Globe size={13} /> {cleanDomain(c.website)}
                </a>
              </Info>
            )}
            {c.repFor && <Info label="Rep for"><span className="text-xs text-fg-2 leading-relaxed">{c.repFor}</span></Info>}
            {c.role && <Info label="Does for us">{c.role}</Info>}
            {c.notes && <Info label="Notes"><span className="whitespace-pre-wrap">{c.notes}</span></Info>}
          </dl>
          {(c.phone || c.email) && (
            <div className="flex gap-2">
              {c.phone && <a href={`tel:${c.phone}`} className={`${action} bg-navy text-white`}><Phone size={15} /> Call</a>}
              {c.phone && <a href={`sms:${c.phone}`} className={`${action} border border-border bg-surface-2 text-accent`}>Text</a>}
              {c.email && <a href={`mailto:${c.email}`} className={`${action} border border-border bg-surface-2 text-accent`}><Mail size={15} /> Email</a>}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

function Info({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-[11px] uppercase tracking-wide font-semibold text-fg-3 pt-0.5">{label}</dt>
      <dd className="m-0 text-fg min-w-0">{children}</dd>
    </>
  );
}
