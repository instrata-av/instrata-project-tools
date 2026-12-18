// Pure helpers for the Vendor Contacts directory, ported from the original
// standalone Vendor Contacts.html. No DOM dependencies except parseSignature,
// which uses a throwaway element to strip HTML from pasted email signatures
// (always runs client-side).

export type CompanyType = 'manufacturer' | 'distributor' | 'rep' | 'other';

export interface VendorContact {
  id: string;
  company: string;
  companyType: CompanyType | null;
  repFor: string;            // comma-separated brands (reps / distributors)
  name: string;
  title: string;
  email: string;
  phone: string;
  website: string;
  role: string;              // "what they do for us"
  notes: string;
  technical: boolean;
  active: boolean;
  createdBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/** Editable subset used by the add/edit form. */
export type VendorContactDraft = Omit<
  VendorContact,
  'id' | 'createdBy' | 'createdAt' | 'updatedAt'
>;

export function emptyDraft(): VendorContactDraft {
  return {
    company: '', companyType: 'manufacturer', repFor: '', name: '', title: '',
    email: '', phone: '', website: '', role: '', notes: '',
    technical: false, active: true,
  };
}

/* ---- Supabase row <-> contact mapping ---- */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function rowToContact(r: any): VendorContact {
  return {
    id: r.id,
    company: r.company ?? '',
    companyType: (r.company_type as CompanyType | null) ?? null,
    repFor: r.rep_for ?? '',
    name: r.name ?? '',
    title: r.title ?? '',
    email: r.email ?? '',
    phone: r.phone ?? '',
    website: r.website ?? '',
    role: r.role ?? '',
    notes: r.notes ?? '',
    technical: !!r.technical,
    active: r.active !== false,
    createdBy: r.created_by ?? null,
    createdAt: r.created_at ?? null,
    updatedAt: r.updated_at ?? null,
  };
}

/** Maps a draft to a snake_case row for insert/update. */
export function draftToRow(d: VendorContactDraft) {
  return {
    company: d.company.trim(),
    company_type: d.companyType,
    rep_for: d.repFor.trim(),
    name: d.name.trim(),
    title: d.title.trim(),
    email: d.email.trim(),
    phone: normalizePhone(d.phone),
    website: cleanDomain(d.website) || domainFromEmail(d.email),
    role: d.role.trim(),
    notes: d.notes.trim(),
    technical: d.technical,
    active: d.active,
  };
}

/* ---- Domain / phone / logo utilities ---- */

export function cleanDomain(d: string): string {
  if (!d) return '';
  return d
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
}

export function domainFromEmail(email: string): string {
  if (!email) return '';
  const m = email.match(/@([\w-]+(?:\.[\w-]+)+)/);
  return m ? m[1].toLowerCase() : '';
}

export function normalizePhone(raw: string): string {
  if (!raw) return '';
  const digits = String(raw).replace(/[^\d]/g, '');
  const d = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  if (d.length === 7) return `${d.slice(0, 3)}-${d.slice(3)}`;
  return String(raw).trim();
}

// Company logo from its domain via Google's favicon service. (Clearbit's free
// logo API, used before, was shut down and no longer resolves.)
export function logoUrl(domain: string): string {
  const d = cleanDomain(domain);
  return d ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(d)}&sz=128` : '';
}

export function initialsFor(company: string): string {
  if (!company) return '?';
  const words = company.replace(/\(.*?\)/g, '').trim().split(/\s+/);
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/* ---- Type labels ---- */

export const TYPE_LABELS: Record<CompanyType, string> = {
  manufacturer: 'Manufacturer',
  distributor: 'Distributor',
  rep: "Manufacturer's Rep",
  other: 'Other',
};

export function typeLabel(t: CompanyType | null): string {
  return t ? TYPE_LABELS[t] ?? '' : '';
}

/* ---- Search / sort / group ---- */

export function matchesSearch(c: VendorContact, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [
    c.company, c.name, c.title, c.email, c.phone,
    c.role, c.notes, c.website, c.repFor, typeLabel(c.companyType),
  ].some((v) => (v || '').toLowerCase().includes(q));
}

export function sortContacts(list: VendorContact[]): VendorContact[] {
  return [...list].sort((a, b) => {
    const ca = (a.company || '').toLowerCase();
    const cb = (b.company || '').toLowerCase();
    if (ca !== cb) return ca.localeCompare(cb);
    // Empty names sort last
    if (!a.name && b.name) return 1;
    if (a.name && !b.name) return -1;
    return (a.name || '').localeCompare(b.name || '');
  });
}

export interface CompanyGroup {
  company: string;
  /** Domain used for the company logo (first member with a website). */
  domain: string;
  contacts: VendorContact[];
}

/** Groups a pre-sorted contact list by company, preserving company order. */
export function groupByCompany(sorted: VendorContact[]): CompanyGroup[] {
  const groups: CompanyGroup[] = [];
  const index = new Map<string, CompanyGroup>();
  for (const c of sorted) {
    const key = (c.company || '').toLowerCase();
    let g = index.get(key);
    if (!g) {
      g = { company: c.company, domain: '', contacts: [] };
      index.set(key, g);
      groups.push(g);
    }
    if (!g.domain && c.website) g.domain = c.website;
    g.contacts.push(c);
  }
  return groups;
}

/* ---- Company profiles (autocomplete + auto-fill) ---- */

/**
 * What we already know about a company from its saved contacts. Used to
 * suggest companies while typing and to pre-fill company-level fields
 * (type, website, brands) when adding another contact for it.
 */
export interface CompanyProfile {
  company: string;
  companyType: CompanyType | null;
  website: string;
  repFor: string;
  contactCount: number;
}

function mostCommon<T>(values: T[]): T | undefined {
  const counts = new Map<T, number>();
  let best: T | undefined;
  let bestN = 0;
  for (const v of values) {
    const n = (counts.get(v) ?? 0) + 1;
    counts.set(v, n);
    if (n > bestN) { best = v; bestN = n; }
  }
  return best;
}

export function buildCompanyProfiles(contacts: VendorContact[]): CompanyProfile[] {
  const byKey = new Map<string, VendorContact[]>();
  for (const c of contacts) {
    const key = c.company.trim().toLowerCase();
    if (!key) continue;
    const list = byKey.get(key);
    if (list) list.push(c); else byKey.set(key, [c]);
  }
  const profiles: CompanyProfile[] = [];
  for (const list of byKey.values()) {
    // Brands: union across contacts, first spelling wins.
    const brands = new Map<string, string>();
    for (const c of list) {
      for (const b of c.repFor.split(',').map((s) => s.trim()).filter(Boolean)) {
        if (!brands.has(b.toLowerCase())) brands.set(b.toLowerCase(), b);
      }
    }
    profiles.push({
      company: mostCommon(list.map((c) => c.company.trim())) ?? list[0].company.trim(),
      companyType: mostCommon(list.map((c) => c.companyType).filter((t): t is CompanyType => !!t)) ?? null,
      website: mostCommon(list.map((c) => cleanDomain(c.website)).filter(Boolean)) ?? '',
      repFor: [...brands.values()].join(', '),
      contactCount: list.length,
    });
  }
  return profiles.sort((a, b) => a.company.localeCompare(b.company));
}

/** Companies whose name (or a word in it, or its website) starts with the
 *  query come first, then any that contain it. */
export function matchCompanies(profiles: CompanyProfile[], query: string, limit = 8): CompanyProfile[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const ranked: { p: CompanyProfile; rank: number }[] = [];
  for (const p of profiles) {
    const name = p.company.toLowerCase();
    let rank = -1;
    if (name.startsWith(q)) rank = 0;
    else if (name.split(/[\s\-/&]+/).some((w) => w.startsWith(q)) || p.website.startsWith(q)) rank = 1;
    else if (name.includes(q)) rank = 2;
    if (rank >= 0) ranked.push({ p, rank });
  }
  ranked.sort((a, b) => a.rank - b.rank || a.p.company.localeCompare(b.p.company));
  return ranked.slice(0, limit).map((r) => r.p);
}

/** Finds the saved company a draft belongs to: by website/email domain
 *  first (catches "Crestron Electronics, Inc." vs "Crestron"), then by name. */
export function findCompanyProfile(
  profiles: CompanyProfile[],
  d: Pick<VendorContactDraft, 'company' | 'email' | 'website'>,
): CompanyProfile | null {
  const domain = cleanDomain(d.website) || domainFromEmail(d.email);
  if (domain) {
    const hit = profiles.find((p) => p.website && p.website === domain);
    if (hit) return hit;
  }
  const name = d.company.trim().toLowerCase();
  return (name && profiles.find((p) => p.company.toLowerCase() === name)) || null;
}

/** Fills company-level fields from a saved company. Uses the company's
 *  canonical name and type; website and brands only fill blanks so
 *  anything already typed or parsed is kept. Values that were filled from
 *  `prev` (an earlier pick) count as blank, so switching companies swaps
 *  them out. */
export function applyCompanyProfile(
  d: VendorContactDraft,
  p: CompanyProfile,
  prev?: CompanyProfile | null,
): VendorContactDraft {
  const replaceable = (current: string, prevValue: string | undefined, norm: (s: string) => string) =>
    !current.trim() || (prevValue !== undefined && norm(current) === norm(prevValue));
  const sameText = (s: string) => s.trim().toLowerCase();
  return {
    ...d,
    company: p.company,
    companyType: p.companyType ?? d.companyType,
    website: replaceable(d.website, prev?.website, cleanDomain) ? p.website : d.website,
    repFor: replaceable(d.repFor, prev?.repFor, sameText) ? p.repFor : d.repFor,
  };
}

/** Clears company-level values that were filled from `prev` and are still
 *  untouched — used when the company is changed to something else. */
export function clearCompanyProfile(d: VendorContactDraft, prev: CompanyProfile): VendorContactDraft {
  return {
    ...d,
    website: cleanDomain(d.website) === prev.website ? '' : d.website,
    repFor: d.repFor.trim().toLowerCase() === prev.repFor.trim().toLowerCase() ? '' : d.repFor,
  };
}

/* ---- Signature parsing ---- */

// Domains that show up in signatures but are never the company's website.
const NON_COMPANY_DOMAIN_RE =
  /(?:^|\.)(?:linkedin|twitter|x|facebook|fb|instagram|youtube|youtu|tiktok|vimeo|calendly|bit|aka|zoom|teams)\.[a-z.]+$/i;
// File names that look like domains ("logo.png").
const FILE_EXT_RE = /\.(?:png|jpe?g|gif|svg|pdf|docx?|xlsx?|pptx?|zip|msg|htm|html?)$/i;
// TLDs we'll accept for a bare domain with no www./http prefix.
const COMMON_TLD_RE =
  /\.(?:com|net|org|io|co|us|ca|tv|biz|info|tech|ai|eu|uk|de|au|nz|edu|gov|app|global|audio|video|systems|solutions|pro|me)$/i;

/**
 * Picks the company website out of signature text. A www./http link beats a
 * bare domain; bare domains must have a common TLD. Social links and file
 * names are ignored, and email addresses are removed first so their domains
 * don't count. Returns a clean domain ("extron.com") or ''.
 */
export function extractWebsite(text: string, links: string[] = []): string {
  const candidates: { domain: string; score: number; idx: number }[] = [];
  const consider = (raw: string, hasPrefix: boolean, idx: number) => {
    const domain = cleanDomain(raw.replace(/[.,;:)\]]+$/, ''));
    if (!domain || NON_COMPANY_DOMAIN_RE.test(domain) || FILE_EXT_RE.test(domain)) return;
    if (!hasPrefix && !COMMON_TLD_RE.test(domain)) return;
    candidates.push({ domain, score: hasPrefix ? 2 : 1, idx });
  };

  // Hyperlinks from pasted HTML count as prefixed.
  links.forEach((href, i) => {
    if (/^https?:\/\//i.test(href)) consider(href, true, -1000 + i);
  });

  const noEmails = text.replace(/(?:mailto:)?[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gi, ' ');
  const urlRe = /(?<![\w@.-])((?:https?:\/\/)?(?:www\.)?)((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24})(?:\/[^\s]*)?(?![\w@-])/gi;
  let m: RegExpExecArray | null;
  while ((m = urlRe.exec(noEmails)) !== null) {
    consider(m[0], m[1].length > 0, m.index);
  }

  candidates.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return candidates[0]?.domain ?? '';
}

export interface ParsedSignature {
  name: string;
  title: string;
  company: string;
  email: string;
  phone: string;
  website: string;
}

export function parseSignature(text: string): ParsedSignature | null {
  if (!text) return null;
  let t = text;
  const links: string[] = [];
  if (/<[a-z][\s\S]*>/i.test(t) && typeof document !== 'undefined') {
    const div = document.createElement('div');
    // A detached element's innerText ignores layout, so turn line breaks and
    // block ends into newlines first or the whole signature becomes one line.
    div.innerHTML = t.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '$&\n');
    div.querySelectorAll('a[href]').forEach((a) => links.push(a.getAttribute('href') ?? ''));
    t = div.innerText || div.textContent || '';
  }
  t = t.replace(/\u00a0/g, ' ').replace(/[\t\r]+/g, ' ');

  const junkLineRe = new RegExp(
    [
      '^(sent from|get outlook for|download outlook)',
      '^(on .* wrote:|from:|to:|cc:|bcc:|subject:|date:|sent:|reply-to:)',
      '^>',
      '(confidential|disclaimer|privileged|intended (only|recipient)|unsubscribe|do not reply)',
      '^(linkedin|twitter|facebook|instagram|youtube)([:.]| profile|$)',
      '(\\.com/in/|linkedin\\.com|twitter\\.com|facebook\\.com)',
      '^(book a (meeting|call)|schedule|calendly)',
      '(register now|learn more|click here|view (online|in browser))',
    ].join('|'),
    'i',
  );

  const rawLines = t.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const lines = rawLines.filter((l) => !junkLineRe.test(l));

  let workingLines = lines;
  if (lines.length === 1 && /\s\|\s/.test(lines[0])) {
    workingLines = lines[0].split(/\s*\|\s*/).map((s) => s.trim()).filter(Boolean);
  }

  const emailMatch = t.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/);
  const email = emailMatch ? emailMatch[0].replace(/^mailto:/i, '') : '';

  const phoneRe = /(?:\+?1[\s.-]*)?(?:\(?\d{3}\)?[\s.-]*)\d{3}[\s.-]*\d{4}/g;
  const phones: { raw: string; score: number; idx: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = phoneRe.exec(t)) !== null) {
    const idx = m.index;
    const ctxBefore = t.slice(Math.max(0, idx - 30), idx).toLowerCase();
    const ctxAfter = t.slice(idx + m[0].length, idx + m[0].length + 20).toLowerCase();
    const ctx = ctxBefore + ' ' + ctxAfter;
    let score: number;
    if (/(mobile|cell|direct|m:|c:|d:)/.test(ctx)) score = 3;
    else if (/(office|tel|phone|o:|p:|t:)/.test(ctx)) score = 2;
    else if (/(fax|f:)/.test(ctx)) score = -2;
    else score = 1;
    phones.push({ raw: m[0], score, idx });
  }
  phones.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const phone = phones.length ? normalizePhone(phones[0].raw) : '';

  const decorationRe = /^(?:phone|tel|telephone|mobile|cell|direct|office|fax|email|e-mail|web|website|address|www|http)[: -]/i;
  const isContactLine = (l: string): boolean => {
    if (decorationRe.test(l)) return true;
    if (/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.test(l) && l.length < 60) return true;
    phoneRe.lastIndex = 0;
    if (phoneRe.test(l) && l.replace(phoneRe, '').replace(/[\s:|.-]/g, '').length < 6) return true;
    if (/^(www\.|https?:)/i.test(l)) return true;
    // A bare domain on its own line ("extron.com") is the website, not a
    // title or company name.
    if (/^[\w-]+(\.[\w-]+)+\/?\S*$/.test(l) && COMMON_TLD_RE.test(cleanDomain(l))) return true;
    if (l.length > 0 && /^[\s\-_=*•·|]+$/.test(l)) return true;
    return false;
  };
  phoneRe.lastIndex = 0;

  const stripNameDecor = (s: string): string =>
    s
      .replace(/\s*\((?:he|she|they)[/ ](?:him|her|them)\)/i, '')
      .replace(/[,|]\s*(CTS(?:-[DI])?|MBA|PMP|PE|RCDD|CCNA|CCNP|MCSE|AVIXA)\s*$/i, '')
      .trim();

  const candidateLines = workingLines.filter((l) => !isContactLine(l) && l.length < 120);

  function looksLikeName(l: string): boolean {
    const stripped = stripNameDecor(l);
    const words = stripped.split(/\s+/);
    if (words.length < 2 || words.length > 5) return false;
    const capped = words.filter((w) => /^[A-Z][a-zA-Z'’\-.]+/.test(w)).length;
    return (
      capped >= Math.min(2, words.length) &&
      !/@|www\.|http|inc\.?|llc|corp/i.test(stripped) &&
      !/\d/.test(stripped)
    );
  }
  const corpRe = /\b(inc|llc|ltd|corp|corporation|company|co\.|technologies|technology|electronics|systems|solutions|av|audio|video|group|holdings|industries|partners|labs|media|networks?)\b/i;

  const domain = domainFromEmail(email);
  const domainStem = domain ? domain.split('.')[0].toLowerCase() : '';

  let name = '';
  let title = '';
  let company = '';

  const nameIdx = candidateLines.findIndex(looksLikeName);
  if (nameIdx >= 0) {
    name = stripNameDecor(candidateLines[nameIdx]);
    for (let i = nameIdx + 1; i < candidateLines.length; i++) {
      if (corpRe.test(candidateLines[i])) continue;
      title = candidateLines[i];
      break;
    }
    if (domainStem) {
      for (let i = 0; i < candidateLines.length; i++) {
        if (i === nameIdx) continue;
        if (candidateLines[i].toLowerCase().replace(/[^a-z0-9]/g, '').includes(domainStem)) {
          company = candidateLines[i];
          break;
        }
      }
    }
    if (!company) {
      for (let i = candidateLines.length - 1; i >= 0; i--) {
        if (corpRe.test(candidateLines[i])) {
          company = candidateLines[i];
          break;
        }
      }
    }
    if (!company) {
      const leftovers = candidateLines.filter((_, i) => i !== nameIdx && candidateLines[i] !== title);
      if (leftovers.length) company = leftovers[leftovers.length - 1];
    }
  } else if (candidateLines.length) {
    name = stripNameDecor(candidateLines[0]);
    if (candidateLines[1]) title = candidateLines[1];
    if (candidateLines[2]) company = candidateLines[2];
  }

  // A website written in the signature wins over the email's domain (they
  // can differ, e.g. a parent-company email domain).
  const website = extractWebsite(lines.join('\n'), links) || domain;

  if (!company && website) {
    const stem = website.split('.')[0];
    company = stem.charAt(0).toUpperCase() + stem.slice(1);
  }

  const clean = (s: string): string =>
    s ? s.replace(/[|•·]+\s*$/, '').replace(/^[|•·-]+\s*/, '').trim() : '';

  return {
    name: clean(name),
    title: clean(title),
    company: clean(company),
    email: email.trim(),
    phone,
    website,
  };
}
