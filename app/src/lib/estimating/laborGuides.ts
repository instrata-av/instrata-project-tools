// Labor quoting guidelines shown as tips in the Labor and Project Labor tabs.
// Source: the AVSS bid pipeline skill's labor rules
// (Product Spec/labor-estimating-rules.md, rev. 4/4/25 quoting guide + AVSS rules).
// Tips only: nothing here sets hours automatically (rules come later).

export interface GuideTable { title: string; note?: string; head: string[]; rows: string[][] }

export const INSTALL_GUIDE: GuideTable = {
  title: 'Install labor per device',
  note: 'Mounts are a separate line at 2 h each. Install includes cabling the device with pre-terminated cables (not counted again under Cabling). Rack size gate: 24RU.',
  head: ['Device', 'Hours', 'Notes'],
  rows: [
    ['Display < 85"', '6', 'Mount quoted separately'],
    ['Display ≥ 85"', '10', 'Mount quoted separately'],
    ['Mount (any type)', '2', 'Per mount'],
    ['Projector screen', '12', ''],
    ['Projector', '6', 'Mount quoted separately'],
    ['Speaker, ceiling', '1', ''],
    ['Speaker, pendant', '2', ''],
    ['Touch panel', '2', 'Controller or scheduler'],
    ['Small box', '1', 'Extender, DA, small switch'],
    ['Large box', '2', 'Matrix, large processor, large switch'],
    ['Small rack (< 24RU)', '4', ''],
    ['Large rack (≥ 24RU)', '8', ''],
    ['Video conferencing system', '4', 'All-in-one: Logitech, Yealink, Poly, Neat'],
  ],
};

export const CABLING_GUIDE: GuideTable = {
  title: 'Cabling (per location, additive)',
  note: 'A cable through a pathway (e.g. shielded Cat6 from a table to a display) is field-terminated: 2 h. Rack cabling lands once, in the location that owns the rack. Example: 2 displays + 3 field-terminated runs + 12 speakers + 1 rack = 2 + 6 + 12 + 2 = 22 h.',
  head: ['Element', 'Hours', 'Basis'],
  rows: [
    ['Display', '1', 'Per display'],
    ['Camera', '1', 'Per camera'],
    ['Speaker', '1', 'Per speaker'],
    ['Microphone', '1', 'Per mic (home-run to the DSP)'],
    ['Field-terminated cable through a pathway', '2', 'Per cable'],
    ['Rack', '2', 'Per rack, once'],
  ],
};

export const BENCH_GUIDE: GuideTable = {
  title: 'Bench testing (pre-field configuration, stacks)',
  head: ['Component', 'Hours'],
  rows: [
    ['Smart devices (touch panel, matrix, control processor, DSP…)', '1 per 2 devices'],
    ['Small rack (< 24RU)', '4 (on top of its devices)'],
    ['Large rack (≥ 24RU)', '8 (on top of its devices)'],
    ['Display (DOA / shipping damage check)', '0.25 each'],
  ],
};

export const COMMISSIONING_GUIDE: GuideTable = {
  title: 'Commissioning by room class',
  note: 'Small/medium under 400 sq ft; large/XL 400–1,500 sq ft; over 1,500 sq ft or auditorium-class: escalate. No dimensions: classify by seats or displays.',
  head: ['Room type', 'Hours'],
  rows: [
    ['Digital signage or audio-only zone', '0.5'],
    ['Small/medium, no conferencing', '1'],
    ['Small/medium, with conferencing', '2'],
    ['Large/XL, no conferencing', '4'],
    ['Large/XL, with conferencing', '8'],
  ],
};

export const PROGRAMMING_GUIDE: GuideTable = {
  title: 'Programming (only with a custom control system or a DSP; they stack)',
  note: 'No programming: all-in-one VC with its own controller, soundbar without DSP. "Device types" counts distinct third-party systems under control, not units. Default UI is 1 page (note the assumption). Example: 4-page UI, complex = 4×4 + 8 = 24 h.',
  head: ['Component', 'Hours'],
  rows: [
    ['Custom UI', '4 per page'],
    ['Control config + debug, simple (≤ 3 device types)', '4'],
    ['Control config + debug, complex (≥ 4 device types)', '8'],
    ['DSP, baseline', '4'],
    ['DSP, complex (AEC, complex mic routing)', '8'],
  ],
};

export const ENGINEERING_TIERS: { max: number; hours: number; label: string }[] = [
  { max: 100_000, hours: 8, label: '$0 – $100k' },
  { max: 400_000, hours: 20, label: '$100k – $400k' },
  { max: 1_000_000, hours: 40, label: '$400k – $1M' },
  { max: 2_000_000, hours: 80, label: '$1M – $2M' },
  { max: 5_000_000, hours: 100, label: '$2M – $5M' },
];

export const ENGINEERING_GUIDE: GuideTable = {
  title: 'Engineering and Mobilization (same tiers, by project value)',
  note: 'Tier on the equipment + install labor subtotal, before project-level adders, and keep it even if the final total crosses a boundary. Over $5M: escalate. Mobilization covers van loading, trash and box breakdown; billed at its own rate.',
  head: ['Project value', 'Hours'],
  rows: [...ENGINEERING_TIERS.map((t) => [t.label, String(t.hours)]), ['Over $5M', 'Escalate']],
};

export const TRAINING_GUIDE: GuideTable = {
  title: 'Training',
  note: 'Scaled by the number of room types, not dollar value (a $2M job with 3 room types may need 4 h; a $150k job with 7 room types a full day). A training figure in the bid documents overrides this.',
  head: ['Room types', 'Hours'],
  rows: [['Few', '2'], ['Several', '4'], ['Many', '8']],
};

/** Engineering / Mobilization hours suggested for a tiering value (null = escalate). */
export function engineeringTier(value: number): { hours: number; label: string } | null {
  return ENGINEERING_TIERS.find((t) => value <= t.max) ?? null;
}

export const LOCATION_LABOR_GUIDES: Record<string, GuideTable> = {
  Bench: BENCH_GUIDE,
  Cabling: CABLING_GUIDE,
  Commissioning: COMMISSIONING_GUIDE,
  Programming: PROGRAMMING_GUIDE,
};
